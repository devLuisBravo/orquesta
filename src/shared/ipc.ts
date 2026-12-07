// Contrato IPC. Este archivo no importa nada en tiempo de ejecución salvo sus propias constantes,
// para que el preload (con sandbox) no arrastre dependencias. Los esquemas zod están en schemas.ts.

import type {
  ConfigChangedEvent,
  ConfigEdit,
  ConfigFileRef,
  ConfigFileSnapshot,
  ConfigPreview,
  ProjectConfigOverview
} from './config'
import type {
  AccountCreateResult,
  AccountsState,
  AgentAlert,
  AgentBufferSnapshot,
  AgentDataEvent,
  AgentColor,
  AgentInfo,
  AgentRecord,
  AgentRequestResponse,
  AppInfo,
  AppSettings,
  ClaudeAuthStatus,
  DevServerConfigInput,
  DevServerInfo,
  DevServerStartResult,
  DevServerSuggestion,
  LaunchRequest,
  ProcBufferSnapshot,
  ProcDataEvent,
  Project,
  ProjectAddResult,
  ProjectInspection,
  RateLimits,
  SetupTask,
  SetupTaskInfo,
  Space,
  SpacesState,
  SubagentPeek,
  UpdateCheckResult,
  UpdateOpenKind,
  UpdateProgress,
  WorktreeStatus
} from './types'

/** Canales renderer → main con respuesta (`ipcRenderer.invoke` / `ipcMain.handle`). */
export const INVOKE = {
  appInfo: 'app:info',
  spacesList: 'spaces:list',
  /** Abre `dialog.showOpenDialog` en main. Devuelve null si se cancela. */
  spacesAdd: 'spaces:add',
  /** La confirmación la pide el renderer antes de llamar. */
  spacesRemove: 'spaces:remove',
  spacesSetActive: 'spaces:set-active',
  spacesScan: 'spaces:scan',
  projectInspect: 'project:inspect',
  /** Crea `<carpeta del space>/<nombre>` y hace `git init`. El nombre lo valida main. */
  projectCreate: 'project:create',
  /** Abre el diálogo de carpeta en main. Si no es repo, devuelve un token para `projectInitPending`. */
  projectAddExisting: 'project:add-existing',
  /** `git init` en la carpeta guardada con ese token (un solo uso) y la añade al space. */
  projectInitPending: 'project:init-pending',
  /** Quita del space un proyecto externo (solo de la lista; no toca el disco). */
  projectRemoveExternal: 'project:remove-external',
  agentsList: 'agents:list',
  agentLaunch: 'agent:launch',
  /** Salida limpia con tiempo límite y luego kill. Resuelve cuando el proceso ha terminado. */
  agentClose: 'agent:close',
  /** Quita de la sesión la pestaña de un agente ya cerrado (el registro persistido se conserva). */
  agentDismiss: 'agent:dismiss',
  agentBuffer: 'agent:buffer',
  clipboardRead: 'clipboard:read',
  clipboardWrite: 'clipboard:write',
  /** Solo http y https; main lo valida. */
  openExternal: 'shell:open-external',
  settingsGet: 'settings:get',
  /** Cambio parcial; devuelve los ajustes completos ya guardados. */
  settingsSet: 'settings:set',
  rateLimitsGet: 'rate-limits:get',
  /**
   * Contador de agentes que te necesitan en el icono de la app. `pngDataUrl` es la imagen que dibuja
   * el renderer (Windows la usa como overlay de la barra de tareas); null o count 0 la quita.
   */
  setBadge: 'app:set-badge',
  /** Vuelve a buscar `claude` (también en `~/.local/bin`) sin reiniciar la app. */
  claudeRecheck: 'claude:recheck',
  /** `claude auth status`: solo datos de cuenta. */
  claudeAuthStatus: 'claude:auth-status',
  /** Lanza una tarea de la bienvenida en una terminal visible; el comando lo fija main. */
  setupRun: 'setup:run',
  /** Últimas acciones y último mensaje de un subagente. */
  agentSubagentPeek: 'agent:subagent-peek',
  /** Todos los servidores configurados (de todos los proyectos) con su estado. */
  serversList: 'servers:list',
  /** Alta o edición de un servidor. Si está en marcha, los cambios se aplican al reiniciarlo. */
  serverSave: 'server:save',
  /** Lo para si está en marcha y lo borra de la configuración. */
  serverDelete: 'server:delete',
  /** Propuestas de la autodetección para un proyecto. No ejecuta nada. */
  serverDetect: 'server:detect',
  /** `force` = levantar aunque el puerto configurado esté ocupado. */
  serverStart: 'server:start',
  /** Resuelve cuando el árbol de procesos ha terminado. */
  serverStop: 'server:stop',
  serverRestart: 'server:restart',
  /** Abre `http://localhost:<puerto>`; la URL la construye main. */
  serverOpen: 'server:open',
  /** Buffer de repetición de un proceso auxiliar (servidor o tarea de bienvenida). */
  procBuffer: 'proc:buffer',
  agentSetColor: 'agent:set-color',
  /** Cambia el título en Orquesta (no el `--name` de la sesión de Claude, que se fijó al lanzar). */
  agentRename: 'agent:rename',
  /**
   * Responde a la petición abierta de un agente (permiso, pregunta o plan). Devuelve false si ya no se
   * puede (respondida en la terminal, vencida o de otra petición): el renderer avisa de mirar la terminal.
   */
  agentRespondRequest: 'agent:respond-request',
  /**
   * Fase 5. Registros guardados que no están en esta sesión: dormidos (sin `archivedAt`, se pueden
   * reanudar) y archivados. Los de la sesión actual van por `agentsList`.
   */
  agentsHistory: 'agents:history',
  /** `claude --resume` del último `session_id` del agente, con el mismo id, título y color. */
  agentResume: 'agent:resume',
  /** Cierra el agente y lo reanuda (para que vea la configuración nueva). Conserva la conversación. */
  agentRestart: 'agent:restart',
  /** Lo quita de los dormidos (no puede estar vivo). Devuelve el historial nuevo. */
  agentArchive: 'agent:archive',
  agentRestore: 'agent:restore',
  /** Borra el registro (solo archivados). No toca su worktree ni su conversación. */
  agentForget: 'agent:forget',
  worktreeStatus: 'worktree:status',
  /** `git worktree remove` (con `--force` solo si se pasa force, tras confirmar a propósito). Conserva la rama. */
  worktreeRemove: 'worktree:remove',
  /** Fase 4. Qué archivos de configuración tiene el proyecto, con su resumen. */
  configOverview: 'config:overview',
  configRead: 'config:read',
  /** Aplica el cambio en memoria: texto nuevo, diff y validación. No escribe nada. */
  configPreview: 'config:preview',
  /** Escribe (atómico) si valida y si los archivos no cambiaron desde `baseHashes`. */
  configApply: 'config:apply',
  /** Vigila los archivos de configuración de un proyecto (uno a la vez; null = ninguno). */
  configWatch: 'config:watch',
  /** Comprueba ahora si hay versión nueva (aunque `checkUpdates` esté desactivado). */
  updatesCheck: 'updates:check',
  /** Abre la descarga o la página de la última comprobación; la URL la pone main. */
  updatesOpen: 'updates:open',
  /** Descarga la versión nueva, cierra la app, la descomprime encima y la vuelve a abrir. Solo si `canInstall`. */
  updatesInstall: 'updates:install',
  /** Cuentas de Claude (sin rutas), la global, las fijadas por space y repo, y avisos. */
  accountsList: 'accounts:list',
  /** Vuelve a comprobar la sesión de todas las cuentas (`claude auth status` con la carpeta de cada una). */
  accountsRefresh: 'accounts:refresh',
  /** Crea una cuenta (carpeta propia en userData) y lanza su inicio de sesión en una terminal visible. */
  accountCreate: 'account:create',
  accountRename: 'account:rename',
  /** Cierra su sesión y borra su carpeta. Nunca la cuenta 1, ni una que use algún agente guardado. */
  accountRemove: 'account:remove',
  /** `claude auth login` de esa cuenta en una terminal visible (si ya hay uno en marcha, devuelve ese). */
  accountLogin: 'account:login',
  /** `claude auth logout` de esa cuenta. */
  accountLogout: 'account:logout',
  /** Fija la cuenta global (la última de la cascada). */
  accountSetDefault: 'account:set-default',
  /** Fija (o quita, con null) la cuenta de un space. Solo afecta a los agentes nuevos. */
  accountSetSpace: 'account:set-space',
  /** Fija (o quita, con null) la cuenta de un repo. Solo afecta a los agentes nuevos. */
  accountSetRepo: 'account:set-repo'
} as const

/** Canales renderer → main sin respuesta (`ipcRenderer.send` / `ipcMain.on`). */
export const SEND = {
  agentWrite: 'agent:write',
  agentResize: 'agent:resize',
  procWrite: 'proc:write',
  procResize: 'proc:resize'
} as const

/** Canales main → renderer (`webContents.send` / `ipcRenderer.on`). */
export const EVENT = {
  agentData: 'agent:data',
  /** Cualquier cambio de estado, actividad, pid, rama, tokens, contexto o registro de un agente. */
  agentUpdate: 'agent:update',
  /** Un agente entra en "te necesita", "terminado" o "error": el renderer suena (si está activado). */
  agentAlert: 'agent:alert',
  rateLimits: 'rate-limits',
  /** Se pulsó una notificación del sistema: el renderer activa ese agente. */
  focusAgent: 'agent:focus',
  /** Salida de un proceso auxiliar (servidor o tarea de bienvenida). */
  procData: 'proc:data',
  serverUpdate: 'server:update',
  /** Un servidor se borró de la configuración. */
  serverRemoved: 'server:removed',
  setupUpdate: 'setup:update',
  configChanged: 'config:changed',
  /** Hay una versión nueva (como mucho una vez por versión y por arranque). */
  updateAvailable: 'update:available',
  updateProgress: 'update:progress',
  /** Cambió algo de las cuentas: alta, baja, nombre, sesión, límites, global o fijadas. */
  accountsChanged: 'accounts:changed'
} as const

type Values<T> = T[keyof T]
export type InvokeChannel = Values<typeof INVOKE>
export type SendChannel = Values<typeof SEND>
export type EventChannel = Values<typeof EVENT>

/** Argumentos y resultado de cada canal invoke. */
export interface InvokeContract {
  [INVOKE.appInfo]: { args: []; result: AppInfo }
  [INVOKE.spacesList]: { args: []; result: SpacesState }
  [INVOKE.spacesAdd]: { args: []; result: Space | null }
  [INVOKE.spacesRemove]: { args: [spaceId: string]; result: SpacesState }
  [INVOKE.spacesSetActive]: { args: [spaceId: string]; result: SpacesState }
  [INVOKE.spacesScan]: { args: [spaceId: string]; result: Project[] }
  [INVOKE.projectInspect]: { args: [projectPath: string]; result: ProjectInspection }
  [INVOKE.projectCreate]: { args: [spaceId: string, name: string]; result: Project }
  [INVOKE.projectAddExisting]: { args: [spaceId: string]; result: ProjectAddResult }
  [INVOKE.projectInitPending]: { args: [token: string]; result: Project }
  [INVOKE.projectRemoveExternal]: { args: [spaceId: string, projectPath: string]; result: void }
  [INVOKE.agentsList]: { args: []; result: AgentInfo[] }
  [INVOKE.agentLaunch]: { args: [request: LaunchRequest]; result: AgentInfo }
  [INVOKE.agentClose]: { args: [agentId: string]; result: AgentInfo }
  [INVOKE.agentDismiss]: { args: [agentId: string]; result: void }
  [INVOKE.agentBuffer]: { args: [agentId: string]; result: AgentBufferSnapshot }
  [INVOKE.clipboardRead]: { args: []; result: string }
  [INVOKE.clipboardWrite]: { args: [text: string]; result: void }
  [INVOKE.openExternal]: { args: [url: string]; result: void }
  [INVOKE.settingsGet]: { args: []; result: AppSettings }
  [INVOKE.settingsSet]: { args: [patch: Partial<AppSettings>]; result: AppSettings }
  [INVOKE.rateLimitsGet]: { args: []; result: RateLimits }
  [INVOKE.setBadge]: { args: [count: number, pngDataUrl: string | null]; result: void }
  [INVOKE.claudeRecheck]: { args: []; result: AppInfo }
  [INVOKE.claudeAuthStatus]: { args: []; result: ClaudeAuthStatus }
  [INVOKE.setupRun]: { args: [task: SetupTask, cols: number, rows: number]; result: SetupTaskInfo }
  [INVOKE.agentSubagentPeek]: { args: [agentId: string, subagentId: string]; result: SubagentPeek }
  [INVOKE.serversList]: { args: []; result: DevServerInfo[] }
  [INVOKE.serverSave]: { args: [input: DevServerConfigInput]; result: DevServerInfo }
  [INVOKE.serverDelete]: { args: [serverId: string]; result: void }
  [INVOKE.serverDetect]: { args: [projectPath: string]; result: DevServerSuggestion[] }
  [INVOKE.serverStart]: {
    args: [serverId: string, force: boolean, cols: number, rows: number]
    result: DevServerStartResult
  }
  [INVOKE.serverStop]: { args: [serverId: string]; result: DevServerInfo }
  [INVOKE.serverRestart]: { args: [serverId: string, cols: number, rows: number]; result: DevServerInfo }
  [INVOKE.serverOpen]: { args: [serverId: string]; result: void }
  [INVOKE.procBuffer]: { args: [procId: string]; result: ProcBufferSnapshot }
  [INVOKE.agentSetColor]: { args: [agentId: string, color: AgentColor]; result: AgentInfo }
  [INVOKE.agentRename]: { args: [agentId: string, title: string]; result: AgentInfo }
  [INVOKE.agentRespondRequest]: {
    args: [agentId: string, requestId: string, response: AgentRequestResponse]
    result: boolean
  }
  [INVOKE.agentsHistory]: { args: []; result: AgentRecord[] }
  [INVOKE.agentResume]: { args: [agentId: string, cols: number, rows: number]; result: AgentInfo }
  [INVOKE.agentRestart]: { args: [agentId: string, cols: number, rows: number]; result: AgentInfo }
  [INVOKE.agentArchive]: { args: [agentId: string]; result: AgentRecord[] }
  [INVOKE.agentRestore]: { args: [agentId: string]; result: AgentRecord[] }
  [INVOKE.agentForget]: { args: [agentId: string]; result: AgentRecord[] }
  [INVOKE.worktreeStatus]: { args: [agentId: string]; result: WorktreeStatus }
  [INVOKE.worktreeRemove]: { args: [agentId: string, force: boolean]; result: WorktreeStatus }
  [INVOKE.configOverview]: { args: [projectPath: string]; result: ProjectConfigOverview }
  [INVOKE.configRead]: { args: [projectPath: string, ref: ConfigFileRef]; result: ConfigFileSnapshot }
  [INVOKE.configPreview]: { args: [projectPath: string, edit: ConfigEdit]; result: ConfigPreview }
  [INVOKE.configApply]: {
    args: [projectPath: string, edit: ConfigEdit, baseHashes: Record<string, string | null>]
    result: ProjectConfigOverview
  }
  [INVOKE.configWatch]: { args: [projectPath: string | null]; result: void }
  [INVOKE.updatesCheck]: { args: []; result: UpdateCheckResult }
  [INVOKE.updatesOpen]: { args: [kind: UpdateOpenKind]; result: void }
  [INVOKE.updatesInstall]: { args: []; result: void }
  [INVOKE.accountsList]: { args: []; result: AccountsState }
  [INVOKE.accountsRefresh]: { args: []; result: AccountsState }
  [INVOKE.accountCreate]: { args: [name: string, cols: number, rows: number]; result: AccountCreateResult }
  [INVOKE.accountRename]: { args: [accountId: string, name: string]; result: AccountsState }
  [INVOKE.accountRemove]: { args: [accountId: string]; result: AccountsState }
  [INVOKE.accountLogin]: { args: [accountId: string, cols: number, rows: number]; result: SetupTaskInfo }
  [INVOKE.accountLogout]: { args: [accountId: string]; result: AccountsState }
  [INVOKE.accountSetDefault]: { args: [accountId: string]; result: AccountsState }
  [INVOKE.accountSetSpace]: { args: [spaceId: string, accountId: string | null]; result: AccountsState }
  [INVOKE.accountSetRepo]: { args: [projectPath: string, accountId: string | null]; result: AccountsState }
}

export interface SendContract {
  [SEND.agentWrite]: [agentId: string, data: string]
  [SEND.agentResize]: [agentId: string, cols: number, rows: number]
  [SEND.procWrite]: [procId: string, data: string]
  [SEND.procResize]: [procId: string, cols: number, rows: number]
}

export interface EventContract {
  [EVENT.agentData]: AgentDataEvent
  [EVENT.agentUpdate]: AgentInfo
  [EVENT.agentAlert]: AgentAlert
  [EVENT.rateLimits]: RateLimits
  [EVENT.focusAgent]: string
  [EVENT.procData]: ProcDataEvent
  [EVENT.serverUpdate]: DevServerInfo
  [EVENT.serverRemoved]: string
  [EVENT.setupUpdate]: SetupTaskInfo
  [EVENT.configChanged]: ConfigChangedEvent
  [EVENT.updateAvailable]: UpdateCheckResult
  [EVENT.updateProgress]: UpdateProgress
  [EVENT.accountsChanged]: AccountsState
}

/**
 * Respuesta de todos los handlers invoke en main. El preload la desenvuelve:
 * devuelve `value` o lanza `new Error(error)` con el mensaje en español, sin el prefijo de Electron.
 */
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** Lo que el preload expone en `window.orquesta`. */
export interface OrquestaApi {
  app: {
    info(): Promise<AppInfo>
    setBadge(count: number, pngDataUrl: string | null): Promise<void>
  }
  claude: {
    recheck(): Promise<AppInfo>
    /** Sesión de la cuenta global (compatibilidad: la interfaz de una sola cuenta). */
    authStatus(): Promise<ClaudeAuthStatus>
  }
  /** Cuentas de Claude. Cada una es una carpeta de configuración; las rutas nunca llegan aquí. */
  accounts: {
    list(): Promise<AccountsState>
    refresh(): Promise<AccountsState>
    create(name: string, cols: number, rows: number): Promise<AccountCreateResult>
    rename(accountId: string, name: string): Promise<AccountsState>
    remove(accountId: string): Promise<AccountsState>
    login(accountId: string, cols: number, rows: number): Promise<SetupTaskInfo>
    logout(accountId: string): Promise<AccountsState>
    setDefault(accountId: string): Promise<AccountsState>
    setSpace(spaceId: string, accountId: string | null): Promise<AccountsState>
    setRepo(projectPath: string, accountId: string | null): Promise<AccountsState>
    onChanged(listener: (state: AccountsState) => void): () => void
  }
  setup: {
    run(task: SetupTask, cols: number, rows: number): Promise<SetupTaskInfo>
    onUpdate(listener: (info: SetupTaskInfo) => void): () => void
  }
  settings: {
    get(): Promise<AppSettings>
    set(patch: Partial<AppSettings>): Promise<AppSettings>
  }
  /** Límites de la cuenta global (compatibilidad); los de cada cuenta van en `accounts`. */
  limits: {
    get(): Promise<RateLimits>
    onUpdate(listener: (limits: RateLimits) => void): () => void
  }
  spaces: {
    list(): Promise<SpacesState>
    add(): Promise<Space | null>
    remove(spaceId: string): Promise<SpacesState>
    setActive(spaceId: string): Promise<SpacesState>
    scan(spaceId: string): Promise<Project[]>
  }
  projects: {
    inspect(projectPath: string): Promise<ProjectInspection>
    create(spaceId: string, name: string): Promise<Project>
    addExisting(spaceId: string): Promise<ProjectAddResult>
    initPending(token: string): Promise<Project>
    removeExternal(spaceId: string, projectPath: string): Promise<void>
  }
  agents: {
    list(): Promise<AgentInfo[]>
    launch(request: LaunchRequest): Promise<AgentInfo>
    close(agentId: string): Promise<AgentInfo>
    dismiss(agentId: string): Promise<void>
    getBuffer(agentId: string): Promise<AgentBufferSnapshot>
    write(agentId: string, data: string): void
    resize(agentId: string, cols: number, rows: number): void
    /** Devuelve la función para darse de baja. */
    onData(listener: (event: AgentDataEvent) => void): () => void
    onUpdate(listener: (info: AgentInfo) => void): () => void
    onAlert(listener: (alert: AgentAlert) => void): () => void
    /** Petición de main (clic en una notificación) para activar un agente. */
    onFocusRequest(listener: (agentId: string) => void): () => void
    peekSubagent(agentId: string, subagentId: string): Promise<SubagentPeek>
    setColor(agentId: string, color: AgentColor): Promise<AgentInfo>
    rename(agentId: string, title: string): Promise<AgentInfo>
    /** Responde a `runtime.request`. false = ya no se puede desde aquí (queda la terminal). */
    respondRequest(agentId: string, requestId: string, response: AgentRequestResponse): Promise<boolean>
    /** Fase 5: dormidos y archivados. */
    history(): Promise<AgentRecord[]>
    resume(agentId: string, cols: number, rows: number): Promise<AgentInfo>
    restart(agentId: string, cols: number, rows: number): Promise<AgentInfo>
    archive(agentId: string): Promise<AgentRecord[]>
    restore(agentId: string): Promise<AgentRecord[]>
    forget(agentId: string): Promise<AgentRecord[]>
    worktreeStatus(agentId: string): Promise<WorktreeStatus>
    removeWorktree(agentId: string, force: boolean): Promise<WorktreeStatus>
  }
  /** Fase 4: ajustes del proyecto (archivos reales de Claude Code del repo). */
  config: {
    overview(projectPath: string): Promise<ProjectConfigOverview>
    read(projectPath: string, ref: ConfigFileRef): Promise<ConfigFileSnapshot>
    preview(projectPath: string, edit: ConfigEdit): Promise<ConfigPreview>
    apply(projectPath: string, edit: ConfigEdit, baseHashes: Record<string, string | null>): Promise<ProjectConfigOverview>
    watch(projectPath: string | null): Promise<void>
    onChanged(listener: (event: ConfigChangedEvent) => void): () => void
  }
  servers: {
    list(): Promise<DevServerInfo[]>
    save(input: DevServerConfigInput): Promise<DevServerInfo>
    remove(serverId: string): Promise<void>
    detect(projectPath: string): Promise<DevServerSuggestion[]>
    start(serverId: string, force: boolean, cols: number, rows: number): Promise<DevServerStartResult>
    stop(serverId: string): Promise<DevServerInfo>
    restart(serverId: string, cols: number, rows: number): Promise<DevServerInfo>
    open(serverId: string): Promise<void>
    onUpdate(listener: (info: DevServerInfo) => void): () => void
    onRemoved(listener: (serverId: string) => void): () => void
  }
  /** Terminal de un proceso auxiliar (servidor o tarea de bienvenida). */
  procs: {
    getBuffer(procId: string): Promise<ProcBufferSnapshot>
    write(procId: string, data: string): void
    resize(procId: string, cols: number, rows: number): void
    onData(listener: (event: ProcDataEvent) => void): () => void
  }
  clipboard: {
    readText(): Promise<string>
    writeText(text: string): Promise<void>
  }
  shell: {
    openExternal(url: string): Promise<void>
  }
  /** Aviso de versión nueva vía GitHub Releases. */
  updates: {
    check(): Promise<UpdateCheckResult>
    open(kind: UpdateOpenKind): Promise<void>
    onAvailable(listener: (result: UpdateCheckResult) => void): () => void
    install(): Promise<void>
    onProgress(listener: (progress: UpdateProgress) => void): () => void
  }
}
