// Lectura, vista previa y escritura segura de los archivos de configuración de Claude Code de un repo.
// Nunca queda escrito un archivo inválido ni a medias: se valida el resultado completo y se escribe
// con `writeFileAtomic` solo si los archivos no cambiaron desde la vista previa.

import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { Dirent } from 'node:fs'
import { basename, dirname } from 'node:path'
import {
  CLAUDE_MD_FILES,
  ORCHESTRATOR_FILE,
  SETTINGS_SCOPES,
  type AgentFileSummary,
  type ConfigEdit,
  type ConfigFileChange,
  type ConfigFileRef,
  type ConfigFileSnapshot,
  type ConfigPreview,
  type DisabledHook,
  type JsonValue,
  type ProjectConfigOverview,
  type SkillSummary
} from '@shared/config'
import { ConfigNameSchema } from '@shared/schemas'
import { samePath } from '../spaces/scanRepos'
import { writeFileAtomic } from '../store/appStore'
import { addHook, commandHookObject, listHooks, removeHook, updateHook } from './hooks'
import { loadJsonObject, setAtPath } from './jsonText'
import { lineDiff } from './lineDiff'
import { applyFrontmatterEdit } from './markdownEdit'
import { applyMcpSet, listMcpServers } from './mcp'
import { AGENTS_DIR, assertInsideRepo, joinInside, resolveConfigDir, resolveConfigPath, SKILLS_DIR } from './paths'
import {
  isPlainObject,
  parseFrontmatterData,
  parseJson,
  validateAgentText,
  validateMcpText,
  validateSettingsText,
  validateSkillText
} from './validate'

export const WARN_MODEL = 'El cambio de modelo se aplica en sesiones nuevas.'
export const WARN_ENV = 'Las variables de entorno pueden necesitar una sesión nueva para que los agentes abiertos las vean.'
export const WARN_MCP = 'Los cambios en .mcp.json pueden necesitar una sesión nueva para que los agentes abiertos los vean.'
export const WARN_CLAUDE_MD = 'Los cambios en CLAUDE.md pueden necesitar una sesión nueva para que los agentes abiertos los vean.'

export interface ConfigServiceDeps {
  getDisabledHooks(): DisabledHook[]
  setDisabledHooks(list: DisabledHook[]): void
  /**
   * Carpetas que nunca se tocan aunque estén dentro de un repo (`~/.claude`, `CLAUDE_CONFIG_DIR` y la carpeta
   * de cada cuenta). Una función se consulta en cada operación (las cuentas cambian mientras la app está abierta).
   */
  forbiddenDirs?: readonly string[] | (() => readonly string[])
  newId?: () => string
  now?: () => Date
}

interface FileRead {
  ref: ConfigFileRef
  relPath: string
  abs: string
  exists: boolean
  content: string
  hash: string | null
}

type FileOp =
  | { op: 'write'; abs: string; content: string }
  | { op: 'unlink'; abs: string }
  | { op: 'renameDir'; from: string; to: string }
  | { op: 'rmdir'; abs: string }

interface Plan {
  preview: ConfigPreview
  ops: FileOp[]
  addDisabled: DisabledHook | null
  removeDisabledId: string | null
}

const sha256 = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex')

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path)
    return true
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}

function message(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

/** ¿Hook desactivado de los settings de ese repo? (Por ahora el servicio solo trabaja con el nivel repo.) */
const disabledInRepo = (h: DisabledHook, repo: string): boolean =>
  h.level.kind === 'repo' && samePath(h.level.projectPath, repo)

/** Lo que va acumulando una vista previa: lecturas (huellas), cambios, operaciones y mensajes. */
class PlanBuilder {
  readonly baseHashes: Record<string, string | null> = {}
  readonly changes: ConfigFileChange[] = []
  readonly ops: FileOp[] = []
  readonly errors: string[] = []
  readonly warnings = new Set<string>()
  addDisabled: DisabledHook | null = null
  removeDisabledId: string | null = null

  constructor(
    readonly repo: string,
    private readonly forbidden: readonly string[]
  ) {}

  async read(ref: ConfigFileRef): Promise<FileRead> {
    const file = await readConfigFile(this.repo, ref, this.forbidden)
    this.baseHashes[file.relPath] = file.hash
    return file
  }

  /** Crea o modifica (si el contenido cambia). */
  write(file: FileRead, after: string): void {
    if (file.exists && file.content === after) return
    this.changes.push({
      relPath: file.relPath,
      action: file.exists ? 'modify' : 'create',
      before: file.content,
      after,
      diff: lineDiff(file.content, after)
    })
    this.ops.push({ op: 'write', abs: file.abs, content: after })
  }

  remove(file: FileRead): void {
    this.changes.push({ relPath: file.relPath, action: 'delete', before: file.content, after: '', diff: lineDiff(file.content, '') })
    this.ops.push({ op: 'unlink', abs: file.abs })
  }

  /** Errores de validación del contenido resultante, con la ruta delante. */
  validate(file: FileRead, after: string): void {
    for (const e of validateContent(file.ref, after)) this.errors.push(`${file.relPath}: ${e}`)
  }

  /** Avisos de lo que no se recarga solo. */
  warn(file: FileRead, after: string): void {
    if (file.exists && file.content === after) return
    if (file.ref.kind === 'claudeMd') this.warnings.add(WARN_CLAUDE_MD)
    else if (file.ref.kind === 'mcp') this.warnings.add(WARN_MCP)
    else if (file.ref.kind === 'settings') {
      const before = file.exists ? parseJson(file.content) : { ok: true as const, value: {} }
      const next = parseJson(after)
      if (!before.ok || !next.ok) return
      const b = isPlainObject(before.value) ? before.value : {}
      const n = isPlainObject(next.value) ? next.value : {}
      if (JSON.stringify(b['model']) !== JSON.stringify(n['model'])) this.warnings.add(WARN_MODEL)
      if (JSON.stringify(b['env']) !== JSON.stringify(n['env'])) this.warnings.add(WARN_ENV)
    }
  }

  /** Valida, avisa y escribe. */
  finish(file: FileRead, after: string): void {
    this.validate(file, after)
    this.warn(file, after)
    this.write(file, after)
  }

  build(): Plan {
    return {
      preview: {
        changes: this.changes,
        errors: this.errors,
        warnings: [...this.warnings],
        baseHashes: this.baseHashes
      },
      ops: this.ops,
      addDisabled: this.addDisabled,
      removeDisabledId: this.removeDisabledId
    }
  }
}

export function validateContent(ref: ConfigFileRef, content: string): string[] {
  switch (ref.kind) {
    case 'settings':
      return validateSettingsText(content)
    case 'mcp':
      return validateMcpText(content)
    case 'agent':
      return validateAgentText(content)
    case 'skill':
      return validateSkillText(content)
    case 'claudeMd':
      return []
  }
}

export async function readConfigFile(repo: string, ref: ConfigFileRef, forbidden: readonly string[] = []): Promise<FileRead> {
  const { abs, relPath } = await resolveConfigPath(repo, ref, forbidden)
  try {
    const buf = await fs.readFile(abs)
    return { ref, relPath, abs, exists: true, content: buf.toString('utf8'), hash: sha256(buf) }
  } catch (error) {
    if (isMissing(error)) return { ref, relPath, abs, exists: false, content: '', hash: null }
    if ((error as NodeJS.ErrnoException).code === 'EISDIR') {
      throw new Error(`${relPath} es una carpeta, no un archivo.`, { cause: error })
    }
    throw error
  }
}

export class ConfigService {
  private readonly newId: () => string
  private readonly now: () => Date
  /** Las escrituras van de una en una. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: ConfigServiceDeps) {
    this.newId = deps.newId ?? randomUUID
    this.now = deps.now ?? (() => new Date())
  }

  private get forbidden(): readonly string[] {
    const dirs = this.deps.forbiddenDirs
    return typeof dirs === 'function' ? dirs() : (dirs ?? [])
  }

  async read(repo: string, ref: ConfigFileRef): Promise<ConfigFileSnapshot> {
    const f = await readConfigFile(repo, ref, this.forbidden)
    return { ref, relPath: f.relPath, exists: f.exists, content: f.content, hash: f.hash }
  }

  async preview(repo: string, edit: ConfigEdit): Promise<ConfigPreview> {
    return (await this.plan(repo, edit)).preview
  }

  apply(repo: string, edit: ConfigEdit, baseHashes: Record<string, string | null>): Promise<ProjectConfigOverview> {
    const run = this.queue.then(async () => {
      const plan = await this.plan(repo, edit)
      for (const [relPath, hash] of Object.entries(plan.preview.baseHashes)) {
        if (!Object.hasOwn(baseHashes, relPath) || baseHashes[relPath] !== hash) {
          throw new Error(`El archivo ${relPath} cambió fuera de la app. Vuelve a cargarlo.`)
        }
      }
      const firstError = plan.preview.errors[0]
      if (firstError !== undefined) throw new Error(firstError)
      await this.execute(repo, plan.ops)
      // El store, después de escribir: si la escritura falla, no queda una copia sin su cambio.
      if (plan.addDisabled) this.deps.setDisabledHooks([...this.deps.getDisabledHooks(), plan.addDisabled])
      if (plan.removeDisabledId) {
        const id = plan.removeDisabledId
        this.deps.setDisabledHooks(this.deps.getDisabledHooks().filter((h) => h.id !== id))
      }
      return this.overview(repo)
    })
    this.queue = run.catch(() => undefined)
    return run
  }

  private async execute(repo: string, ops: FileOp[]): Promise<void> {
    for (const op of ops) {
      switch (op.op) {
        case 'write':
          await assertInsideRepo(repo, op.abs, this.forbidden)
          await fs.mkdir(dirname(op.abs), { recursive: true })
          // Tras crear las carpetas, se comprueba otra vez (por si alguna era un enlace).
          await assertInsideRepo(repo, op.abs, this.forbidden)
          await writeFileAtomic(await writeTarget(op.abs), op.content)
          break
        case 'unlink':
          await assertInsideRepo(repo, op.abs, this.forbidden)
          await fs.unlink(op.abs)
          break
        case 'renameDir':
          await assertInsideRepo(repo, op.from, this.forbidden)
          await assertInsideRepo(repo, op.to, this.forbidden)
          if (await pathExists(op.to)) throw new Error(`Ya existe ${basename(op.to)}.`)
          await renameWithRetry(op.from, op.to)
          break
        case 'rmdir':
          await assertInsideRepo(repo, op.abs, this.forbidden)
          // No recursivo: si apareció algo más en la carpeta, falla en vez de borrarlo.
          await fs.rmdir(op.abs)
          break
      }
    }
  }

  private async plan(repo: string, edit: ConfigEdit): Promise<Plan> {
    const b = new PlanBuilder(repo, this.forbidden)
    try {
      await this.planEdit(b, edit)
    } catch (error) {
      b.errors.push(message(error))
    }
    return b.build()
  }

  private async planEdit(b: PlanBuilder, edit: ConfigEdit): Promise<void> {
    switch (edit.kind) {
      case 'text': {
        const f = await b.read(edit.ref)
        b.finish(f, edit.content)
        return
      }
      case 'settingsSet': {
        const f = await b.read({ kind: 'settings', scope: edit.scope })
        const loaded = loadJsonObject(f.exists ? f.content : null, f.relPath)
        if (!loaded.ok) return void b.errors.push(loaded.error)
        for (const change of edit.changes) setAtPath(loaded.value, change.path, change.value)
        // Quitar algo de un settings que no existe no lo crea vacío.
        if (!f.exists && Object.keys(loaded.value).length === 0) return
        b.finish(f, loaded.render())
        return
      }
      case 'agentSave':
        return this.planAgentSave(b, edit)
      case 'skillSave':
        return this.planSkillSave(b, edit)
      case 'delete':
        return this.planDelete(b, edit.ref)
      case 'mcpSet': {
        const f = await b.read({ kind: 'mcp' })
        const loaded = loadJsonObject(f.exists ? f.content : null, f.relPath)
        if (!loaded.ok) return void b.errors.push(loaded.error)
        applyMcpSet(loaded.value, edit.name, edit.previousName, edit.server)
        const renamed = edit.server !== null && edit.previousName !== undefined && edit.previousName !== edit.name
        b.finish(f, loaded.render(renamed ? { path: ['mcpServers'], from: edit.previousName as string, to: edit.name } : undefined))
        return
      }
      case 'hookAdd':
      case 'hookUpdate':
      case 'hookDelete':
      case 'hookDisable': {
        const f = await b.read({ kind: 'settings', scope: edit.scope })
        const loaded = loadJsonObject(f.exists ? f.content : null, f.relPath)
        if (!loaded.ok) return void b.errors.push(loaded.error)
        const settings = loaded.value
        if (edit.kind === 'hookAdd') {
          addHook(settings, edit.event, edit.matcher, commandHookObject(edit.hook))
        } else if (edit.kind === 'hookUpdate') {
          updateHook(settings, edit.event, edit.groupIndex, edit.hookIndex, edit.matcher, edit.hook)
        } else {
          const removed = removeHook(settings, edit.event, edit.groupIndex, edit.hookIndex)
          if (edit.kind === 'hookDisable') {
            b.addDisabled = {
              id: this.newId(),
              level: { kind: 'repo', projectPath: b.repo },
              scope: edit.scope,
              event: edit.event,
              matcher: removed.matcher,
              hook: structuredClone(removed.hook) as { [k: string]: JsonValue },
              disabledAt: this.now().toISOString()
            }
          }
        }
        b.finish(f, loaded.render())
        return
      }
      case 'hookEnable': {
        const disabled = this.deps
          .getDisabledHooks()
          .find((h) => h.id === edit.disabledId && disabledInRepo(h, b.repo))
        if (!disabled) return void b.errors.push('Ese hook desactivado ya no existe: recarga los ajustes.')
        const f = await b.read({ kind: 'settings', scope: disabled.scope })
        const loaded = loadJsonObject(f.exists ? f.content : null, f.relPath)
        if (!loaded.ok) return void b.errors.push(loaded.error)
        addHook(loaded.value, disabled.event, disabled.matcher, structuredClone(disabled.hook))
        b.removeDisabledId = disabled.id
        b.finish(f, loaded.render())
        return
      }
    }
  }

  private async planAgentSave(b: PlanBuilder, edit: Extract<ConfigEdit, { kind: 'agentSave' }>): Promise<void> {
    const target = await b.read({ kind: 'agent', file: edit.file })
    let source = target
    const renaming = edit.previousFile !== undefined && edit.previousFile !== edit.file
    if (renaming) {
      const prev = await b.read({ kind: 'agent', file: edit.previousFile as string })
      if (!prev.exists) return void b.errors.push(`El agente ${prev.relPath} ya no existe: recarga.`)
      if (target.exists) return void b.errors.push(`Ya existe ${target.relPath}. Elige otro nombre de archivo.`)
      source = prev
    }
    const result = applyFrontmatterEdit(source.exists ? source.content : null, edit.frontmatter, edit.body)
    if (!result.ok) return void b.errors.push(`${source.relPath}: ${result.error}`)
    b.validate(target, result.value)
    b.write(target, result.value)
    if (renaming) b.remove(source)
  }

  private async planSkillSave(b: PlanBuilder, edit: Extract<ConfigEdit, { kind: 'skillSave' }>): Promise<void> {
    const target = await b.read({ kind: 'skill', dir: edit.dir })
    const renaming = edit.previousDir !== undefined && edit.previousDir !== edit.dir
    if (!renaming) {
      const result = applyFrontmatterEdit(target.exists ? target.content : null, edit.frontmatter, edit.body)
      if (!result.ok) return void b.errors.push(`${target.relPath}: ${result.error}`)
      b.validate(target, result.value)
      b.write(target, result.value)
      return
    }
    const prev = await b.read({ kind: 'skill', dir: edit.previousDir as string })
    if (!prev.exists) return void b.errors.push(`La skill ${prev.relPath} ya no existe: recarga.`)
    const targetDir = dirname(target.abs)
    if (await pathExists(targetDir)) {
      return void b.errors.push(`Ya existe la carpeta ${dirname(target.relPath)}. Elige otro nombre.`)
    }
    const result = applyFrontmatterEdit(prev.content, edit.frontmatter, edit.body)
    if (!result.ok) return void b.errors.push(`${prev.relPath}: ${result.error}`)
    b.validate(target, result.value)
    // Se ve como borrar el SKILL.md de la carpeta vieja y crear el de la nueva; en disco, se renombra
    // la carpeta entera (con el resto de sus archivos) y se actualiza el SKILL.md.
    b.changes.push(
      { relPath: prev.relPath, action: 'delete', before: prev.content, after: '', diff: lineDiff(prev.content, '') },
      { relPath: target.relPath, action: 'create', before: '', after: result.value, diff: lineDiff('', result.value) }
    )
    // Primero se renombra; después se escribe en la ruta nueva (que `execute` vuelve a comprobar).
    // Si el renombrado falla, no queda nada editado con el nombre viejo.
    b.ops.push({ op: 'renameDir', from: dirname(prev.abs), to: targetDir })
    if (result.value !== prev.content) b.ops.push({ op: 'write', abs: target.abs, content: result.value })
  }

  private async planDelete(b: PlanBuilder, ref: Extract<ConfigFileRef, { kind: 'agent' | 'skill' }>): Promise<void> {
    const f = await b.read(ref)
    if (!f.exists) return void b.errors.push(`${f.relPath} ya no existe: recarga.`)
    if (ref.kind === 'agent') {
      b.remove(f)
      return
    }
    const dir = dirname(f.abs)
    const entries = await fs.readdir(dir)
    if (entries.length !== 1 || entries[0] !== 'SKILL.md') {
      return void b.errors.push(
        `La carpeta ${dirname(f.relPath)} tiene más archivos además de SKILL.md. Bórrala a mano si de verdad quieres quitarla.`
      )
    }
    b.remove(f)
    b.ops.push({ op: 'rmdir', abs: dir })
  }

  // ── Resumen ──

  async overview(repo: string): Promise<ProjectConfigOverview> {
    const claudeMd = await Promise.all(
      CLAUDE_MD_FILES.map(async (file) => ({ file, exists: await this.fileExists(repo, file) }))
    )

    const settings: ProjectConfigOverview['settings'] = []
    const hooks: ProjectConfigOverview['hooks'] = []
    for (const scope of SETTINGS_SCOPES) {
      try {
        const f = await readConfigFile(repo, { kind: 'settings', scope }, this.forbidden)
        const errors = f.exists ? validateSettingsText(f.content) : []
        settings.push({ scope, exists: f.exists, error: errors.length > 0 ? errors.slice(0, 3).join(' · ') : null })
        const parsed = f.exists ? parseJson(f.content) : null
        if (parsed?.ok) hooks.push(...listHooks(scope, parsed.value))
      } catch (error) {
        settings.push({ scope, exists: true, error: message(error) })
      }
    }

    const { orchestrator, agents } = await this.listAgents(repo)
    const skills = await this.listSkills(repo)

    let mcp: ProjectConfigOverview['mcp']
    try {
      const f = await readConfigFile(repo, { kind: 'mcp' }, this.forbidden)
      if (!f.exists) mcp = { exists: false, error: null, servers: [] }
      else {
        const errors = validateMcpText(f.content)
        const parsed = parseJson(f.content)
        mcp = {
          exists: true,
          error: errors.length > 0 ? errors.slice(0, 3).join(' · ') : null,
          servers: parsed.ok ? listMcpServers(parsed.value) : []
        }
      }
    } catch (error) {
      mcp = { exists: true, error: message(error), servers: [] }
    }

    return {
      projectPath: repo,
      claudeMd,
      settings,
      orchestrator,
      agents,
      skills,
      mcp,
      hooks,
      disabledHooks: this.deps
        .getDisabledHooks()
        .filter((h) => disabledInRepo(h, repo))
        .map((h) => structuredClone(h))
    }
  }

  /** Existe (aunque sea un enlace que sale del repo: al abrirlo, la lectura da el error). */
  private async fileExists(repo: string, relPath: string): Promise<boolean> {
    try {
      return await pathExists(joinInside(repo, relPath))
    } catch {
      return false
    }
  }

  private async listDir(repo: string, relDir: string): Promise<Dirent[]> {
    let dir: string
    try {
      dir = await resolveConfigDir(repo, relDir, this.forbidden)
    } catch (error) {
      console.warn(`[config] ${relDir}: ${message(error)}`)
      return []
    }
    try {
      return await fs.readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (!isMissing(error)) console.warn(`[config] No se pudo leer ${relDir}:`, error)
      return []
    }
  }

  private async listAgents(repo: string): Promise<{ orchestrator: AgentFileSummary | null; agents: AgentFileSummary[] }> {
    const entries = (await this.listDir(repo, AGENTS_DIR))
      .filter((e) => (e.isFile() || e.isSymbolicLink()) && e.name.toLowerCase().endsWith('.md'))
      .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }))
    let orchestrator: AgentFileSummary | null = null
    const agents: AgentFileSummary[] = []
    for (const entry of entries) {
      const file = entry.name.slice(0, -3)
      const relPath = `${AGENTS_DIR}/${entry.name}`
      const summary: AgentFileSummary = { file, relPath, name: null, description: null, model: null, error: null }
      if (!ConfigNameSchema.safeParse(file).success || !entry.name.endsWith('.md')) {
        summary.error = 'Nombre de archivo que la app no puede editar (solo letras, números, punto, guion y guion bajo).'
      } else {
        try {
          const f = await readConfigFile(repo, { kind: 'agent', file }, this.forbidden)
          const parsed = parseFrontmatterData(f.content)
          if (parsed.ok && parsed.value.data) {
            summary.name = str(parsed.value.data['name'])
            summary.description = str(parsed.value.data['description'])
            summary.model = str(parsed.value.data['model'])
          }
          summary.error = validateAgentText(f.content)[0] ?? null
        } catch (error) {
          summary.error = message(error)
        }
      }
      if (file === ORCHESTRATOR_FILE) orchestrator = summary
      else agents.push(summary)
    }
    return { orchestrator, agents }
  }

  private async listSkills(repo: string): Promise<SkillSummary[]> {
    const entries = (await this.listDir(repo, SKILLS_DIR))
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }))
    const skills: SkillSummary[] = []
    for (const entry of entries) {
      const dir = entry.name
      const relPath = `${SKILLS_DIR}/${dir}/SKILL.md`
      if (!ConfigNameSchema.safeParse(dir).success) {
        if (await this.fileExists(repo, relPath)) {
          skills.push({
            dir,
            relPath,
            name: null,
            description: null,
            onlySkillMd: false,
            error: 'Nombre de carpeta que la app no puede editar (solo letras, números, punto, guion y guion bajo).'
          })
        }
        continue
      }
      try {
        const f = await readConfigFile(repo, { kind: 'skill', dir }, this.forbidden)
        if (!f.exists) continue
        const parsed = parseFrontmatterData(f.content)
        const data = parsed.ok ? parsed.value.data : null
        const files = await fs.readdir(dirname(f.abs))
        skills.push({
          dir,
          relPath,
          name: data ? str(data['name']) : null,
          description: data ? str(data['description']) : null,
          onlySkillMd: files.length === 1 && files[0] === 'SKILL.md',
          error: validateSkillText(f.content)[0] ?? null
        })
      } catch (error) {
        skills.push({ dir, relPath, name: null, description: null, onlySkillMd: false, error: message(error) })
      }
    }
    return skills
  }
}

/**
 * Dónde escribir: si el archivo es un enlace simbólico (p. ej. `CLAUDE.md -> AGENTS.md`), en su destino,
 * para no sustituir el enlace por un archivo normal. `assertInsideRepo` ya comprobó que el destino
 * real está dentro del repo.
 */
export async function writeTarget(abs: string): Promise<string> {
  const st = await fs.lstat(abs).catch(() => null)
  return st?.isSymbolicLink() ? fs.realpath(abs) : abs
}

const RENAME_RETRIES = 10

/** En Windows, un indexador o el antivirus pueden bloquear la carpeta un momento. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt < RENAME_RETRIES && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        await new Promise((r) => setTimeout(r, 50 * (attempt + 1)))
        continue
      }
      throw error
    }
  }
}
