// Handlers de los canales del anfitrión. Reciben argumentos ya validados por `dispatch.ts` (zod y ámbito).

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute } from 'node:path'
import { launchTitleSource } from '@shared/agentTitle'
import { isDefaultsProvider } from '@shared/cascade'
import type { ProviderAgentDefaultsPatch } from '@shared/cascade'
import { isGithubSetupTask } from '@shared/github'
import { HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import { agentProvider, missingCliMessage, PROVIDER_INFO } from '@shared/providers'
import { slugify, uniqueSlug } from '@shared/slug'
import type { AgentCreatedBy } from '@shared/agentLinks'
import type { AssistConfigPatch, AssistGrantInput, AssistProposalEdit, AssistState } from '@shared/assist'
import type {
  AgentInfo,
  ClaudeAuthStatus,
  HostInfo,
  HostSettings,
  HostStatus,
  HostStopOptions,
  LaunchRequest,
  MachineIconChoice,
  MachineIconId,
  MachineIdentity,
  MachineKind,
  Project,
  ProjectAddResult,
  RateLimits,
  Space
} from '@shared/types'
import { WORKTREE_NO_COMMITS_MESSAGE } from '@shared/types'
import type { AccountService } from '../accounts/accountService'
import type { BackupService } from '../backup/backupService'
import type { AgentHistory } from '../agents/agentHistory'
import type { AgentManager, AgentSessionHooks } from '../agents/agentManager'
import { inspectProject, worktreePath } from '../agents/worktree'
import type { CascadeService } from '../cascade/cascadeService'
import { dialogLayer } from '../cascade/resolve'
import type { ConfigService } from '../config/configService'
import type { ConfigWatcher } from '../config/configWatcher'
import type { ConfigLevels } from '../config/levels'
import type { Env } from '../env/shellEnv'
import type { ProcRunner } from '../procs/procRunner'
import type { SetupManager } from '../procs/setupTasks'
import { cliPathOf, defaultProviderRegistry } from '../providers/registry'
import type { ProviderRegistry } from '../providers/registry'
import type { ServerManager } from '../servers/serverManager'
import { createProjectFolder, findParentRepo, gitInit, PendingInitStore } from '../spaces/projects'
import { findRegisteredRepo, findRegisteredRepoSpace, isGitRepo, isScanLocation, samePath, scanRepos } from '../spaces/scanRepos'
import type { AppStore } from '../store/appStore'
import type { DictationService } from '../voice/dictation'
import type { HostAutostartApi } from './autostart/hostFlag'
import type { HostHandlers, HostInvokeHandlers, HostSendHandlers } from './dispatch'
import type { DocsHost } from '../docs/docsHost'
import type { FolderBrowser } from './fsBrowse'
import type { GithubService } from './githubService'
import type { AvailabilityMonitor } from './availability/availabilityMonitor'
import type { HealthMonitor } from './health/healthMonitor'
import { NETWORK_UNAVAILABLE_MESSAGE } from './network'
import type { HostNetworkApi } from './network'

/** Lo que necesitan los canales del anfitrión (todo lo de esta máquina). */
export interface HostHandlerDeps {
  store: AppStore
  manager: AgentManager
  /** Fase 5: dormidos y archivados, reanudar y worktrees. */
  history: AgentHistory
  getEnv(): Promise<Env>
  getHostInfo(): Promise<HostInfo>
  /** Tipo de esta máquina (`machineKind.ts`), detectado una vez al arrancar; null si no se pudo. */
  getMachineKind(): Promise<MachineKind | null>
  /** Cuentas de Claude: entorno por cuenta, cascada, sesión, alta/baja y fijadas por space y repo. */
  accounts: AccountService
  /** Adaptadores de proveedor (worktrees de Grok). Omitido = el registro por defecto. */
  providers?: ProviderRegistry
  /** `--settings` y entorno de los hooks; null si el servidor de hooks no está disponible. */
  getSessionHooks(): Promise<AgentSessionHooks | null>
  /** Límites de la cuenta global (compatibilidad con la interfaz de una sola cuenta). */
  getRateLimits(): RateLimits
  /** Vacía la caché de `getHostInfo()` y vuelve a buscar `claude`. */
  recheckClaude(): Promise<HostInfo>
  /** Sesión de la cuenta global (compatibilidad). */
  claudeAuthStatus(): Promise<ClaudeAuthStatus>
  setup: SetupManager
  servers: ServerManager
  /** Terminales de los procesos auxiliares (servidores y tareas de la bienvenida). */
  procs: ProcRunner
  /** Fase 4: archivos de configuración de Claude Code de los repos. */
  config: ConfigService
  configWatcher: ConfigWatcher
  /** Ajustes por nivel (equipo, space y repo): de cada `ConfigLevel` a su raíz, con sus archivos y su vigilancia. */
  configLevels: Pick<ConfigLevels, 'overview' | 'read' | 'preview' | 'apply' | 'watch'>
  /**
   * La cascada: lo heredado en cada nivel, «No usar aquí», aprobación de MCP, «Nuevos agentes» por nivel y lo que
   * recibe cada agente al lanzarlo (`prepareLaunch`).
   */
  cascade: Pick<
    CascadeService,
    | 'view'
    | 'setOptOut'
    | 'approveMcp'
    | 'agentDefaults'
    | 'setAgentDefaults'
    | 'prepareLaunch'
    | 'providerInstructions'
    | 'providerDefaults'
    | 'setProviderDefaults'
    | 'providerLaunchDefaults'
  >
  /** Tras guardar ajustes (p. ej. para regenerar el settings de sesión si cambia el idioma del dictado). */
  onHostSettingsChanged?(patch: Partial<HostSettings>, settings: HostSettings): void
  /**
   * Pide la parada ordenada del proceso del anfitrión («Parar este equipo», o para actualizar con `forUpdate`).
   * Solo la da el anfitrión aparte (`host/main.ts`); sin ella, `host:stop` falla (la ventana con el anfitrión
   * dentro se cierra a su manera).
   */
  requestStop?(options: HostStopOptions): void
  /** `host:status`: pid, versión y compilación, desde cuándo, visores y trabajo vivo. */
  hostStatus(): HostStatus
  /**
   * Escucha por Tailscale, códigos y dispositivos (`network.ts`). Solo en el anfitrión aparte; sin ella, esos
   * canales responden con `NETWORK_UNAVAILABLE_MESSAGE`.
   */
  network?(): HostNetworkApi | null
  /** Arranque con el sistema de `host.json`. Solo en el anfitrión aparte; sin él, sus canales responden con error. */
  autostart?(): HostAutostartApi | null
  /**
   * Cambia el nombre de esta máquina (`host.json` y el `welcome`) y lo avisa a sus visores locales. Solo en el
   * anfitrión aparte; sin él, `machine:rename` responde con `MACHINE_RENAME_UNAVAILABLE_MESSAGE`.
   */
  renameMachine?(name: string): Promise<MachineIdentity>
  /**
   * Cambia (o, con null, quita) el icono de esta máquina (`host.json` y el `welcome`) y lo avisa a todos sus visores.
   * Solo en el anfitrión aparte; sin él, `machine:set-icon` responde con `MACHINE_ICON_UNAVAILABLE_MESSAGE`.
   */
  setMachineIcon?(icon: MachineIconId | null): Promise<MachineIconChoice>
  /** Docs por nivel (`main/docs/`). Omitido: los canales `docs:*` fallan (anfitrión sin docs en los tests). */
  docs?: DocsHost
  /**
   * Assist en esta máquina (`main/assist/`). Se pide al usarlo (se arma después de los canales: lanza agentes con
   * ellos). Sin él, `assist:*` y `agent:deliver` responden con `ASSIST_UNAVAILABLE_MESSAGE`.
   */
  assist?(): HostAssistApi | null
  /** Explorador de carpetas con handles opacos (`fsBrowse.ts`), para elegir una carpeta desde otra máquina. */
  folders: Pick<FolderBrowser, 'browse' | 'resolve'>
  /** GitHub con el `gh` de esta máquina: estado, tareas de instalar e iniciar sesión (`githubService.ts`). */
  github: Pick<GithubService, 'status' | 'tasks' | 'run'>
  /** Salud de esta máquina (`health/healthMonitor.ts`): lo último medido y el muestreo rápido mientras se mira. */
  health: Pick<HealthMonitor, 'snapshot' | 'watch'>
  /** Disponibilidad de esta máquina y su perfil de energía (`availability/availabilityMonitor.ts`). */
  availability: Pick<AvailabilityMonitor, 'get' | 'applyOffice' | 'restore'>
  /** Dictado con el micro de esta máquina (`voice/dictation.ts`), solo para su visor local. */
  dictation: Pick<DictationService, 'status' | 'prepare' | 'tap' | 'cancel'>
  /** Copia continua en GitHub (`backup/backupService.ts`). Sin ella, `backup:*` responde que no está disponible. */
  backup?: Pick<BackupService, 'status' | 'set' | 'runNow' | 'list' | 'restore' | 'deleteCopies' | 'createRepo'> | null
}

export const BACKUP_UNAVAILABLE_MESSAGE = 'La copia en GitHub no está disponible en este equipo.'
export const ASSIST_UNAVAILABLE_MESSAGE = 'Assist no está disponible en este equipo.'

/** Lo de Assist que usan los canales (`assist/assistService.ts`). */
export interface HostAssistApi {
  state(): AssistState
  configure(patch: AssistConfigPatch): Promise<AssistState>
  send(text: string): Promise<AssistState>
  newConversation(): Promise<AssistState>
  pause(paused: boolean): AssistState
  addGrant(grant: AssistGrantInput): AssistState
  revokeGrant(grantId: string): AssistState
  respond(proposalId: string, decision: 'do' | 'no', edit?: AssistProposalEdit): Promise<AssistState>
  undo(activityId: string): Promise<AssistState>
  /** Mensaje de Assist (de otra máquina, por el relé) a un agente vivo de esta. */
  deliver(agentId: string, text: string): { sent: true } | { queued: number }
}

export const HOST_STOP_UNAVAILABLE_MESSAGE = 'Este equipo no se puede parar desde aquí.'
export const AUTOSTART_UNAVAILABLE_MESSAGE = 'El arranque con el sistema no está disponible en este anfitrión.'
export const MACHINE_RENAME_UNAVAILABLE_MESSAGE = 'El nombre de este equipo no se puede cambiar ahora.'
export const MACHINE_ICON_UNAVAILABLE_MESSAGE = 'El icono de este equipo no se puede cambiar ahora.'
export const NO_ORCHESTRATOR_MESSAGE =
  'Este repo no tiene .claude/agents/orquestador.md, y tampoco lo hereda de su space ni del equipo.'

const NOT_A_REPO_MESSAGE = 'Esa carpeta no es un repo de ninguno de tus spaces.'

/** Capa `dialog` de un proveedor que no es Claude: solo lo que trae la petición (ya validado con sus catálogos). */
export function providerDialogLayer(
  request: Pick<LaunchRequest, 'model' | 'effort' | 'permissionMode'>
): ProviderAgentDefaultsPatch {
  const patch: ProviderAgentDefaultsPatch = {}
  if (request.model !== undefined) patch.model = request.model
  if (request.effort !== undefined) patch.effort = request.effort
  if (request.permissionMode !== undefined) patch.permissionMode = request.permissionMode
  return patch
}

async function requireRepo(store: AppStore, projectPath: string): Promise<string> {
  const repo = await findRegisteredRepo(projectPath, store.getSpaces())
  if (!repo) throw new Error(NOT_A_REPO_MESSAGE)
  return repo
}

/** Repo registrado y el space que lo contiene (para la cuenta del space en la cascada). */
async function requireRepoSpace(store: AppStore, projectPath: string): Promise<{ repo: string; spaceId: string }> {
  const found = await findRegisteredRepoSpace(projectPath, store.getSpaces())
  if (!found) throw new Error(NOT_A_REPO_MESSAGE)
  return found
}

/** Las rutas de los canales de ámbito `local` vienen de un diálogo nativo: absolutas en esta máquina. */
function requireAbsolute(path: string): string {
  if (!isAbsolute(path)) throw new Error('La ruta tiene que ser absoluta.')
  return path
}

/** Quién lanza un agente que no pide el usuario: otro agente por el MCP de Orquesta (`agent_new`). */
export interface LaunchOrigin {
  createdBy?: AgentCreatedBy
}

/**
 * ¿Lleva alguna cuenta de Grok de esta máquina el MCP de Orquesta? Si algún nivel enciende «Agentes que se coordinan»
 * (equipo, spaces o repos) o Assist vive aquí con Grok.
 */
export function anyLinksEnabled(
  store: Pick<AppStore, 'getHostSettings' | 'anyAgentDefaultsPatch'> & Partial<Pick<AppStore, 'getAssist'>>
): boolean {
  const assist = store.getAssist?.()
  if (assist?.enabled && assist.provider === 'grok') return true
  return store.getHostSettings().agentDefaults.linksEnabled || store.anyAgentDefaultsPatch((p) => p.linksEnabled === true)
}

/** Los canales y, para el MCP de Orquesta, el mismo «Nuevo agente» con su origen. */
export interface HostHandlersWithLaunch extends HostHandlers {
  launchAgent(request: LaunchRequest, origin?: LaunchOrigin): Promise<AgentInfo>
}

/** Todos los canales del anfitrión: los del renderer y los de ámbito `local` del visor de esta máquina. */
export function createHostHandlers(deps: HostHandlerDeps): HostHandlersWithLaunch {
  const { store, manager, accounts, history, config, configWatcher, configLevels, cascade, servers, procs } = deps
  const liveIn = (repo: string) => manager.liveAgents((r) => samePath(r.projectPath, repo))
  const network = (): HostNetworkApi => {
    const net = deps.network?.() ?? null
    if (!net) throw new Error(NETWORK_UNAVAILABLE_MESSAGE)
    return net
  }
  const backup = (): NonNullable<HostHandlerDeps['backup']> => {
    if (!deps.backup) throw new Error(BACKUP_UNAVAILABLE_MESSAGE)
    return deps.backup
  }
  const docs = (): DocsHost => {
    if (!deps.docs) throw new Error('Los docs no están disponibles en esta máquina.')
    return deps.docs
  }
  const assist = (): HostAssistApi => {
    const api = deps.assist?.() ?? null
    if (!api) throw new Error(ASSIST_UNAVAILABLE_MESSAGE)
    return api
  }
  const autostart = (): HostAutostartApi => {
    const flag = deps.autostart?.() ?? null
    if (!flag) throw new Error(AUTOSTART_UNAVAILABLE_MESSAGE)
    return flag
  }

  const requireSpace = (spaceId: string): Space => {
    const space = store.getSpace(spaceId)
    if (!space) throw new Error('Ese space no existe.')
    return space
  }

  const addSpacePath = (path: string): Space => {
    const existing = store.getSpaces().find((s) => samePath(s.path, path))
    if (existing) {
      store.setActiveSpace(existing.id)
      return { ...existing }
    }
    const space: Space = { id: randomUUID(), path, name: basename(path) || path, addedAt: new Date().toISOString() }
    store.addSpace(space)
    store.setActiveSpace(space.id)
    return { ...space }
  }

  /** Engancha `path` (ya comprobado como repo) si `scanRepos` no lo encontraría y devuelve su proyecto. */
  const registerProject = async (spaceId: string, path: string): Promise<Project> => {
    const space = requireSpace(spaceId)
    if (!isScanLocation(space.path, path)) store.addExtraProject(space.id, path)
    const project = (await scanRepos(requireSpace(spaceId))).find((p) => samePath(p.path, path))
    if (!project) throw new Error('No se pudo añadir el repositorio al space.')
    return project
  }

  // La ruta solo sale del diálogo nativo del visor; si no es repo, se guarda aquí hasta que el renderer confirme.
  const pendingInit = new PendingInitStore()

  const addProjectPath = async (spaceId: string, path: string): Promise<ProjectAddResult> => {
    const space = requireSpace(spaceId)
    if (dirname(path) === path) throw new Error('No se puede añadir la raíz de una unidad como repositorio.')
    const stat = await fs.stat(path).catch(() => null)
    if (!stat?.isDirectory()) throw new Error('Esa carpeta no existe.')

    if (await isGitRepo(path)) {
      const before = await scanRepos(space).catch(() => [])
      const alreadyAdded = before.some((p) => samePath(p.path, path))
      return { kind: 'added', project: await registerProject(space.id, path), alreadyAdded }
    }
    const token = pendingInit.put({ spaceId: space.id, path })
    return { kind: 'needs-init', token, name: basename(path), path, parentRepo: await findParentRepo(path) }
  }

  /**
   * «Nuevo agente»: el canal `agent:launch` y `agent_new` del MCP de Orquesta (`origin.createdBy`), por el mismo camino:
   * cuenta en cascada, «Nuevos agentes» del repo y sus archivos.
   */
  const launchAgent = async (request: LaunchRequest, origin: LaunchOrigin = {}): Promise<AgentInfo> => {
    const { repo, spaceId } = await requireRepoSpace(store, request.projectPath)
    // Cuenta en cascada (elegida > repo > space > global, solo con sesión). Con `provider`, entre las suyas (una elegida
    // de otro proveedor es un error); sin él (el lanzamiento con un clic), entre todas, y la cuenta decide el
    // proveedor. Un visor solo pide un proveedor que este anfitrión anuncie.
    const { accountId } = await accounts.resolveForLaunch({
      chosen: request.accountId ?? null,
      repo,
      spaceId,
      ...(request.provider ? { provider: request.provider } : {})
    })
    const provider = accounts.providerOf(accountId) ?? agentProvider(request)
    if (request.provider && request.provider !== provider) throw new Error('Esa cuenta es de otro proveedor.')
    const capabilities = PROVIDER_INFO[provider].capabilities
    const cliPath = cliPathOf(await deps.getHostInfo(), provider)
    if (!cliPath) throw new Error(missingCliMessage(provider))
    // Su entorno (`CLAUDE_CONFIG_DIR` o `GROK_HOME`).
    const env = await accounts.envFor(accountId)
    const userConfigDir = accounts.configDirOf(accountId)
    if (userConfigDir === null) throw new Error('Esa cuenta no existe.')
    if (request.worktree && !capabilities.worktree) {
      throw new Error(`${PROVIDER_INFO[provider].name} aún no puede trabajar en un worktree desde Orquesta.`)
    }
    const inspection = await inspectProject(repo, {
      userConfigDir,
      env,
      liveAgents: liveIn(repo).map((r) => ({ worktreeSlug: r.worktree?.slug ?? null }))
    })
    const session = await deps.getSessionHooks()

    if (!capabilities.launchDefaults) {
      // Sin la cascada de Claude: sus propios «Nuevos agentes» (lo de la petición manda; lo que falte, lo resuelto en
      // repo > space > equipo; sin nada, lo de su CLI). Las instrucciones del equipo y del space, las de orquestador y
      // la del resumen van como texto (`--rules` en Grok).
      const chosen = isDefaultsProvider(provider)
        ? await cascade.providerLaunchDefaults(provider, repo, providerDialogLayer(request))
        : { model: request.model ?? null, effort: request.effort ?? null, permissionMode: request.permissionMode ?? null }
      const extra = await cascade.providerInstructions(repo, request.kind, request.orchestrate)
      // Su worktree lo crea su CLI fuera del repo (Grok: `-w` en su `GROK_HOME`); la ruta real se confirma al aparecer.
      let worktree = null
      if (request.worktree) {
        if (!inspection.hasCommits) throw new Error(WORKTREE_NO_COMMITS_MESSAGE)
        const external = (deps.providers ?? defaultProviderRegistry()).get(provider).worktrees
        if (!external) throw new Error(`${PROVIDER_INFO[provider].name} aún no puede trabajar en un worktree desde Orquesta.`)
        const taken = [...inspection.takenWorktreeSlugs, ...(await external.takenSlugs(env, repo))]
        const slug = uniqueSlug(slugify(request.title), taken)
        const path = external.expectedPath(env, repo, slug)
        if (!path) throw new Error('No se sabe dónde guarda los worktrees esa cuenta.')
        worktree = { slug, path, baseRef: inspection.worktreeBase.ref }
      }
      // Agentes que se coordinan: el MCP de Orquesta va en el `config.toml` de la cuenta si algún nivel lo enciende, y
      // este agente lleva token (y `--allow`) solo si su repo lo tiene encendido.
      const mcp = (await cascade.agentDefaults({ kind: 'repo', projectPath: repo })).resolved.linksEnabled
      await accounts.prepareLaunch(accountId, session?.providers?.[provider] ?? null, { mcp: anyLinksEnabled(store) })
      const info = manager.launch({
        cliPath,
        provider,
        env,
        accountId,
        projectPath: repo,
        title: request.title,
        kind: request.kind,
        agentName: null,
        worktree,
        branch: inspection.currentBranch,
        color: request.color ?? null,
        cols: request.cols,
        rows: request.rows,
        model: chosen.model,
        effort: chosen.effort,
        permissionMode: chosen.permissionMode,
        orchestrate: extra.orchestrate,
        instructions: extra.text || null,
        cascade: null,
        session,
        initialPrompt: request.initialPrompt ?? null,
        titleSource: launchTitleSource(request),
        mcp,
        ...(origin.createdBy ? { createdBy: origin.createdBy } : {})
      })
      accounts.emit() // un agente más en esa cuenta
      return info
    }

    // Cascada equipo → space → repo: «Nuevos agentes» resueltos (lo elegido en el diálogo manda y lo que fija un
    // settings no va por flag) y los archivos de este lanzamiento (`--settings`, `--mcp-config`, `--add-dir` y
    // `--append-system-prompt-file`).
    const prep = await cascade.prepareLaunch({
      projectPath: repo,
      kind: request.kind,
      dialog: dialogLayer(request),
      session
    })

    let agentName: string | null = null
    if (request.kind === 'orchestrator') {
      // El `orquestador.md` del repo o, si no tiene, el heredado (va en la carpeta de `--add-dir`).
      agentName = inspection.orchestrator?.agentName ?? prep.orchestratorAgent
      if (agentName === null) throw new Error(NO_ORCHESTRATOR_MESSAGE)
    }

    let worktree = null
    if (request.worktree) {
      if (!inspection.hasCommits) throw new Error(WORKTREE_NO_COMMITS_MESSAGE)
      const slug = uniqueSlug(slugify(request.title), inspection.takenWorktreeSlugs)
      worktree = { slug, path: worktreePath(repo, slug), baseRef: inspection.worktreeBase.ref }
    }

    const info = manager.launch({
      cliPath,
      // Sin `provider` en el registro es Claude (como los anteriores a los proveedores).
      ...(request.provider ? { provider: request.provider } : {}),
      env,
      accountId,
      projectPath: repo,
      title: request.title,
      kind: request.kind,
      agentName,
      worktree,
      branch: inspection.currentBranch,
      color: request.color ?? null,
      cols: request.cols,
      rows: request.rows,
      // `model`, `effort`, `permissionMode`, `orchestrate` y `cascade`, ya resueltos.
      ...prep.plan,
      session,
      initialPrompt: request.initialPrompt ?? null,
      titleSource: launchTitleSource(request),
      ...(origin.createdBy ? { createdBy: origin.createdBy } : {})
    })
    accounts.emit() // un agente más en esa cuenta
    return info
  }

  const invoke: HostInvokeHandlers = {
    [HOST_INVOKE.hostInfo]: () => deps.getHostInfo(),
    [HOST_INVOKE.hostMachineKind]: () => deps.getMachineKind(),

    [HOST_INVOKE.spacesList]: () => store.getSpacesState(),

    [HOST_INVOKE.spacesRemove]: (spaceId) => {
      store.removeSpace(spaceId)
      return store.getSpacesState()
    },

    [HOST_INVOKE.spacesSetActive]: (spaceId) => {
      if (!store.getSpace(spaceId)) throw new Error('Ese space no existe.')
      store.setActiveSpace(spaceId)
      return store.getSpacesState()
    },

    [HOST_INVOKE.spacesScan]: async (spaceId) => {
      const space = store.getSpace(spaceId)
      if (!space) throw new Error('Ese space no existe.')
      return scanRepos(space)
    },

    [HOST_INVOKE.projectInspect]: async (projectPath) => {
      const { repo, spaceId } = await requireRepoSpace(store, projectPath)
      // La rama base del usuario se lee de la cuenta que tocaría ahora (sin esperar a comprobar sesiones).
      const accountId = accounts.peekForRepo(repo, spaceId)
      return inspectProject(repo, {
        userConfigDir: accounts.configDirOf(accountId) ?? accounts.configDirOf(null) ?? '',
        env: await deps.getEnv(),
        liveAgents: liveIn(repo).map((r) => ({ worktreeSlug: r.worktree?.slug ?? null }))
      })
    },

    [HOST_INVOKE.projectCreate]: async (spaceId, name) => {
      const space = requireSpace(spaceId)
      const env = await deps.getEnv()
      const path = await createProjectFolder(space.path, name, (dir) => gitInit(dir, env))
      return registerProject(space.id, path)
    },

    [HOST_INVOKE.projectInitPending]: async (token) => {
      const pending = pendingInit.take(token)
      if (!pending) throw new Error('La petición ha caducado. Vuelve a elegir la carpeta.')
      const stat = await fs.stat(pending.path).catch(() => null)
      if (!stat?.isDirectory()) throw new Error('Esa carpeta ya no existe.')
      if (!(await isGitRepo(pending.path))) await gitInit(pending.path, await deps.getEnv())
      return registerProject(pending.spaceId, pending.path)
    },

    [HOST_INVOKE.projectRemoveExternal]: (spaceId, projectPath) => {
      requireSpace(spaceId)
      if (!store.removeExtraProject(spaceId, projectPath)) {
        throw new Error('Ese repositorio no se añadió desde fuera de este space.')
      }
    },

    // Carpetas elegidas desde otra máquina: handles de `fsBrowse`, nunca rutas (la ruta la pone `resolve`).
    [HOST_INVOKE.fsBrowse]: (handle) => deps.folders.browse(handle),
    [HOST_INVOKE.spacesAddFromHandle]: async (handle) => addSpacePath(await deps.folders.resolve(handle)),
    [HOST_INVOKE.projectAddFromHandle]: async (spaceId, handle) => {
      requireSpace(spaceId)
      return addProjectPath(spaceId, await deps.folders.resolve(handle))
    },

    [HOST_INVOKE.agentsList]: () => manager.list(),

    [HOST_INVOKE.agentLaunch]: (request) => launchAgent(request),

    [HOST_INVOKE.agentClose]: (agentId) => manager.close(agentId),
    [HOST_INVOKE.agentDismiss]: (agentId) => manager.dismiss(agentId),
    [HOST_INVOKE.agentBuffer]: (agentId) => manager.getBuffer(agentId),

    [HOST_INVOKE.hostSettingsGet]: () => store.getHostSettings(),
    [HOST_INVOKE.hostSettingsSet]: (patch) => {
      const settings = store.setHostSettings(patch)
      deps.onHostSettingsChanged?.(patch, settings)
      return settings
    },
    [HOST_INVOKE.rateLimitsGet]: () => deps.getRateLimits(),

    [HOST_INVOKE.claudeRecheck]: () => deps.recheckClaude(),
    [HOST_INVOKE.claudeAuthStatus]: () => deps.claudeAuthStatus(),
    // Compatibilidad: «Iniciar sesión» de la interfaz de una sola cuenta es el de la cuenta global. Las de GitHub
    // calculan su comando y su entorno en `githubService.ts`.
    [HOST_INVOKE.setupRun]: (task, cols, rows) => {
      if (task === 'login') return accounts.login(accounts.globalId(), cols, rows)
      if (isGithubSetupTask(task)) return deps.github.run(task, cols, rows)
      return deps.setup.run(task, cols, rows)
    },

    [HOST_INVOKE.accountsList]: () => accounts.state(),
    [HOST_INVOKE.accountsRefresh]: async () => {
      await accounts.refreshAll()
      return accounts.state()
    },
    [HOST_INVOKE.accountCreate]: (name, cols, rows) => accounts.create(name, cols, rows),
    [HOST_INVOKE.accountRename]: (accountId, name) => accounts.rename(accountId, name),
    [HOST_INVOKE.accountRemove]: (accountId) => accounts.remove(accountId),
    [HOST_INVOKE.accountCreateFor]: (provider, name, cols, rows) => accounts.create(name, cols, rows, provider),
    [HOST_INVOKE.providerModels]: (provider, accountId) => accounts.models(provider, accountId),
    [HOST_INVOKE.accountLogin]: (accountId, cols, rows) => accounts.login(accountId, cols, rows),
    [HOST_INVOKE.accountLogout]: (accountId) => accounts.logout(accountId),
    [HOST_INVOKE.accountSetDefault]: (accountId) => accounts.setDefault(accountId),
    [HOST_INVOKE.accountSetSpace]: (spaceId, accountId) => {
      requireSpace(spaceId)
      return accounts.setSpace(spaceId, accountId)
    },
    [HOST_INVOKE.accountSetRepo]: async (projectPath, accountId) =>
      accounts.setRepo(await requireRepo(store, projectPath), accountId),
    [HOST_INVOKE.agentSubagentPeek]: (agentId, subagentId) => manager.peekSubagent(agentId, subagentId),
    // Foco: concesión por agente (vence sola) y línea de tiempo bajo demanda.
    [HOST_INVOKE.agentTurnWatch]: (agentIds) => manager.watchTurns(agentIds),
    [HOST_INVOKE.agentTurnTimeline]: (agentId, request) => manager.turnTimeline(agentId, request),
    [HOST_INVOKE.agentSetColor]: (agentId, color) => manager.setColor(agentId, color),
    [HOST_INVOKE.agentRename]: (agentId, title) => manager.rename(agentId, title),
    [HOST_INVOKE.agentRespondRequest]: (agentId, requestId, response) =>
      manager.respondRequest(agentId, requestId, response),

    [HOST_INVOKE.agentsHistory]: () => history.listWithExpiry(),
    [HOST_INVOKE.agentResume]: (agentId, cols, rows) => history.resume(agentId, cols, rows),
    [HOST_INVOKE.agentRestart]: (agentId, cols, rows) => history.restart(agentId, cols, rows),
    [HOST_INVOKE.agentArchive]: (agentId) => history.archive(agentId),
    [HOST_INVOKE.agentRestore]: (agentId) => history.restore(agentId),
    [HOST_INVOKE.agentForget]: (agentId) => {
      const list = history.forget(agentId)
      accounts.emit() // un agente menos en su cuenta
      return list
    },
    [HOST_INVOKE.worktreeStatus]: (agentId) => history.worktreeStatus(agentId),
    [HOST_INVOKE.worktreeRemove]: (agentId, force) => history.removeWorktree(agentId, force),

    [HOST_INVOKE.configOverview]: async (projectPath) => config.overview(await requireRepo(store, projectPath)),
    [HOST_INVOKE.configRead]: async (projectPath, ref) => config.read(await requireRepo(store, projectPath), ref),
    [HOST_INVOKE.configPreview]: async (projectPath, edit) => config.preview(await requireRepo(store, projectPath), edit),
    [HOST_INVOKE.configApply]: async (projectPath, edit, baseHashes) =>
      config.apply(await requireRepo(store, projectPath), edit, baseHashes),
    [HOST_INVOKE.configWatch]: async (projectPath) =>
      configWatcher.watch(projectPath === null ? null : await requireRepo(store, projectPath)),

    // Ajustes por nivel y cascada (ámbito `full`). El nivel trae el id del space o la ruta de un repo registrado, nunca
    // otra carpeta: `ConfigLevels` resuelve la raíz (y lanza si el space no existe o la ruta no es un repo suyo).
    [HOST_INVOKE.configLevelOverview]: (level) => configLevels.overview(level),
    [HOST_INVOKE.configLevelRead]: (level, ref) => configLevels.read(level, ref),
    [HOST_INVOKE.configLevelPreview]: (level, edit) => configLevels.preview(level, edit),
    [HOST_INVOKE.configLevelApply]: (level, edit, baseHashes) => configLevels.apply(level, edit, baseHashes),
    [HOST_INVOKE.configLevelWatch]: (level) => configLevels.watch(level),
    [HOST_INVOKE.cascadeView]: (level) => cascade.view(level),
    [HOST_INVOKE.cascadeSetOptOut]: (level, section, name, off) => cascade.setOptOut(level, section, name, off),
    [HOST_INVOKE.cascadeApproveMcp]: (level, name, fingerprint) => cascade.approveMcp(level, name, fingerprint),
    [HOST_INVOKE.agentDefaultsGetLevel]: (level) => cascade.agentDefaults(level),
    [HOST_INVOKE.agentDefaultsSetLevel]: (level, change) => cascade.setAgentDefaults(level, change),
    [HOST_INVOKE.providerDefaultsGetLevel]: (provider, level) => cascade.providerDefaults(provider, level),
    [HOST_INVOKE.providerDefaultsSetLevel]: (provider, level, change) =>
      cascade.setProviderDefaults(provider, level, change),

    [HOST_INVOKE.serversList]: () => servers.list(),
    [HOST_INVOKE.serverSave]: (input) => servers.save(input),
    [HOST_INVOKE.serverDelete]: (serverId) => servers.delete(serverId),
    [HOST_INVOKE.serverDetect]: (projectPath) => servers.detect(projectPath),
    [HOST_INVOKE.serverStart]: (serverId, force, cols, rows) => servers.start(serverId, force, cols, rows),
    [HOST_INVOKE.serverStop]: (serverId) => servers.stop(serverId),
    [HOST_INVOKE.serverRestart]: (serverId, cols, rows) => servers.restart(serverId, cols, rows),
    [HOST_INVOKE.serverOpen]: (serverId) => servers.openTarget(serverId),
    [HOST_INVOKE.procBuffer]: (procId) => procs.getBuffer(procId),

    // Dispositivos emparejados y Tailscale de esta máquina (ámbito `full`).
    [HOST_INVOKE.devicesList]: () => network().listDevices(),
    [HOST_INVOKE.devicesRevoke]: (deviceId) => network().revokeDevice(deviceId),
    [HOST_INVOKE.tailscaleStatus]: () => network().tailscaleStatus(),

    // GitHub de esta máquina (ámbito `full`, como las cuentas: también desde otro equipo).
    [HOST_INVOKE.githubStatus]: (options) => deps.github.status(options),
    [HOST_INVOKE.githubTasks]: () => deps.github.tasks(),

    // Salud de esta máquina (ámbito `full`: también desde otro equipo). Un anfitrión antiguo no los tiene: el visor
    // trata «Canal desconocido» como «sin métricas».
    [HOST_INVOKE.healthGet]: () => deps.health.snapshot(),
    [HOST_INVOKE.healthWatch]: () => deps.health.watch(),
    // Disponibilidad y perfil de energía (ámbito `full`). Aplicar y restaurar llevan el plan que se enseñó.
    [HOST_INVOKE.availabilityGet]: () => deps.availability.get(),
    [HOST_INVOKE.powerApply]: (plan) => deps.availability.applyOffice(plan),
    [HOST_INVOKE.powerRestore]: (plan) => deps.availability.restore(plan),

    // Copia en GitHub (ámbito `full`): solo repos de los spaces; el ref ya viene validado (`BackupRefSchema`).
    [HOST_INVOKE.backupStatus]: async (projectPath) => backup().status(await requireRepo(store, projectPath)),
    [HOST_INVOKE.backupSet]: async (projectPath, patch) => backup().set(await requireRepo(store, projectPath), patch),
    [HOST_INVOKE.backupRunNow]: async (projectPath) => backup().runNow(await requireRepo(store, projectPath)),
    [HOST_INVOKE.backupList]: async (projectPath) => backup().list(await requireRepo(store, projectPath)),
    [HOST_INVOKE.backupRestore]: async (projectPath, ref) => backup().restore(await requireRepo(store, projectPath), ref),
    [HOST_INVOKE.backupDelete]: async (projectPath, scope) =>
      backup().deleteCopies(await requireRepo(store, projectPath), scope),
    [HOST_INVOKE.backupCreateRepo]: async (projectPath) => backup().createRepo(await requireRepo(store, projectPath)),

    // Docs (ámbito `full`): nivel + ruta relativa; la carpeta la resuelve `main/docs/roots.ts`.
    [HOST_INVOKE.docsRoots]: () => docs().roots(),
    [HOST_INVOKE.docsTree]: (level) => docs().service.tree(level),
    [HOST_INVOKE.docsRead]: (level, rel) => docs().service.read(level, rel),
    [HOST_INVOKE.docsWrite]: (level, rel, content, baseHash) => docs().service.write(level, rel, content, baseHash),
    [HOST_INVOKE.docsCreate]: (level, dirRel, name, kind) => docs().service.create(level, dirRel, name, kind),
    [HOST_INVOKE.docsCreateRoot]: (level) => docs().service.createRoot(level),
    [HOST_INVOKE.docsToggleTask]: (level, rel, line, expected) => docs().service.toggleTask(level, rel, line, expected),
    [HOST_INVOKE.docsReadAsset]: (level, rel) => docs().service.readAsset(level, rel),
    [HOST_INVOKE.docsWatch]: (levels) => docs().watch(levels),
    [HOST_INVOKE.docsSetLevel]: (level, patch) => docs().setLevel(level, patch),
    // La carpeta del equipo desde otra máquina: un handle de `fsBrowse`, nunca una ruta.
    [HOST_INVOKE.docsSetMachineDir]: async (handle) => docs().setMachineDir(await deps.folders.resolve(handle)),

    [HOST_INVOKE.assistGet]: () => assist().state(),
    [HOST_INVOKE.assistConfigure]: (patch) => assist().configure(patch),
    [HOST_INVOKE.assistSend]: (text) => assist().send(text),
    [HOST_INVOKE.assistNewConversation]: () => assist().newConversation(),
    [HOST_INVOKE.assistPause]: (paused) => assist().pause(paused),
    [HOST_INVOKE.assistGrantAdd]: (grant) => assist().addGrant(grant),
    [HOST_INVOKE.assistGrantRevoke]: (grantId) => assist().revokeGrant(grantId),
    [HOST_INVOKE.assistRespond]: (proposalId, decision, edit) => assist().respond(proposalId, decision, edit),
    [HOST_INVOKE.assistUndo]: (activityId) => assist().undo(activityId),
    [HOST_INVOKE.agentDeliver]: (agentId, text) => assist().deliver(agentId, text),

    // Ámbito `local`: solo el visor de esta máquina (la carpeta de su diálogo nativo y «Parar este equipo»).
    [HOST_LOCAL_INVOKE.spacesAddPath]: (path) => addSpacePath(requireAbsolute(path)),
    [HOST_LOCAL_INVOKE.projectAddPath]: (spaceId, path) => addProjectPath(spaceId, requireAbsolute(path)),
    [HOST_LOCAL_INVOKE.hostStop]: (options) => {
      const requestStop = deps.requestStop
      if (!requestStop) throw new Error(HOST_STOP_UNAVAILABLE_MESSAGE)
      const stopOptions: HostStopOptions = { forUpdate: options?.forUpdate === true }
      // La respuesta sale antes: `dispatch` y el servidor la escriben en microtareas, que van antes que `setImmediate`.
      setImmediate(() => requestStop(stopOptions))
    },
    [HOST_LOCAL_INVOKE.hostStatus]: () => deps.hostStatus(),
    // Escucha por Tailscale y códigos de emparejamiento: nunca por la red.
    [HOST_LOCAL_INVOKE.listenGet]: () => network().listenInfo(),
    [HOST_LOCAL_INVOKE.listenSet]: (patch) => network().setListen(patch),
    [HOST_LOCAL_INVOKE.pairCreate]: () => network().createPairCode(),
    [HOST_LOCAL_INVOKE.pairCancel]: () => network().cancelPairCode(),
    [HOST_LOCAL_INVOKE.pairActive]: () => network().activePairCode(),
    [HOST_LOCAL_INVOKE.tailscaleLogin]: () => network().tailscaleLogin(),
    // Arranque con el sistema: solo se guarda aquí (la clave Run la pone el visor de esta máquina).
    [HOST_LOCAL_INVOKE.autostartGet]: () => autostart().get(),
    [HOST_LOCAL_INVOKE.autostartSet]: (enabled) => autostart().set(enabled),
    // El nombre de «Este equipo» (las remotas le ponen el suyo en su `machines.json`).
    [HOST_LOCAL_INVOKE.machineRename]: (name) => {
      const renameMachine = deps.renameMachine
      if (!renameMachine) throw new Error(MACHINE_RENAME_UNAVAILABLE_MESSAGE)
      return renameMachine(name)
    },
    // El icono de «Este equipo» (las remotas pueden ponerle uno suyo en su `machines.json`).
    [HOST_LOCAL_INVOKE.machineSetIcon]: (icon) => {
      const setMachineIcon = deps.setMachineIcon
      if (!setMachineIcon) throw new Error(MACHINE_ICON_UNAVAILABLE_MESSAGE)
      return setMachineIcon(icon)
    },
    // Dictado con el micro de esta máquina: nunca desde otra (un visor remoto no puede encenderlo).
    [HOST_LOCAL_INVOKE.dictationStatus]: () => deps.dictation.status(),
    [HOST_LOCAL_INVOKE.dictationPrepare]: () => deps.dictation.prepare(),
    [HOST_LOCAL_INVOKE.dictationTap]: () => deps.dictation.tap(),
    [HOST_LOCAL_INVOKE.dictationCancel]: () => deps.dictation.cancel(),
    [HOST_LOCAL_INVOKE.docsSetMachineDirPath]: (path) => docs().setMachineDir(requireAbsolute(path)),
    [HOST_LOCAL_INVOKE.docsResolvePath]: (level, rel) => docs().service.absolutePath(level, rel)
  }

  const send: HostSendHandlers = {
    [HOST_SEND.agentWrite]: (agentId, data) => manager.write(agentId, data),
    [HOST_SEND.agentResize]: (agentId, cols, rows) => manager.resize(agentId, cols, rows),
    [HOST_SEND.procWrite]: (procId, data) => procs.write(procId, data),
    [HOST_SEND.procResize]: (procId, cols, rows) => procs.resize(procId, cols, rows),
    // Los atiende el main de cada visor (deja de seguir esa terminal): al anfitrión no le llegan.
    [HOST_SEND.agentRelease]: () => undefined,
    [HOST_SEND.procRelease]: () => undefined
  }

  return { invoke, send, launchAgent }
}
