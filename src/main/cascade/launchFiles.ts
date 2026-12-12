// Archivos por lanzamiento de la cascada (`docs/plan-cascada-ajustes.md`, §4): `<userData>/cascade/run/<sha>/` con lo
// que recibe un agente por la línea de comandos. Todo dentro de la carpeta de datos de Orquesta: nada en los repos ni
// en `~/.claude`.
// - `settings.json` (`--settings`): el de sesión de Orquesta (hooks, status line, dictado) con lo heredado.
// - `mcp.json` (`--mcp-config`): los servidores MCP heredados y aprobados.
// - `heredado/.claude/{agents,skills}` (`--add-dir`): copias de SOLO LECTURA de los agentes y las skills heredados, ya
//   filtrados. Si un agente intenta editarlas, falla a la vista en lugar de perder el cambio.
// - `prompt.md` (`--append-system-prompt-file`): instrucciones del orquestador, resumen y CLAUDE.md de encima.
//
// El nombre de la carpeta sale del contenido (sha256 del manifiesto): los agentes con la misma cascada la comparten y
// dos lanzamientos casi a la vez nunca se pisan. Se escribe en una carpeta temporal y se renombra entera (atómico). No
// se borra mientras la use un agente vivo; al arrancar el anfitrión (sin agentes) se vacía `run/`.

import { promises as fs } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { canonicalJson } from '@shared/cascade'
import type { JsonValue } from '@shared/config'
import { samePath } from '../spaces/scanRepos'
import { sha256Hex } from './resolve'
import type { JsonObject, OverlayItem } from './resolve'

export const CASCADE_DIR = 'cascade'
/** Ajustes del equipo, con el formato real de Claude Code (los gestiona `config/`). */
export const MACHINE_DIR = 'equipo'
export const RUN_DIR = 'run'
/** Carpeta de `--add-dir`. Si una skill choca con una personal de la cuenta, queda como `/heredado:x`. */
export const INHERITED_DIR = 'heredado'
export const SETTINGS_FILE = 'settings.json'
export const MCP_FILE = 'mcp.json'
export const PROMPT_FILE = 'prompt.md'
/** Se escribe el último: sin él, la carpeta no está completa y no se reutiliza. */
const COMPLETE_MARKER = '.ok'
const TMP_PREFIX = '.tmp-'

/** `<userData>/cascade/…`: la raíz del equipo y la de los archivos por lanzamiento. */
export function cascadePaths(userDataDir: string): { root: string; machine: string; run: string } {
  const root = join(userDataDir, CASCADE_DIR)
  return { root, machine: join(root, MACHINE_DIR), run: join(root, RUN_DIR) }
}

/** Lo que hay que dejar en disco para un lanzamiento. */
export interface LaunchBundle {
  /** `--settings` ya combinado (sesión + heredado); null = no hace falta (se pasa el de la sesión tal cual). */
  settings: JsonObject | null
  mcpServers: Record<string, JsonObject>
  agents: OverlayItem[]
  skills: OverlayItem[]
  /** '' = sin `--append-system-prompt-file`. */
  prompt: string
}

/** Rutas para la línea de comandos; null lo que no se pasa. */
export interface LaunchPaths {
  /** `run/<sha>`; null si no hubo que escribir nada. */
  dir: string | null
  settingsPath: string | null
  mcpConfigPath: string | null
  addDir: string | null
  promptPath: string | null
}

export const NO_LAUNCH_PATHS: LaunchPaths = {
  dir: null,
  settingsPath: null,
  mcpConfigPath: null,
  addDir: null,
  promptPath: null
}

export interface LaunchFilesOptions {
  /** `<userData>/cascade/run`. */
  dir: string
  /** Carpetas cuyo contenido nunca se copia (`~/.claude`, `CLAUDE_CONFIG_DIR`, las de las cuentas). */
  forbiddenDirs?: () => readonly string[]
  /** Una carpeta (o una temporal a medias) más reciente que esto no se borra al podar: puede estar lanzándose. */
  minAgeMs?: number
  /** Límites por skill: una más grande no se copia (se avisa en la consola). */
  maxSkillFiles?: number
  maxSkillBytes?: number
  now?: () => number
}

const DEFAULTS = { minAgeMs: 10 * 60_000, maxSkillFiles: 500, maxSkillBytes: 50 * 1024 * 1024 }

/** Un archivo que se copia: origen absoluto y destino relativo a `heredado/`, con `/`. */
interface CopyEntry {
  src: string
  dest: string
  size: number
  mtimeMs: number
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../'))
}

const isRetryable = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY' || code === 'EEXIST'
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function exists(path: string): Promise<boolean> {
  return fs.stat(path).then(
    () => true,
    () => false
  )
}

/** Quita el «solo lectura» de todo lo que hay dentro (en Windows, sin esto no se puede borrar). Nunca lanza. */
async function makeWritable(path: string): Promise<void> {
  const stat = await fs.lstat(path).catch(() => null)
  if (!stat || stat.isSymbolicLink()) return
  if (stat.isDirectory()) {
    const entries = await fs.readdir(path).catch(() => [] as string[])
    await Promise.all(entries.map((name) => makeWritable(join(path, name))))
    return
  }
  await fs.chmod(path, 0o666).catch(() => undefined)
}

async function removeTree(path: string): Promise<void> {
  await makeWritable(path)
  await fs.rm(path, { recursive: true, force: true, maxRetries: 3 })
}

export class LaunchFiles {
  readonly dir: string
  private readonly opts: typeof DEFAULTS
  private readonly forbiddenDirs: () => readonly string[]
  private readonly now: () => number
  /** Escrituras y podas en cola: una poda nunca se cruza con un lanzamiento a medias. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: LaunchFilesOptions) {
    this.dir = options.dir
    this.opts = {
      minAgeMs: options.minAgeMs ?? DEFAULTS.minAgeMs,
      maxSkillFiles: options.maxSkillFiles ?? DEFAULTS.maxSkillFiles,
      maxSkillBytes: options.maxSkillBytes ?? DEFAULTS.maxSkillBytes
    }
    this.forbiddenDirs = options.forbiddenDirs ?? (() => [])
    this.now = options.now ?? Date.now
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => undefined)
    return run
  }

  /** Deja en disco lo de un lanzamiento (o reutiliza la carpeta con el mismo contenido) y devuelve sus rutas. */
  ensure(bundle: LaunchBundle): Promise<LaunchPaths> {
    return this.enqueue(() => this.doEnsure(bundle))
  }

  /**
   * Borra las carpetas de `run/` que no usa ningún agente vivo (`inUse`, las `LaunchPaths.dir`) y las temporales que se
   * quedaron a medias, salvo las más recientes que `minAgeMs`. Devuelve cuántas borró. Nunca lanza.
   */
  prune(inUse: Iterable<string>): Promise<number> {
    const keep = [...inUse]
    return this.enqueue(async () => {
      const names = await fs.readdir(this.dir).catch(() => [] as string[])
      let removed = 0
      for (const name of names) {
        const path = join(this.dir, name)
        if (keep.some((dir) => samePath(dir, path))) continue
        const stat = await fs.stat(path).catch(() => null)
        if (!stat?.isDirectory() || this.now() - stat.mtimeMs < this.opts.minAgeMs) continue
        try {
          await removeTree(path)
          removed++
        } catch (error) {
          console.warn(`[cascade] No se pudo borrar ${path}:`, error)
        }
      }
      return removed
    })
  }

  /** Vacía `run/` entera. Solo al arrancar el anfitrión, cuando no hay ningún agente vivo. Nunca lanza. */
  clearAll(): Promise<void> {
    return this.enqueue(async () => {
      try {
        await removeTree(this.dir)
      } catch (error) {
        console.warn(`[cascade] No se pudo vaciar ${this.dir}:`, error)
      }
    })
  }

  private async doEnsure(bundle: LaunchBundle): Promise<LaunchPaths> {
    const hasMcp = Object.keys(bundle.mcpServers).length > 0
    const copies = await this.planCopies(bundle)
    if (bundle.settings === null && !hasMcp && copies.length === 0 && bundle.prompt === '') return { ...NO_LAUNCH_PATHS }

    const settingsText = bundle.settings ? `${JSON.stringify(bundle.settings, null, 2)}\n` : null
    const mcpText = hasMcp ? `${JSON.stringify({ mcpServers: bundle.mcpServers }, null, 2)}\n` : null
    const manifest = canonicalJson({
      v: 1,
      settings: settingsText,
      mcp: mcpText,
      prompt: bundle.prompt,
      files: copies.map((c) => ({ dest: c.dest, src: c.src, size: c.size, mtime: c.mtimeMs }))
    } as JsonValue)
    const name = sha256Hex(manifest).slice(0, 16)
    const target = join(this.dir, name)
    const paths: LaunchPaths = {
      dir: target,
      settingsPath: settingsText !== null ? join(target, SETTINGS_FILE) : null,
      mcpConfigPath: mcpText !== null ? join(target, MCP_FILE) : null,
      addDir: copies.length > 0 ? join(target, INHERITED_DIR) : null,
      promptPath: bundle.prompt !== '' ? join(target, PROMPT_FILE) : null
    }

    if (await exists(join(target, COMPLETE_MARKER))) {
      // Ya está: se marca como usada ahora para que la poda no la vea vieja.
      const now = new Date(this.now())
      await fs.utimes(target, now, now).catch(() => undefined)
      return paths
    }

    await fs.mkdir(this.dir, { recursive: true })
    const tmp = join(this.dir, `${TMP_PREFIX}${name}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`)
    try {
      await fs.mkdir(tmp, { recursive: true })
      if (settingsText !== null) await fs.writeFile(join(tmp, SETTINGS_FILE), settingsText, 'utf8')
      if (mcpText !== null) await fs.writeFile(join(tmp, MCP_FILE), mcpText, 'utf8')
      if (bundle.prompt !== '') await fs.writeFile(join(tmp, PROMPT_FILE), bundle.prompt, 'utf8')
      for (const copy of copies) {
        const dest = join(tmp, INHERITED_DIR, ...copy.dest.split('/'))
        await fs.mkdir(dirname(dest), { recursive: true })
        await fs.copyFile(copy.src, dest)
        await fs.chmod(dest, 0o444)
      }
      await fs.writeFile(join(tmp, COMPLETE_MARKER), '', 'utf8')
      await this.publish(tmp, target)
    } catch (error) {
      await removeTree(tmp).catch(() => undefined)
      throw error
    }
    return paths
  }

  /** Renombra la temporal a su nombre final; si otro la dejó antes (completa), se usa esa y se borra la temporal. */
  private async publish(tmp: string, target: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, target)
        return
      } catch (error) {
        if (await exists(join(target, COMPLETE_MARKER))) {
          await removeTree(tmp).catch(() => undefined)
          return
        }
        if (attempt < 8 && isRetryable(error)) {
          // Una carpeta a medias con ese nombre (un lanzamiento que se cayó): fuera, y se vuelve a intentar.
          if (await exists(target)) await removeTree(target).catch(() => undefined)
          await sleep(50 * (attempt + 1))
          continue
        }
        throw error
      }
    }
  }

  /** Qué archivos se copian y adónde. Lo que no se puede leer o sale de su raíz se salta (con aviso). */
  private async planCopies(bundle: LaunchBundle): Promise<CopyEntry[]> {
    const forbidden = await Promise.all(this.forbiddenDirs().map((d) => fs.realpath(d).catch(() => resolve(d))))
    const copies: CopyEntry[] = []
    const taken = new Set<string>()
    /** Destino libre: `x.md`, `x-2.md`… (la identidad de un agente con `name` no depende del archivo). */
    const freeName = (dir: string, name: string, isFile: boolean): string => {
      const ext = isFile ? extname(name) : ''
      const stem = ext ? name.slice(0, -ext.length) : name
      for (let n = 1; ; n++) {
        const candidate = n === 1 ? name : `${stem}-${n}${ext}`
        const key = `${dir}/${candidate}`.toLowerCase()
        if (taken.has(key)) continue
        taken.add(key)
        return candidate
      }
    }

    for (const agent of bundle.agents) {
      const src = await this.checkedSource(agent, forbidden)
      if (!src) continue
      const stat = await fs.stat(src).catch(() => null)
      if (!stat?.isFile()) continue
      // El nombre del archivo, el de su nivel (no el de un enlace): sin `name`, es la identidad del agente.
      const dest = `.claude/agents/${freeName('.claude/agents', basename(agent.relPath), true)}`
      copies.push({ src, dest, size: stat.size, mtimeMs: stat.mtimeMs })
    }

    for (const skill of bundle.skills) {
      const src = await this.checkedSource(skill, forbidden)
      if (!src) continue
      const files = await this.skillFiles(src)
      if (!files) {
        console.warn(`[cascade] La skill «${skill.name}» (${src}) es demasiado grande para heredarla: no se copia.`)
        continue
      }
      if (files.length === 0) continue
      const dir = `.claude/skills/${freeName('.claude/skills', basename(skill.relPath), false)}`
      for (const f of files) copies.push({ ...f, dest: `${dir}/${f.dest}` })
    }
    return copies
  }

  /** Ruta real del origen si queda dentro de la raíz de su nivel y fuera de las carpetas prohibidas; si no, null. */
  private async checkedSource(item: OverlayItem, forbidden: readonly string[]): Promise<string | null> {
    const parts = item.relPath.split('/')
    if (parts.some((p) => p === '' || p === '.' || p === '..')) return null
    try {
      const rootReal = await fs.realpath(item.root)
      const real = await fs.realpath(join(item.root, ...parts))
      if (!isInside(rootReal, real) || forbidden.some((dir) => isInside(dir, real))) {
        console.warn(`[cascade] «${item.name}» sale de su carpeta o es de la configuración de usuario: no se hereda.`)
        return null
      }
      return real
    } catch (error) {
      console.warn(`[cascade] No se pudo leer «${item.name}» para heredarlo:`, error)
      return null
    }
  }

  /** Archivos de una skill (sin enlaces, que podrían salir de ella), relativos a su carpeta; null si pasa de los límites. */
  private async skillFiles(root: string): Promise<CopyEntry[] | null> {
    const out: CopyEntry[] = []
    let bytes = 0
    const walk = async (dir: string, rel: string): Promise<boolean> => {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries) {
        const abs = join(dir, entry.name)
        const relPath = rel ? `${rel}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          if (!(await walk(abs, relPath))) return false
        } else if (entry.isFile()) {
          const stat = await fs.stat(abs)
          bytes += stat.size
          out.push({ src: abs, dest: relPath, size: stat.size, mtimeMs: stat.mtimeMs })
          if (out.length > this.opts.maxSkillFiles || bytes > this.opts.maxSkillBytes) return false
        }
      }
      return true
    }
    try {
      return (await walk(root, '')) ? out : null
    } catch (error) {
      console.warn(`[cascade] No se pudo leer la skill ${root}:`, error)
      return []
    }
  }
}
