// La cascada en el anfitrión: lo que conectan los canales `cascade:*` y `agent-defaults:*`, y lo que prepara cada
// lanzamiento y cada reanudación de un agente. Lee los niveles con `config/` (`ConfigLevels.chain` y
// `ConfigService.overviewAt`/`readAt`, con sus protecciones), resuelve con `resolve.ts` y deja los archivos con
// `launchFiles.ts`. Nunca escribe en los repos, en los spaces ni en `~/.claude`.

import {
  CLAUDE_MCP_ALLOW_RULE,
  LINKS_SEE_ALL_ONLY_MACHINE_MESSAGE,
  linksSeeAllowedAt,
  MCP_PATH,
  MCP_PORT_ENV,
  MCP_SERVER_NAME,
  MCP_TOKEN_ENV
} from '@shared/agentLinks'
import { promises as fs } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
  agentDefaultsView,
  applyAgentDefaultsChange,
  applyProviderDefaultsChange,
  CLAUDE_DEFAULTS_MESSAGE,
  isDefaultsProvider,
  providerDefaultsError,
  providerDefaultsView,
  resolveProviderDefaults,
  type DefaultsProviderId,
  type ProviderAgentDefaults,
  type ProviderAgentDefaultsPatch,
  type ProviderDefaultsChange,
  type ProviderDefaultsView,
  LEVEL_SETTINGS_SCOPES,
  MACHINE_LEVEL,
  repoFileDefaults,
  resolveAgentDefaults,
  type AgentDefaultsChange,
  type AgentDefaultsView,
  type CascadeSection,
  type CascadeView,
  type ConfigLevel,
  type InheritingLevel,
  type UpperLevel
} from '@shared/cascade'
import type { ConfigFileRef } from '@shared/config'
import type { AgentDefaults, AgentDefaultsPatch, AgentKind, AgentRecord, HostSettings } from '@shared/types'
import type { AgentCascadeLaunch, AgentLaunchPlan, AgentSessionHooks } from '../agents/agentManager'
import { appendedSystemPrompt, composeSystemPrompt, orchestratorEnv } from '../agents/orchestrator'
import { withDocsLine } from '../docs/agentLine'
import type { DocsAgentInfo } from '../docs/agentLine'
import { AGENTS_MD_SETTINGS } from '../hooks/sessionSettings'
import { ASSIST_ALLOW_RULES, ASSIST_DENY_RULES } from '@shared/assist'
import { grokAgentDefaults } from '../providers/grok/grokInstructions'
import type { ConfigLevels } from '../config/levels'
import type { ConfigService } from '../config/configService'
import { repoConfigRoot } from '../config/paths'
import type { ConfigRoot } from '../config/paths'
import { findRegisteredRepoSpace, samePath } from '../spaces/scanRepos'
import type { AppStore } from '../store/appStore'
import type { LaunchFiles } from './launchFiles'
import {
  emptySnapshot,
  launchFlags,
  mcpFingerprint,
  mergeSettings,
  resolveCascade,
  type CascadeInput,
  type JsonObject,
  type LaunchFlags,
  type LevelSnapshot,
  type ResolvedCascade
} from './resolve'

export const MCP_GONE_MESSAGE = 'Ese servidor ya no está en el .mcp.json de ese nivel. Recarga los ajustes.'
export const MCP_CHANGED_MESSAGE = 'El servidor cambió desde que lo viste. Recarga los ajustes y vuelve a aprobarlo.'
/**
 * Como mucho tantos caracteres de instrucciones como texto en la línea de comandos (Grok, `--rules`). Windows admite
 * 32 767 en toda la línea y las comillas pueden duplicar algunos caracteres: se deja margen.
 */
export const INSTRUCTIONS_TEXT_MAX = 16_000

export function instructionsTooLongMessage(length: number): string {
  return `Las instrucciones del equipo, del space y de orquestador ocupan ${length.toLocaleString('es')} caracteres, y Grok las recibe por la línea de comandos (máximo ${INSTRUCTIONS_TEXT_MAX.toLocaleString('es')}). Acórtalas en Ajustes.`
}

export const SESSION_SETTINGS_ERROR = 'No se pudo leer el settings de sesión de Orquesta para combinarlo con lo heredado.'

/** Cada cuánto, como mucho, se podan las carpetas `run/<sha>` que ya no usa nadie (al preparar un lanzamiento). */
export const PRUNE_EVERY_MS = 10 * 60_000

export type CascadeStore = Pick<
  AppStore,
  | 'getSpace'
  | 'getSpaces'
  | 'getHostSettings'
  | 'setHostSettings'
  | 'getAgentDefaultsPatch'
  | 'setAgentDefaultsPatch'
  | 'getCascadeOptOuts'
  | 'setCascadeOptOut'
  | 'getMcpApprovals'
  | 'setMcpApproval'
  | 'getProviderDefaultsPatch'
  | 'setProviderDefaultsPatch'
>

export interface CascadeServiceDeps {
  store: CascadeStore
  /** Raíces de los niveles (`config/levels.ts`). */
  levels: Pick<ConfigLevels, 'chain' | 'canonical'>
  /** Lectura de los archivos de una raíz, con las carpetas prohibidas y los límites de su nivel. */
  config: Pick<ConfigService, 'overviewAt' | 'readAt'>
  launchFiles: Pick<LaunchFiles, 'ensure' | 'prune'>
  /** Carpetas `run/<sha>` de los agentes vivos (`AgentManager.cascadeDirsInUse`): no se podan. */
  dirsInUse?(): Iterable<string>
  /** Tras cambiar «Nuevos agentes» del equipo, como `host-settings:set` (para avisar a los visores). */
  onHostSettingsChanged?(patch: Partial<HostSettings>, settings: HostSettings): void
  /** Docs para los agentes del repo (`docs/agentLine.ts`): la línea del prompt y las carpetas de `--add-dir`. */
  docsAgent?(projectPath: string): Promise<DocsAgentInfo>
  now?: () => number
}

/** Un lanzamiento: el repo (ruta canónica, ya comprobada), el tipo y lo elegido a mano en el diálogo. */
export interface PrepareLaunchInput {
  projectPath: string
  kind: AgentKind
  /** Capa `dialog`: solo lo que trae la petición (`dialogLayer`). */
  dialog: AgentDefaultsPatch
  session: AgentSessionHooks | null
}

export interface PreparedLaunch {
  /** Para `AgentManager.launch`: `{ ...lo demás, ...prepared.plan }` (flags ya resueltos y archivos). */
  plan: Required<Pick<AgentLaunchPlan, 'model' | 'effort' | 'permissionMode' | 'orchestrate'>> & { cascade: AgentCascadeLaunch }
  /** `--agent` del `orquestador.md` heredado, si el repo no tiene el suyo; null si no hay. */
  orchestratorAgent: string | null
  /** La vista de la cascada desde el repo (lo que recibe este agente). */
  view: CascadeView
}

async function isDirectory(path: string): Promise<boolean> {
  const st = await fs.stat(path).catch(() => null)
  return st?.isDirectory() ?? false
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Las raíces de `chain` por nivel. */
function split(roots: readonly ConfigRoot[]): { machine: ConfigRoot | null; space: ConfigRoot | null; repo: ConfigRoot | null } {
  return {
    machine: roots.find((r) => r.level.kind === 'machine') ?? null,
    space: roots.find((r) => r.level.kind === 'space') ?? null,
    repo: roots.find((r) => r.level.kind === 'repo') ?? null
  }
}

/** ¿`child` está dentro de `parent` (o es ella)? Para saber si Claude Code lee solo el CLAUDE.md del space. */
function isInsideDir(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../'))
}

export class CascadeService {
  private readonly now: () => number
  private lastPrune = Number.NEGATIVE_INFINITY

  constructor(private readonly deps: CascadeServiceDeps) {
    this.now = deps.now ?? Date.now
  }

  // ── Canales ──

  /** `cascade:view`: lo heredado en ese nivel y de dónde sale cada cosa (la misma resolución que al lanzar). */
  async view(level: ConfigLevel): Promise<CascadeView> {
    return (await this.resolve(await this.deps.levels.chain(level), null)).view
  }

  /** `cascade:set-opt-out`: «No usar aquí» (`off`) o volver a usar un elemento heredado. Devuelve la vista nueva. */
  async setOptOut(level: InheritingLevel, section: CascadeSection, name: string, off: boolean): Promise<CascadeView> {
    const canonical = (await this.deps.levels.canonical(level)) as InheritingLevel
    this.deps.store.setCascadeOptOut(canonical, section, name, off)
    return this.view(canonical)
  }

  /**
   * `cascade:approve-mcp`: aprueba un servidor MCP del equipo o de un space con la huella que se vio. Si el archivo
   * cambió desde entonces (otra huella) o el servidor ya no está, falla. Devuelve la vista de ese nivel.
   */
  async approveMcp(level: UpperLevel, name: string, fingerprint: string): Promise<CascadeView> {
    const roots = await this.deps.levels.chain(level)
    const own = roots[roots.length - 1] as ConfigRoot
    const server = (await this.snapshot(own)).mcp.find((s) => s.name === name)
    if (!server) throw new Error(MCP_GONE_MESSAGE)
    if (mcpFingerprint(server.config) !== fingerprint) throw new Error(MCP_CHANGED_MESSAGE)
    this.deps.store.setMcpApproval(own.level as UpperLevel, name, fingerprint)
    return (await this.resolve(roots, null)).view
  }

  /** `agent-defaults:get-level`: «Nuevos agentes» en ese nivel (solo lee el settings de cada nivel, no la cascada). */
  async agentDefaults(level: ConfigLevel): Promise<AgentDefaultsView> {
    const roots = split(await this.deps.levels.chain(level))
    const canonical = (roots.repo ?? roots.space ?? roots.machine)?.level ?? level
    const spaceId = await this.spaceIdOf(roots)
    // Un space cuya carpeta es el propio repo: su settings es el del repo (como en `resolve`).
    const spaceRoot = roots.space && !(roots.repo && samePath(roots.space.dir, roots.repo.dir)) ? roots.space : null
    const [machineSettings, spaceSettings, repoSettings] = await Promise.all([
      roots.machine ? this.readSettings(roots.machine) : null,
      spaceRoot ? this.readSettings(spaceRoot) : null,
      roots.repo ? this.readSettings(roots.repo) : null
    ])
    const { store } = this.deps
    return agentDefaultsView(
      canonical,
      {
        machine: store.getHostSettings().agentDefaults,
        machineFile: machineSettings ? repoFileDefaults(machineSettings) : null,
        space: spaceId ? store.getAgentDefaultsPatch({ kind: 'space', spaceId }) : null,
        spaceFile: spaceSettings ? repoFileDefaults(spaceSettings) : null,
        repo: roots.repo ? store.getAgentDefaultsPatch(roots.repo.level as InheritingLevel) : null,
        repoFile: repoSettings ? repoFileDefaults(repoSettings) : null
      },
      spaceId ? (store.getSpace(spaceId)?.name ?? null) : null
    )
  }

  /**
   * `agent-defaults:set-level`: fija o quita campos en ese nivel. En el equipo cambia `HostSettings.agentDefaults` (un
   * campo quitado vuelve al de fábrica) y avisa con `onHostSettingsChanged`; en un space o un repo, su parche.
   */
  async setAgentDefaults(level: ConfigLevel, change: AgentDefaultsChange): Promise<AgentDefaultsView> {
    const canonical = await this.deps.levels.canonical(level)
    const { store } = this.deps
    const see = change.set.linksSee
    if (see !== undefined && !linksSeeAllowedAt(canonical.kind, see)) throw new Error(LINKS_SEE_ALL_ONLY_MACHINE_MESSAGE)
    if (canonical.kind === 'machine') {
      const current = store.getHostSettings().agentDefaults
      const next = resolveAgentDefaults({ machine: applyAgentDefaultsChange(current, change) }).value
      const settings = store.setHostSettings({ agentDefaults: next })
      this.deps.onHostSettingsChanged?.({ agentDefaults: next }, settings)
    } else {
      store.setAgentDefaultsPatch(canonical, applyAgentDefaultsChange(store.getAgentDefaultsPatch(canonical), change))
    }
    return this.agentDefaults(canonical)
  }

  // ── Lanzar y reanudar ──

  /**
   * Para los proveedores sin cascada (Grok): el modo orquestador y las instrucciones extra como texto. Primero las
   * instrucciones del equipo y del space (su `CLAUDE.md` y su `AGENTS.md`: Grok no sube por encima de la raíz del
   * repo), después las de orquestador y la petición del resumen, con «Nuevos agentes» resueltos en el repo. Solo
   * `orchestrate`, `instructions` y `summary`: el modelo, el esfuerzo y los permisos van en `providerLaunchDefaults`. Hoy
   * solo lo usa Grok: las instrucciones de orquestador por defecto (las de Claude) se cambian por las suyas
   * (`grokAgentDefaults`).
   * Sin archivo de agente, un agente de tipo orquestador es uno normal con las instrucciones de orquestador. Si el repo
   * ya no es de ningún space, los del equipo. Lanza (`instructionsTooLongMessage`) si el texto no cabe en la línea de
   * comandos.
   */
  async providerInstructions(
    projectPath: string,
    kind: AgentKind,
    orchestrate?: boolean
  ): Promise<{ orchestrate: boolean; text: string }> {
    let defaults: AgentDefaults
    try {
      defaults = (await this.agentDefaults({ kind: 'repo', projectPath })).resolved
    } catch {
      defaults = this.deps.store.getHostSettings().agentDefaults
    }
    const on = kind === 'orchestrator' || (orchestrate ?? defaults.orchestrate)
    const own = appendedSystemPrompt('claude', on, grokAgentDefaults(defaults))
    const upper = (await this.resolve(await this.repoChain(projectPath), null)).launch.upperInstructions
    const docs = await this.docsAgent(projectPath)
    const text = withDocsLine(composeSystemPrompt(upper, own), docs.line)
    if (text.length > INSTRUCTIONS_TEXT_MAX) throw new Error(instructionsTooLongMessage(text.length))
    return { orchestrate: on, text }
  }

  /** Docs del repo para sus agentes; sin el servicio (o si falla), nada. */
  private async docsAgent(projectPath: string): Promise<DocsAgentInfo> {
    if (!this.deps.docsAgent) return { line: null, dirs: [] }
    return this.deps.docsAgent(projectPath).catch(() => ({ line: null, dirs: [] }))
  }

  /** La cadena de un repo; si ya no es de ningún space, el equipo y el propio repo. */
  private async repoChain(projectPath: string): Promise<ConfigRoot[]> {
    try {
      return await this.deps.levels.chain({ kind: 'repo', projectPath })
    } catch {
      return [...(await this.deps.levels.chain(MACHINE_LEVEL)), repoConfigRoot(projectPath)]
    }
  }

  // ── «Nuevos agentes» de los demás proveedores ──

  /** `provider-defaults:get-level`: los de ese proveedor en ese nivel (nunca los de Claude). */
  async providerDefaults(provider: DefaultsProviderId, level: ConfigLevel): Promise<ProviderDefaultsView> {
    if (!isDefaultsProvider(provider)) throw new Error(CLAUDE_DEFAULTS_MESSAGE)
    const roots = split(await this.deps.levels.chain(level))
    const canonical = (roots.repo ?? roots.space ?? roots.machine)?.level ?? level
    const spaceId = await this.spaceIdOf(roots)
    const { store } = this.deps
    return providerDefaultsView(
      provider,
      canonical,
      {
        machine: store.getProviderDefaultsPatch(provider, MACHINE_LEVEL),
        space: spaceId ? store.getProviderDefaultsPatch(provider, { kind: 'space', spaceId }) : null,
        repo: roots.repo ? store.getProviderDefaultsPatch(provider, roots.repo.level) : null
      },
      spaceId ? (store.getSpace(spaceId)?.name ?? null) : null
    )
  }

  /** `provider-defaults:set-level`: fija o quita campos en ese nivel, con los catálogos del proveedor. */
  async setProviderDefaults(
    provider: DefaultsProviderId,
    level: ConfigLevel,
    change: ProviderDefaultsChange
  ): Promise<ProviderDefaultsView> {
    if (!isDefaultsProvider(provider)) throw new Error(CLAUDE_DEFAULTS_MESSAGE)
    const canonical = await this.deps.levels.canonical(level)
    const { store } = this.deps
    const next = applyProviderDefaultsChange(store.getProviderDefaultsPatch(provider, canonical), change)
    const error = providerDefaultsError(provider, next)
    if (error) throw new Error(error)
    store.setProviderDefaultsPatch(provider, canonical, next)
    return this.providerDefaults(provider, canonical)
  }

  /**
   * Modelo, esfuerzo y modo de permisos de un agente nuevo de ese proveedor en el repo: lo elegido en el diálogo
   * (`dialog`, solo lo que trae la petición) y, para lo demás, lo resuelto en repo > space > equipo. null = lo de su CLI.
   * Si el repo ya no es de ningún space, el equipo.
   */
  async providerLaunchDefaults(
    provider: DefaultsProviderId,
    projectPath: string,
    dialog: ProviderAgentDefaultsPatch
  ): Promise<ProviderAgentDefaults> {
    let view: ProviderDefaultsView
    try {
      view = await this.providerDefaults(provider, { kind: 'repo', projectPath })
    } catch {
      view = await this.providerDefaults(provider, MACHINE_LEVEL)
    }
    return resolveProviderDefaults({ repo: view.resolved, dialog }).value
  }

  /**
   * Lo que recibe un agente nuevo del repo: flags resueltos (`--model`, `--effort` y `--permission-mode` solo si no los
   * fija un settings: el del repo, o el del equipo o el space, que van en el `--settings`) y los archivos por
   * lanzamiento. Lanza si no se pueden escribir.
   */
  async prepareLaunch(input: PrepareLaunchInput): Promise<PreparedLaunch> {
    const roots = await this.deps.levels.chain({ kind: 'repo', projectPath: input.projectPath })
    const { resolved, flags, cascade } = await this.prepare(roots, input.kind, input.dialog, input.session)
    return {
      plan: {
        model: flags.model,
        effort: flags.effort,
        permissionMode: flags.permissionMode,
        orchestrate: flags.orchestrate,
        cascade
      },
      orchestratorAgent: resolved.launch.orchestratorAgent,
      view: resolved.view
    }
  }

  /**
   * La cascada de ahora para reanudar un agente guardado (`--settings`, `--mcp-config` y `--add-dir` no se restauran),
   * con su modo orquestador. Los flags siguen siendo los del registro. Si el repo ya no es de ningún space, solo el
   * equipo y el propio repo.
   */
  /**
   * Los archivos de Assist (Claude), sin nada heredado: su carpeta no es un repo de ningún space. `--settings` con la
   * sesión de Orquesta, el MCP de Orquesta permitido, escribir solo en `notas/` y lo que nunca puede usar (manda aunque
   * la carpeta no esté en confianza: paso 0); `--mcp-config` solo con el de Orquesta (va con `--strict-mcp-config`).
   */
  async prepareAssist(session: AgentSessionHooks | null): Promise<AgentCascadeLaunch> {
    const settings = mergeSettings(await this.sessionSettings(session), {
      permissions: {
        allow: [CLAUDE_MCP_ALLOW_RULE, ...ASSIST_ALLOW_RULES],
        deny: [...ASSIST_DENY_RULES]
      }
    })
    const paths = await this.deps.launchFiles.ensure({
      settings,
      mcpServers: withOrquestaMcp({}, true),
      agents: [],
      skills: [],
      prompt: ''
    })
    this.maybePrune()
    return {
      settingsPath: paths.settingsPath,
      mcpConfigPath: paths.mcpConfigPath,
      addDir: null,
      promptPath: null,
      env: {},
      runDir: paths.dir,
      mcp: true
    }
  }

  async prepareResume(record: AgentRecord, session: AgentSessionHooks | null): Promise<AgentCascadeLaunch> {
    let roots: ConfigRoot[]
    try {
      roots = await this.deps.levels.chain({ kind: 'repo', projectPath: record.projectPath })
    } catch {
      roots = [...(await this.deps.levels.chain(MACHINE_LEVEL)), repoConfigRoot(record.projectPath)]
    }
    const dialog: AgentDefaultsPatch = { orchestrate: record.orchestrate === true }
    return (await this.prepare(roots, record.kind, dialog, session)).cascade
  }

  private async prepare(
    roots: readonly ConfigRoot[],
    kind: AgentKind,
    dialog: AgentDefaultsPatch,
    session: AgentSessionHooks | null
  ): Promise<{ resolved: ResolvedCascade; flags: LaunchFlags; cascade: AgentCascadeLaunch }> {
    const resolved = await this.resolve(roots, dialog)
    const { launch } = resolved
    const flags = launchFlags(resolved.agentDefaults, launch.settings)
    const repoRoot = [...roots].reverse().find((r) => r.level.kind === 'repo')
    const docs = repoRoot ? await this.docsAgent(repoRoot.dir) : { line: null, dirs: [] }
    const prompt = withDocsLine(
      composeSystemPrompt(launch.instructions, appendedSystemPrompt(kind, flags.orchestrate, flags.defaults)),
      docs.line
    )
    // Un solo `--settings`: lo heredado debajo y lo de Orquesta (hooks http, status line, dictado y leer siempre
    // `AGENTS.md`) encima. Sin nada heredado vale el settings de sesión tal cual, que ya lo lleva; sin él (el servidor
    // de hooks no arrancó), se escribe uno solo con lo heredado y `AGENTS_MD_SETTINGS`.
    // Agentes que se coordinan: el MCP de Orquesta (sin secretos: puerto y token por variables) y su permiso en el
    // `--settings`. El nombre `orquesta` es reservado: lo heredado con ese nombre nunca se pasa.
    const mcp = flags.defaults.linksEnabled
    const mcpServers = withOrquestaMcp(launch.mcpServers, mcp)
    const needsFile = Object.keys(launch.settings).length > 0 || !session || mcp
    let settings = needsFile
      ? mergeSettings(mergeSettings(launch.settings, { ...AGENTS_MD_SETTINGS }), await this.sessionSettings(session))
      : null
    if (settings && mcp) settings = mergeSettings(settings, { permissions: { allow: [CLAUDE_MCP_ALLOW_RULE] } })
    const paths = await this.deps.launchFiles.ensure({
      settings,
      mcpServers,
      agents: launch.agents,
      skills: launch.skills,
      prompt
    })
    this.maybePrune()
    return {
      resolved,
      flags,
      cascade: {
        settingsPath: paths.settingsPath,
        mcpConfigPath: paths.mcpConfigPath,
        addDir: paths.addDir,
        docsDirs: docs.dirs,
        promptPath: paths.promptPath,
        env: flags.orchestrate ? orchestratorEnv(flags.defaults) : {},
        runDir: paths.dir,
        mcp
      }
    }
  }

  /** El settings de sesión de Orquesta, para combinarlo. Sin él, los hooks de la app no llegarían: se falla. */
  private async sessionSettings(session: AgentSessionHooks | null): Promise<JsonObject> {
    if (!session) return {}
    try {
      const parsed = JSON.parse((await fs.readFile(session.settingsPath, 'utf8')).replace(/^\uFEFF/, '')) as unknown
      if (isObject(parsed)) return parsed
    } catch (error) {
      throw new Error(SESSION_SETTINGS_ERROR, { cause: error })
    }
    throw new Error(SESSION_SETTINGS_ERROR)
  }

  private maybePrune(): void {
    const now = this.now()
    if (now - this.lastPrune < PRUNE_EVERY_MS) return
    this.lastPrune = now
    void this.deps.launchFiles
      .prune(this.deps.dirsInUse?.() ?? [])
      .catch((error) => console.warn('[cascade] No se pudo podar run/:', error))
  }

  // ── Lectura de los niveles ──

  /** Space del nivel: el de `chain` o, si su carpeta ya no existe, el que registra el repo (cuenta su parche y lo demás). */
  private async spaceIdOf(roots: ReturnType<typeof split>): Promise<string | null> {
    if (roots.space?.level.kind === 'space') return roots.space.level.spaceId
    if (!roots.repo) return null
    return (await findRegisteredRepoSpace(roots.repo.dir, this.deps.store.getSpaces()).catch(() => null))?.spaceId ?? null
  }

  private async resolve(chain: readonly ConfigRoot[], dialog: AgentDefaultsPatch | null): Promise<ResolvedCascade> {
    const roots = split(chain)
    const level = (chain[chain.length - 1] as ConfigRoot).level
    const spaceId = await this.spaceIdOf(roots)
    const space = spaceId ? (this.deps.store.getSpace(spaceId) ?? null) : null
    // Un space cuya carpeta es el propio repo: su settings y su CLAUDE.md son los del repo, no se heredan.
    const sameAsRepo = !!roots.space && !!roots.repo && samePath(roots.space.dir, roots.repo.dir)
    const [machine, spaceFiles, repo] = await Promise.all([
      roots.machine ? this.snapshot(roots.machine) : null,
      roots.space && !sameAsRepo ? this.snapshot(roots.space) : null,
      roots.repo ? this.snapshot(roots.repo) : null
    ])
    const { store } = this.deps
    const spaceLevel = spaceId ? ({ kind: 'space', spaceId } as const) : null
    const repoLevel = roots.repo ? (roots.repo.level as InheritingLevel) : null
    const input: CascadeInput = {
      level,
      machine,
      space:
        spaceId && space
          ? {
              spaceId,
              name: space.name,
              files: spaceFiles,
              containsRepo: roots.repo && roots.space ? isInsideDir(roots.space.dir, roots.repo.dir) : true
            }
          : null,
      repo,
      optOuts: {
        space: spaceLevel ? store.getCascadeOptOuts(spaceLevel) : null,
        repo: repoLevel ? store.getCascadeOptOuts(repoLevel) : null
      },
      approvals: {
        machine: store.getMcpApprovals(MACHINE_LEVEL),
        space: spaceLevel ? store.getMcpApprovals(spaceLevel) : {}
      },
      agentDefaults: {
        machine: store.getHostSettings().agentDefaults,
        space: spaceLevel ? store.getAgentDefaultsPatch(spaceLevel) : null,
        repo: repoLevel ? store.getAgentDefaultsPatch(repoLevel) : null,
        dialog
      }
    }
    return resolveCascade(input)
  }

  /** Lo que hay en una raíz. Lo que no se puede leer cuenta como que no está (con aviso en la consola). */
  private async snapshot(root: ConfigRoot): Promise<LevelSnapshot> {
    const { dir, level } = root
    if (!(await isDirectory(dir))) return emptySnapshot(dir)
    const [overview, settings, claudeMd, agentsMd] = await Promise.all([
      this.deps.config.overviewAt(root).catch((error: unknown) => {
        console.warn(`[cascade] No se pudo leer la configuración de ${dir}:`, error)
        return null
      }),
      this.readSettings(root),
      level.kind === 'repo' ? Promise.resolve(null) : this.readText(root, { kind: 'claudeMd', file: 'CLAUDE.md' }),
      level.kind === 'repo' ? Promise.resolve(null) : this.readText(root, { kind: 'agentsMd' })
    ])
    return {
      root: dir,
      claudeMd,
      agentsMd,
      settings,
      agents: overview ? [...(overview.orchestrator ? [overview.orchestrator] : []), ...overview.agents] : [],
      skills: overview?.skills ?? [],
      mcp: overview?.mcp.servers ?? [],
      hooks: overview?.hooks ?? []
    }
  }

  /** Los settings que cuentan en el nivel, de menos a más prioridad (null: no existe o no es un objeto JSON). */
  private readSettings(root: ConfigRoot): Promise<(JsonObject | null)[]> {
    return Promise.all(
      LEVEL_SETTINGS_SCOPES[root.level.kind].map(async (scope) => {
        const text = await this.readText(root, { kind: 'settings', scope })
        if (text === null) return null
        try {
          const parsed = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown
          return isObject(parsed) ? parsed : null
        } catch {
          return null
        }
      })
    )
  }

  private async readText(root: ConfigRoot, ref: ConfigFileRef): Promise<string | null> {
    try {
      const file = await this.deps.config.readAt(root, ref)
      return file.exists ? file.content : null
    } catch (error) {
      console.warn(`[cascade] No se pudo leer ${ref.kind} de ${root.dir}:`, error)
      return null
    }
  }
}

/**
 * Entrada del MCP de Orquesta en el `--mcp-config` de Claude (paso 0: Claude expande `${VAR}` en ese archivo). Igual para
 * todos los agentes: no rompe la carpeta `run/<sha>` compartida.
 */
export const ORQUESTA_MCP_ENTRY: JsonObject = {
  type: 'http',
  url: `http://127.0.0.1:\${${MCP_PORT_ENV}}${MCP_PATH}`,
  headers: { Authorization: `Bearer \${${MCP_TOKEN_ENV}}` }
}

/** Los servidores heredados sin el nombre reservado y, si el agente lo lleva, con el de Orquesta. */
export function withOrquestaMcp(servers: Record<string, JsonObject>, on: boolean): Record<string, JsonObject> {
  const out: Record<string, JsonObject> = {}
  for (const [name, config] of Object.entries(servers)) if (name.toLowerCase() !== MCP_SERVER_NAME) out[name] = config
  if (on) out[MCP_SERVER_NAME] = ORQUESTA_MCP_ENTRY
  return out
}
