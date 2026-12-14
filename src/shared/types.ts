// Tipos del dominio. Sin Node ni DOM: los usan main, preload y renderer.

import type { DocsFont } from './docs'
import { GITHUB_SETUP_TASKS } from './github'
import { PROVIDERS } from './providers'
import type {
  AgentEffort,
  AgentPermissionMode,
  AnnouncedProvider,
  EffortLevel,
  PermissionMode,
  ProviderDeviceLogin,
  ProviderId,
  StoredProviderId
} from './providers'
import type { TurnDigest } from './turn'
import { DEFAULT_LINKS_POLICY, LINKS_POLICY_KEYS } from './agentLinks'
import type { AgentCreatedBy, AgentLinksPolicy } from './agentLinks'

// Catálogos de Claude Code: viven en `./providers` (sin dependencias de vuelta) y se reexportan con sus nombres.
export { EFFORT_LEVELS, MODEL_ALIASES, PERMISSION_MODES } from './providers'
export type { EffortLevel, ModelAlias, PermissionMode } from './providers'
// Los de cualquier proveedor (peticiones, registros y estado de los agentes).
export type { AgentEffort, AgentPermissionMode } from './providers'

/**
 * `assist`: el agente Assist (`@shared/assist`), en la carpeta de Orquesta y no en un repo. Nunca se lanza con
 * `agent:launch`: solo por los canales `assist:*`. El renderer lo aparta de las listas de agentes.
 */
export type AgentKind = 'orchestrator' | 'claude' | 'assist'

/**
 * Color propio de cada agente, para distinguirlos (barra en la tarjeta, cabecera y borde de su terminal).
 * No son los colores de estado: el estado va en un punto redondo. Los tonos los define el renderer.
 */
export const AGENT_COLORS = ['violet', 'teal', 'pink', 'yellow', 'cyan', 'lime', 'coral', 'indigo'] as const
export type AgentColor = (typeof AGENT_COLORS)[number]

/**
 * Estado de proceso de un agente. Fase 1: vivo, cerrando, cerrado y error.
 * Los estados por hooks (trabajando, te necesita, terminado…) llegan en la Fase 2.
 */
export const AGENT_STATUSES = ['running', 'closing', 'closed', 'error'] as const
export type AgentStatus = (typeof AGENT_STATUSES)[number]

/**
 * Qué está haciendo el agente según los hooks (Fase 2). Independiente del estado del proceso:
 * idle = gris (nuevo o tras /clear), working = azul, needs-input = naranja, done = verde, failed = rojo,
 * waiting = azul hueco (terminó su turno pero espera trabajo en segundo plano, tareas programadas o un
 * `/goal`: volverá a trabajar solo). Un proceso `closed`/`error` manda sobre la actividad al pintar.
 */
export const AGENT_ACTIVITIES = ['idle', 'working', 'needs-input', 'done', 'failed', 'waiting'] as const
export type AgentActivity = (typeof AGENT_ACTIVITIES)[number]

/** Tarea en segundo plano sin terminar (`background_tasks` del hook `Stop`). */
export interface AgentBackgroundTask {
  /** `subagent`, `shell`, `monitor`, `workflow`, `teammate`… (tal cual llega). */
  type: string
  /** `description` (o `name`/`command` si no hay), recortada; null si no trae nada. */
  description: string | null
}

/** Por qué un agente está en `waiting`. Solo con esa actividad; si no, null. */
export interface AgentWaiting {
  tasks: AgentBackgroundTask[]
  /** Tareas programadas de la sesión (`session_crons`: `/loop`, `ScheduleWakeup`, CronCreate). */
  crons: number
  /** Hay un `/goal` activo. */
  goal: boolean
}

/** Tokens acumulados del agente (sesión principal + subagentes), deduplicados por `message.id`. */
export interface TokenUsage {
  input: number
  output: number
  /** `cache_creation_input_tokens` */
  cacheCreation: number
  /** `cache_read_input_tokens` */
  cacheRead: number
}

export interface RateLimitWindow {
  /** 0–100 */
  usedPercentage: number
  /** Epoch en segundos. */
  resetsAt: number
}

/** Límites de la cuenta (status line). Solo llegan en Pro, Max y Ultra y tras la primera respuesta. */
export interface RateLimits {
  fiveHour: RateLimitWindow | null
  sevenDay: RateLimitWindow | null
  /** ISO de la última actualización; null si nunca llegaron. */
  updatedAt: string | null
}

/** attention = te necesita (naranja), done = terminado (verde), error = rojo. */
export const AGENT_ALERT_KINDS = ['attention', 'done', 'error'] as const
export type AgentAlertKind = (typeof AGENT_ALERT_KINDS)[number]

/** Lo decide main al entrar en un estado; el renderer solo suena. Nunca se repite al recargar. */
export interface AgentAlert {
  agentId: string
  kind: AgentAlertKind
}

/** `dim` = intermedio: ni claro ni oscuro (gris pizarra). */
export const APP_THEMES = ['dark', 'dim', 'light', 'system'] as const
export type AppTheme = (typeof APP_THEMES)[number]

/** Aislar los agentes nuevos en worktree: `auto` = solo si ya hay otro vivo en el repo. */
export const ISOLATION_MODES = ['auto', 'always', 'never'] as const
export type IsolationMode = (typeof ISOLATION_MODES)[number]

/**
 * Instrucciones de orquestador por defecto (se añaden con `--append-system-prompt-file`). Cortas a propósito: el límite
 * de subagentes ya va en el entorno (`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`) y el cierre, en `SUMMARY_INSTRUCTION`.
 */
export const DEFAULT_ORCHESTRATOR_INSTRUCTIONS = `Eres el orquestador: repartes el trabajo grande entre subagentes (herramienta Agent) y haces tú lo trivial. Si la tarea es grande o ambigua, propón antes un plan corto. Da a cada subagente un encargo completo (objetivo, archivos, qué no tocar, cómo verificar), sin solapes, y elige su modelo según la dificultad: Opus para lo difícil, Sonnet para lo mecánico. Comprueba lo que entregan.`

/**
 * Cómo nacen los agentes que se lanzan desde Orquesta (Ajustes de la app → Nuevos agentes). Vale para cualquier
 * proyecto y space. Nunca se escribe en los repos ni en `~/.claude`: se pasa al lanzar.
 */
/** Con los 7 campos de «Agentes que se coordinan» (`AgentLinksPolicy`), que valen para todos los proveedores. */
export interface AgentDefaults extends AgentLinksPolicy {
  /** Modelo del agente (`--model`); null = el de Claude Code. */
  model: string | null
  /** `--effort`; null = el de Claude Code. */
  effort: EffortLevel | null
  /** `--permission-mode`; null = el de Claude Code. */
  permissionMode: PermissionMode | null
  isolation: IsolationMode
  /**
   * Modo orquestador: añade `instructions` con `--append-system-prompt`, salvo si el agente se lanza
   * con el `orquestador.md` del repo (`--agent`), que manda.
   */
  orchestrate: boolean
  instructions: string
  /** `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` en el entorno del agente; null = sin fijar. Un `env` del repo manda. */
  maxConcurrentSubagents: number | null
  /** `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`; null = sin fijar (Claude: 3). */
  maxSpawnDepth: number | null
  /** `CLAUDE_CODE_SUBAGENT_MODEL`; null = heredan el modelo del agente. */
  subagentModel: string | null
  /**
   * Pedir al agente que acabe sus respuestas con una línea «Resumen: …» (`SUMMARY_INSTRUCTION`), que
   * Orquesta enseña en su tarjeta al terminar. Se añade aunque el modo orquestador esté apagado.
   */
  summary: boolean
}

/** Los campos de `AgentDefaults`, en el orden del formulario (lo comprueba `cascade.test.ts`). */
export const AGENT_DEFAULTS_KEYS = [
  'model',
  'effort',
  'permissionMode',
  'isolation',
  'orchestrate',
  'instructions',
  'maxConcurrentSubagents',
  'maxSpawnDepth',
  'subagentModel',
  'summary',
  ...LINKS_POLICY_KEYS
] as const satisfies readonly (keyof AgentDefaults)[]
export type AgentDefaultsKey = (typeof AGENT_DEFAULTS_KEYS)[number]

/**
 * «Nuevos agentes» de un space o un repo: solo los campos que ese nivel cambia (el resto se hereda). Los guarda
 * `orquesta.json` por nivel; la fusión, en `resolveAgentDefaults` (`@shared/cascade`). `null` es un valor (= el de
 * Claude Code), no «heredar»: para volver a heredar, el campo se quita.
 */
export type AgentDefaultsPatch = Partial<AgentDefaults>

/**
 * Lo que se añade al prompt de sistema para tener el resumen al terminar. La tarjeta lee la línea «Resumen:»
 * (`extractSummary` en `hooks/payload.ts`): el marcador no puede cambiar.
 */
export const SUMMARY_INSTRUCTION = `Acaba siempre tu mensaje final con una línea aparte que empiece por «Resumen:»: 2 o 3 frases cortas sobre qué hiciste, el resultado y qué necesitas del usuario (o que no necesitas nada).`

/**
 * Los de una instalación nueva. Modelo y esfuerzo sin fijar: decide la CLI o la cuenta. Las instalaciones anteriores a
 * 1.4.3 conservan lo que tenían (`opus` y `high`): lo migra `store/legacyDefaults.ts` al cargar.
 */
export const DEFAULT_AGENT_DEFAULTS: AgentDefaults = {
  model: null,
  effort: null,
  permissionMode: null,
  isolation: 'auto',
  orchestrate: true,
  instructions: DEFAULT_ORCHESTRATOR_INSTRUCTIONS,
  maxConcurrentSubagents: 3,
  maxSpawnDepth: null,
  subagentModel: null,
  summary: true,
  ...DEFAULT_LINKS_POLICY
}

/**
 * Preferencias del visor (la ventana de esta instalación): valen igual para todas las máquinas que vea.
 * Hoy se guardan en `orquesta.json` junto a los ajustes del anfitrión; pasarán a `client.json`.
 */
export interface ClientPrefs {
  soundEnabled: boolean
  /** 0–1 */
  volume: number
  /** Interfaz y terminales. `system` sigue al tema del sistema operativo. */
  theme: AppTheme
  /** Buscar versiones nuevas en GitHub Releases al arrancar y cada 6 h. */
  checkUpdates: boolean
  /** Tipo de letra de la vista Docs (leer, editar y PDF). Opcional: los `client.json` antiguos no lo tienen. */
  docsFont?: DocsFont
  /**
   * Máquinas que Assist puede usar a través de esta ventana (relé, `client/mcpRelay.ts`). Sin marcar, ninguna. Opcional:
   * los `client.json` antiguos no lo tienen.
   */
  assistMachines?: string[]
}

/** Ajustes del anfitrión (cada máquina los suyos): cómo nacen sus agentes. */
export interface HostSettings {
  /** Cómo nacen los agentes nuevos (orquestador global). */
  agentDefaults: AgentDefaults
  /**
   * Idioma del dictado por voz de los agentes de Orquesta (ajuste `language` de Claude Code, que también
   * es el idioma en que responde). null = no se fija y manda el de Claude Code (por defecto, inglés).
   */
  voiceLanguage: string | null
}

export const DEFAULT_CLIENT_PREFS: ClientPrefs = {
  soundEnabled: true,
  volume: 0.6,
  theme: 'dark',
  checkUpdates: true
}

/** Largo máximo del alias del perfil. */
export const PROFILE_ALIAS_MAX = 40

/**
 * Perfil de quien usa el visor, en su `client.json`. Sin cuenta de Orquesta ni servidor. Ya no se muestra en la
 * interfaz (Ajustes no tiene «Perfil»), pero se conserva para no romper `client.json`.
 */
export interface ClientProfile {
  /** Cómo quiere que se le llame (recortado, hasta `PROFILE_ALIAS_MAX` caracteres); null = sin alias. */
  alias: string | null
}

export const DEFAULT_CLIENT_PROFILE: ClientProfile = { alias: null }

export const DEFAULT_HOST_SETTINGS: HostSettings = {
  agentDefaults: DEFAULT_AGENT_DEFAULTS,
  voiceLanguage: 'spanish'
}

/** Una versión publicada más nueva que la instalada. Las URLs son siempre de `https://github.com/`. */
export interface UpdateInfo {
  /** Sin la `v` del tag, p. ej. "1.2.3". */
  version: string
  /** Página de la versión en GitHub. */
  pageUrl: string
  /** ZIP (o paquete) de esta plataforma; null si la versión no lo trae. */
  downloadUrl: string | null
  /** Notas de la versión, recortadas. */
  notes: string
  publishedAt: string | null
}

export interface UpdateCheckResult {
  /** Versión instalada. */
  current: string
  /** `owner/nombre` del repo de versiones; null si esta copia no lo tiene configurado. */
  source: string | null
  /** null si no hay una versión más nueva (o si hubo error). */
  update: UpdateInfo | null
  /** Mensaje en español si la comprobación falló. */
  error: string | null
  /** ISO 8601. */
  checkedAt: string
  /** Se puede actualizar sola (app empaquetada en Windows y versión con ZIP para descargar). */
  canInstall: boolean
}

/** Progreso de «Actualizar ahora». Tras `restarting`, la app se cierra y vuelve a abrirse sola. */
export interface UpdateProgress {
  phase: 'downloading' | 'installing' | 'restarting' | 'error'
  /** 0–100 mientras descarga; null si no se sabe. */
  percent: number | null
  /** En español; solo con `error`. */
  message: string | null
}

export const UPDATE_OPEN_KINDS = ['download', 'page'] as const
export type UpdateOpenKind = (typeof UPDATE_OPEN_KINDS)[number]

/** Sesión de Claude según `claude auth status` (solo datos de cuenta, nunca credenciales). */
export interface ClaudeAuthStatus {
  /** null si no se pudo comprobar (sin `claude`, tiempo agotado o salida no reconocida). */
  loggedIn: boolean | null
  /** `authMethod`: `claude.ai`, `api_key`, `oauth_token`… */
  method: string | null
  email: string | null
  /** `subscriptionType`: `pro`, `max`, `team`… */
  plan: string | null
  orgName: string | null
}

/**
 * Tareas de la bienvenida que se ejecutan en una terminal visible. El comando lo fija main. Las de GitHub
 * (`install-gh`, `gh-login`) están en `./github` (`GITHUB_SETUP_TASKS`). `install-grok` solo se le pide a un anfitrión
 * que anuncie `CAP_INSTALL_GROK` (uno anterior la rechaza).
 */
export const SETUP_TASKS = ['install-claude', 'login', ...GITHUB_SETUP_TASKS, 'install-grok'] as const
export type SetupTask = (typeof SETUP_TASKS)[number]

/** La tarea que instala la CLI de cada proveedor con su instalador oficial. */
export const PROVIDER_INSTALL_TASKS: Readonly<Record<ProviderId, SetupTask>> = {
  claude: 'install-claude',
  grok: 'install-grok'
}

/** ¿Es una tarea de instalar la CLI de un proveedor? (al terminar, se vuelve a buscar). */
export function isProviderInstallTask(task: SetupTask): boolean {
  return (Object.values(PROVIDER_INSTALL_TASKS) as SetupTask[]).includes(task)
}

export interface SetupTaskInfo {
  /** UUID del proceso: sirve para su terminal (`procs`). */
  id: string
  task: SetupTask
  status: 'running' | 'exited'
  exitCode: number | null
  /** Solo en los inicios de sesión: la cuenta (cada cuenta tiene su propia tarea). */
  accountId?: string
}

// ── Cuentas ─────────────────────────────────────────────────────────────────────────────────────

/** Proveedores de cuentas: los de `PROVIDERS` (`./providers`). */
export const ACCOUNT_PROVIDERS = PROVIDERS
export type AccountProvider = ProviderId

/** Nombre por defecto de la cuenta 1 (la del entorno heredado). Se puede renombrar. */
export const PRIMARY_ACCOUNT_NAME = 'Principal'
export const ACCOUNT_NAME_MAX = 40

/**
 * Cuenta guardada en `orquesta.json`. Cada cuenta es una carpeta de configuración de Claude Code
 * (`CLAUDE_CONFIG_DIR`). Solo la usa main: `configDir` nunca viaja al renderer (ver `AccountInfo`).
 */
export interface AccountRecord {
  id: string
  name: string
  provider: AccountProvider
  /**
   * null = la cuenta 1: el entorno heredado tal cual (`CLAUDE_CONFIG_DIR` de la shell o `~/.claude`),
   * que nunca se mueve ni se borra. Las demás: `<userData>/accounts/<id>`.
   */
  configDir: string | null
  createdAt: string
}

/** Una cuenta tal como la ve el renderer: sin rutas. */
export interface AccountInfo {
  id: string
  name: string
  provider: AccountProvider
  /** La cuenta 1 (entorno heredado): no se puede quitar. */
  primary: boolean
  /** Sesión según `claude auth status` con la carpeta de la cuenta; null = aún no se ha comprobado. */
  auth: ClaudeAuthStatus | null
  /** Últimos límites de 5 h y 7 d de esta cuenta (sin las ventanas vencidas); null si nunca llegaron. */
  limits: RateLimits | null
  /** Agentes guardados (vivos, dormidos o archivados) que usan esta cuenta. */
  agents: number
  /** Inicio de sesión de esta cuenta (terminal visible); null si no se ha lanzado en esta ejecución. */
  login: SetupTaskInfo | null
  /**
   * Código y página del inicio de sesión en marcha, en los proveedores con `login: 'device-code'` (Grok); falta o null
   * si no hay o aún no han salido. Lo mismo llega al momento por `account:device`.
   */
  device?: ProviderDeviceLogin | null
}

/** Variables de la shell que ganan a cualquier inicio de sesión (Orquesta no las toca). */
export const AUTH_OVERRIDE_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'] as const
export type AuthOverrideVar = (typeof AUTH_OVERRIDE_VARS)[number]

export interface AccountsState {
  /** La cuenta 1 primero; luego, por fecha de alta. */
  accounts: AccountInfo[]
  /** Cuenta global (la última de la cascada). */
  defaultAccountId: string
  /** Cuenta fijada para un space: id del space → id de la cuenta. */
  spaceAccounts: Record<string, string>
  /** Cuenta fijada para un repo: ruta del repo (la de `Project.path`) → id de la cuenta. */
  repoAccounts: Record<string, string>
  /** Variables de la shell exportadas que mandan sobre cualquier sesión (solo los nombres, nunca el valor). */
  authOverrides: AuthOverrideVar[]
  /** Aviso en español si esta versión de Claude Code no permite varias cuentas aquí (macOS < 2.1.326). */
  versionWarning: string | null
}

/** De dónde sale la cuenta de un agente nuevo (ver `resolveAccount` en `@shared/accounts`). */
export const ACCOUNT_SOURCES = ['chosen', 'repo', 'space', 'global', 'fallback'] as const
export type AccountSource = (typeof ACCOUNT_SOURCES)[number]

export interface AccountChoice {
  accountId: string
  source: AccountSource
  /**
   * La primera de la cascada que se quería pero no tiene sesión (para avisar: «la del repo no tiene
   * sesión; se usa…»). Ausente si se usó la primera de la cadena.
   */
  wanted?: { accountId: string; source: Exclude<AccountSource, 'fallback'> }
  /** Ninguna cuenta tiene sesión confirmada y se usa una cuya sesión no se pudo comprobar. */
  unverified?: boolean
}

export interface AccountCreateResult {
  account: AccountInfo
  /** El inicio de sesión que se lanza al crearla (terminal visible). */
  login: SetupTaskInfo
}

export const WORKTREE_NO_COMMITS_MESSAGE =
  'Este repo aún no tiene commits; Claude Code no puede crear un worktree. Haz un primer commit.'

export type Platform = 'win32' | 'darwin' | 'linux' | 'other'

/** Lo que el visor sabe de su propia instalación (canal del visor `appInfo`). */
export interface ClientInfo {
  /** Sistema del visor (atajos de teclado). */
  platform: Platform
  /** Versión de esta instalación de Orquesta. */
  appVersion: string
}

/** Lo que el anfitrión cuenta de su máquina (canal del anfitrión `hostInfo`). */
export interface HostInfo {
  /** Sistema del anfitrión: decide cómo se comparan sus rutas. */
  platform: Platform
  /** Versión de Orquesta del anfitrión. */
  appVersion: string
  /** Ruta resuelta de `claude` (.exe/.cmd en Windows) o null si no se encontró. */
  claudePath: string | null
  /** Salida de `claude --version`, p. ej. "2.1.335 (Claude Code)". */
  claudeVersion: string | null
  /**
   * Cada proveedor que conoce este anfitrión, con su CLI encontrada (o null). Aditivo: un anfitrión anterior a los
   * proveedores no lo manda; `claudePath` y `claudeVersion` se conservan para él.
   */
  providers?: HostProvider[]
}

/** CLI de un proveedor en el anfitrión. */
export interface HostProvider extends AnnouncedProvider {
  /** Ruta resuelta de su CLI o null si no se encontró. */
  path: string | null
}

/** Opciones de «Parar este equipo» (canal de ámbito `local` `host:stop`). */
export interface HostStopOptions {
  /**
   * Se para para actualizar: los agentes vivos en ese momento se guardan (`resumeOnStart` en `orquesta.json`) y
   * el siguiente anfitrión los reanuda solos con `--resume`. Sin esto, quedan «de la última vez».
   */
  forUpdate?: boolean
}

/** Agentes y servidores de desarrollo en marcha en el anfitrión. */
export interface HostLiveWork {
  agents: number
  servers: number
}

/** Estado del proceso del anfitrión (canal de ámbito `local` `host:status`). */
export interface HostStatus {
  pid: number
  /** Versión de Orquesta del anfitrión. */
  version: string
  /** Compilación del anfitrión: distingue dos builds con la misma versión (en desarrollo, siempre la misma). */
  buildId: string
  /** ISO: cuándo arrancó el proceso. */
  startedAt: string
  /** Visores conectados con el saludo aceptado (también el que pregunta). */
  viewers: number
  liveWork: HostLiveWork
}

/** Conexión del visor con el anfitrión de su máquina (evento del visor `machineStatus`). */
export interface MachineStatusEvent {
  /** false: sin conexión; el visor reintenta (y relanza el anfitrión si hace falta). */
  online: boolean
}

// ── Máquinas en el visor ─────────────────────────────────────────────────────────────────────────────

/** Tipo de máquina: portátil, sobremesa o servidor (sin pantalla). */
export type MachineKind = 'laptop' | 'desktop' | 'server'

/**
 * Iconos que se pueden elegir para una máquina (`@shared/machineIcons`). Ids estables: se guardan en `host.json` y en
 * `machines.json` y viajan en el protocolo, así que no se renombran (se pueden añadir; los que no conoce una versión
 * anterior se ignoran y queda el de por defecto).
 */
export const MACHINE_ICONS = [
  'laptop',
  'desktop',
  'tower',
  'mini-pc',
  'all-in-one',
  'server',
  'nas',
  'cloud',
  'phone',
  'tablet',
  'board',
  'terminal',
  'windows',
  'macos',
  'linux'
] as const
export type MachineIconId = (typeof MACHINE_ICONS)[number]

/** Icono elegido para una máquina en ella misma (`icon` de `host.json`): `machine:set-icon` y `machine:icon-changed`. */
export interface MachineIconChoice {
  machineId: string
  /** null: ninguno elegido (va el de su tipo). */
  icon: MachineIconId | null
}

/**
 * Conexión del visor con una máquina: `connecting` (primera vez o reintentando), `online`, `offline` (se cayó; se
 * reintenta), `auth-failed` (token no válido), `incompatible` (otra versión del protocolo), `mismatch` (en esa
 * dirección responde otra máquina) o `disconnected` (la desconectó el usuario o el visor se está cerrando).
 */
export type MachineLinkStatus =
  | 'connecting'
  | 'online'
  | 'offline'
  | 'auth-failed'
  | 'incompatible'
  | 'mismatch'
  | 'disconnected'

/** Identidad de una máquina (`host.json`): su id y su nombre visible. */
export interface MachineIdentity {
  machineId: string
  name: string
}

/** Tope del nombre de una máquina (`host.json` y `machines.json`). */
export const MACHINE_NAME_MAX = 200

/** Una máquina tal como la ve la interfaz (canal del visor `machinesList` y evento `machinesChanged`). */
export interface MachineInfo {
  /** El `machineId` de su anfitrión (`host.json`). */
  machineId: string
  /** Nombre visible (el de su `host.json` o el que le dio el usuario). */
  name: string
  /** null mientras no se sepa (antes de hablar con su anfitrión). */
  kind: MachineKind | null
  /**
   * Icono que se enseña (`resolveMachineIcon`): el que le puso este visor (solo remotas, `remote.icon`); si no, el que
   * eligió su dueño (`hostIcon`); si no, el de su tipo.
   */
  icon: MachineIconId
  /**
   * Icono que eligió su dueño en esa máquina (`icon` de su `host.json`), según su último `welcome` o
   * `machine:icon-changed` (de una remota que aún no ha conectado, el último que se guardó). null si no eligió ninguno
   * (va el de su tipo) o no se sabe.
   */
  hostIcon: MachineIconId | null
  /** Sistema de su anfitrión: decide cómo se comparan sus rutas. null mientras no se sepa. */
  platform: Platform | null
  /** La máquina de esta ventana («Este equipo»). */
  isLocal: boolean
  status: MachineLinkStatus
  /** Epoch ms de la última vez que estuvo conectada (ahora, si lo está); null si nunca. */
  lastSeenAt: number | null
  /** Versiones de Orquesta y de `claude` en esa máquina (de su último `welcome`); null mientras no se sepan. */
  hostVersion: string | null
  claudeVersion: string | null
  /**
   * Capacidades opcionales de su anfitrión (`caps` de su último `welcome`, p. ej. `CAP_CONFIG_LEVELS`). Sin el campo,
   * ninguna (o no se sabe todavía): la interfaz ofrece solo lo de siempre.
   */
  hostCaps?: string[]
  /** Plegada en la columna izquierda (`machines.json` del visor). */
  collapsed: boolean
  /** Lo guardado de una remota (`machines.json`, sin nada del token); null en la de esta ventana. */
  remote: RemoteMachineInfo | null
}

/** Lo que el visor guarda de otra máquina y puede ver la interfaz. */
export interface RemoteMachineInfo {
  /** Para mostrar: nombre de Tailscale o IP, con el puerto si no es el de siempre. */
  address: string
  /** Con qué dispositivo se emparejó este visor (para marcarlo como «este equipo» en sus dispositivos). */
  deviceId: string
  /** Spaces de esa máquina que no se enseñan aquí (ids). */
  hiddenSpaces: string[]
  /** Icono que le puso el usuario en este visor (`machines.json`); null = el de esa máquina. */
  icon: MachineIconId | null
  /** La desconectó el usuario (epoch ms); null si no. */
  disconnectedAt: number | null
  /**
   * Qué hacer cuando no se conecta sola (`auth-failed`, `incompatible`, `mismatch`, u `offline` porque este equipo
   * bloquea la conexión: VPN como Cloudflare WARP); null si nada.
   */
  message: string | null
}

/** Un equipo de la red de Tailscale de este equipo, para «Conectar una máquina» (canal `machines:peers`). */
export interface MachinePeer {
  id: string
  hostName: string
  /** MagicDNS sin el punto final ('' si no tiene). */
  dnsName: string
  /** IPv4 de Tailscale (o la primera que tenga); null si ninguna. */
  ip: string | null
  os: string
  /** Lo que se escribe en «Dirección» al elegirlo. */
  address: string
  /** Nombre con el que ya está en la lista de máquinas; null si no está. */
  connectedAs: string | null
}

/** Un agente de una máquina (clic en una notificación del sistema). */
export interface AgentRef {
  machineId: string
  agentId: string
}

/**
 * Lo que guarda la interfaz mientras haya una sola máquina: el `HostInfo` de su anfitrión con la versión de
 * Orquesta del visor. Con varias máquinas, cada una traerá el suyo.
 */
export type AppInfo = HostInfo

// ── Máquinas: escucha por Tailscale, emparejamiento y dispositivos (lado del anfitrión) ──────────────────

/** Puerto por defecto de la escucha por Tailscale (`listen.port` de `host.json`). */
export const DEFAULT_LISTEN_PORT = 47100

/** `listen` de `host.json`: si este equipo acepta conexiones de otros por Tailscale y en qué puerto. */
export interface ListenConfig {
  enabled: boolean
  /** 0 = un puerto libre cualquiera (pruebas). */
  port: number
}

/** Cambio parcial de la escucha (canal de ámbito `local` `listen:set`). */
export type ListenPatch = Partial<ListenConfig>

/**
 * Estado de la escucha por Tailscale. Mientras está activada se mira Tailscale cada 30 s: si cambian sus IPs se
 * vuelve a escuchar en las nuevas, y si se para (o no se puede) se deja de escuchar hasta que vuelva.
 * - `off`: apagada en `host.json`.
 * - `no-tailscale`: Tailscale no está instalado.
 * - `needs-login`: sin sesión (`login`), pendiente de aprobar este equipo (`machine-auth`) o parado (`stopped`).
 * - `listening`: escuchando en esas IPs de Tailscale de este equipo y en ese puerto.
 * - `error`: no se pudo (Tailscale no responde, sin IP, puerto ocupado…), con el motivo en español.
 */
export type ListenState =
  | { kind: 'off' }
  | { kind: 'no-tailscale' }
  | { kind: 'needs-login'; reason: 'login' | 'machine-auth' | 'stopped' }
  | { kind: 'listening'; addresses: string[]; port: number }
  | { kind: 'error'; message: string }

/** Canales `listen:get`/`listen:set` y evento `listen:changed`. */
export interface ListenInfo {
  config: ListenConfig
  state: ListenState
}

/** Código de emparejamiento activo. Solo por canales de ámbito `local`: nunca va en un evento ni en un log. */
export interface PairCodeInfo {
  /** Para mostrarlo: `7KD-9QX`. */
  display: string
  /** ms desde 1970 (reloj del anfitrión). */
  expiresAt: number
}

/** Por qué cambió el código activo: creado, usado o anulado (por el usuario, por otro nuevo, por fallos o caducado). */
export type PairCodeChangeReason = 'created' | 'used' | 'user' | 'replaced' | 'exhausted' | 'expired'

/** Evento `pair:changed`: cambió el código activo (sin el código). */
export interface PairChangedEvent {
  active: boolean
  expiresAt: number | null
  reason: PairCodeChangeReason
}

/** Ámbitos que puede tener un dispositivo emparejado (nunca `local`). Escritorio = `full`. */
export const REMOTE_SCOPES = ['full', 'respond', 'view'] as const
export type RemoteScope = (typeof REMOTE_SCOPES)[number]

/** Nodo y usuario de Tailscale de un dispositivo (de `tailscale whois <ip>` al emparejar). */
export interface TailscaleIdentity {
  node: string
  login: string
}

/** Un dispositivo emparejado con este anfitrión (`devices:list`), sin nada de su token. */
export interface PairedDevice {
  id: string
  name: string
  kind: 'desktop' | 'web'
  scope: RemoteScope
  /** ISO: cuándo se emitió su token vigente. */
  createdAt: string
  /** ISO: última conexión aceptada (al emparejar, la misma que `createdAt`). */
  lastSeenAt: string
  tailscale: TailscaleIdentity | null
}

/** Un nodo de la tailnet en `tailscale status --json`. */
export interface TailscaleNode {
  hostName: string
  /** Sin el punto final. */
  dnsName: string
  tailscaleIPs: string[]
  os: string
  online: boolean
}

export interface TailscalePeer extends TailscaleNode {
  id: string
  userLogin: string
}

export type TailscaleBackendState =
  | 'Running'
  | 'NeedsLogin'
  | 'NeedsMachineAuth'
  | 'Stopped'
  | 'Starting'
  | 'NoState'
  | (string & {})

export interface TailscaleStatus {
  backendState: TailscaleBackendState
  self: TailscaleNode | null
  peers: TailscalePeer[]
  magicDnsSuffix: string
  tailnetName: string
}

/**
 * Tailscale de una máquina, listo para la interfaz (canal `tailscale:status`). `version`: la de Tailscale (`1.80.2`),
 * si respondió y se pudo leer.
 */
export type TailscaleResult =
  | { kind: 'not-installed' }
  | { kind: 'error'; message: string; version?: string }
  | { kind: 'needs-login'; machineAuth: boolean; version?: string }
  | { kind: 'stopped'; version?: string }
  | { kind: 'running'; status: TailscaleStatus; version?: string }

/**
 * «Iniciar sesión» en Tailscale (`tailscale up` en el anfitrión, canal de ámbito `local` `tailscale:login`):
 * - `url`: hay que abrir esa página (iniciar sesión o aprobar este equipo); `tailscale up` sigue esperando.
 * - `started`: estaba parado y ya está en marcha.
 * - `waiting`: `tailscale up` sigue en marcha sin dar ninguna página (se vuelve a mirar el estado).
 */
export type TailscaleLoginResult =
  | { kind: 'url'; url: string }
  | { kind: 'started' }
  | { kind: 'waiting' }
  | { kind: 'not-installed' }
  | { kind: 'error'; message: string }

// ── Este equipo: arranque con el sistema ────────────────────────────────────────────────────────────────

/**
 * `autostart` de `host.json` (canales de ámbito `local` `autostart:get`/`autostart:set`): si el anfitrión arranca
 * con el sistema. Mientras esté activado, no se apaga solo por quedarse sin visores. null = aún no se ha decidido
 * (el visor aplica el valor por defecto la primera vez).
 */
export interface HostAutostart {
  enabled: boolean | null
}

/** «Arrancar con el sistema» para la interfaz (canal del visor `this-machine:autostart-get`). */
export interface AutostartInfo {
  /** Se puede registrar aquí: Windows, la app empaquetada y su carpeta de datos de siempre. */
  supported: boolean
  /** Si no se puede, por qué (en español). */
  unsupportedReason: string | null
  /** Activado (lo guardado en `host.json`; sin decidir cuenta como desactivado). */
  enabled: boolean
  /** Ofrecerlo con un aviso: quien actualiza desde una versión anterior y aún no ha contestado. */
  offer: boolean
  /** Está registrado, pero Windows lo tiene desactivado en «Aplicaciones de arranque». */
  disabledBySystem: boolean
}

export interface Space {
  id: string
  /** Ruta absoluta de la carpeta. */
  path: string
  /** Nombre visible (basename de la ruta). */
  name: string
  addedAt: string
  /**
   * Repos añadidos a mano que `scanRepos` no encontraría (fuera de la carpeta o a más de un nivel).
   * Rutas absolutas elegidas en el diálogo nativo de main. Opcional: los `orquesta.json` antiguos no lo tienen.
   */
  extraProjects?: string[]
}

export interface SpacesState {
  spaces: Space[]
  activeSpaceId: string | null
}

/** Un repo dentro de un space. Su clave es `path` (absoluta, tal como la devuelve main). */
export interface Project {
  path: string
  name: string
  spaceId: string
  /** La propia carpeta del space es un repo. */
  isSpaceRoot: boolean
  /** Añadido a mano desde fuera de la carpeta del space (`Space.extraProjects`); se puede quitar. */
  isExternal: boolean
}

/** Longitud máxima del nombre de un proyecto nuevo (la validación completa está en `ProjectNameSchema`). */
export const PROJECT_NAME_MAX = 100

/**
 * Resultado de «Añadir carpeta existente». Si no es un repo, el anfitrión guarda la ruta y devuelve un
 * `token` de un solo uso: el renderer confirma y llama a `projects.initPending(token)` (nunca manda la ruta).
 */
export type ProjectAddResult =
  | { kind: 'canceled' }
  | { kind: 'added'; project: Project; alreadyAdded: boolean }
  | { kind: 'needs-init'; token: string; name: string; path: string; parentRepo: string | null }

// ── Carpetas de otra máquina (`fs:browse`) ──────────────────────────────────────────────────────

/**
 * Forma de un handle de carpeta: 16 bytes aleatorios en base64url. Es lo único que manda el renderer para elegir
 * una carpeta de otra máquina (nunca una ruta); el anfitrión lo cambia por la ruta que guardó al listarla.
 */
export const FOLDER_HANDLE_PATTERN = /^[A-Za-z0-9_-]{22}$/

/** Una carpeta que se puede abrir o elegir en el explorador de carpetas de otra máquina. */
export interface FolderEntry {
  /** Opaco: caduca a los 10 min sin usarse y no vale en otro arranque del anfitrión. */
  handle: string
  name: string
  /** `home`: la carpeta personal; `drive`: una unidad o `/`; `folder`: cualquier otra. */
  kind: 'home' | 'drive' | 'folder'
  /** Tiene `.git` (carpeta o archivo). */
  isRepo: boolean
  /** Solo en las raíces: su ruta, para mostrarla. */
  path?: string
}

/** Respuesta de `fs:browse`: las raíces (`current` null) o las subcarpetas de una carpeta. */
export interface FolderListing {
  /** La carpeta que se está viendo (con su ruta, para mostrarla); null en las raíces. */
  current: { handle: string; name: string; path: string; isRepo: boolean } | null
  /** Handle de la carpeta de arriba; null si no hay o no se puede ver (entonces se vuelve a las raíces). */
  parent: string | null
  /** Solo carpetas, por nombre. */
  entries: FolderEntry[]
  /** Había más de las que caben en una respuesta. */
  truncated: boolean
}

export type WorktreeBaseMode = 'fresh' | 'head'
export type WorktreeBaseModeSource = 'settings.local' | 'settings' | 'user' | 'default'

/** De qué rama saldrá un worktree creado con `-w` (doc de worktrees: `worktree.baseRef`). */
export interface WorktreeBaseInfo {
  mode: WorktreeBaseMode
  /** Dónde se leyó `worktree.baseRef`; `default` si no está en ningún settings. */
  modeSource: WorktreeBaseModeSource
  /** Ref legible: `origin/main` (fresh) o la rama local actual (head o fallback). null si no hay commits. */
  ref: string | null
  /** `fresh` pero sin `origin/HEAD` resoluble: sale de `HEAD` local. */
  fellBackToLocal: boolean
}

export interface OrchestratorInfo {
  /** Valor para `--agent`: el `name` del frontmatter (o el nombre del archivo si no lo tiene). */
  agentName: string
  /** Ruta absoluta de `.claude/agents/orquestador.md`. */
  file: string
}

/** Lo que necesita el diálogo de nuevo agente sobre un repo. */
export interface ProjectInspection {
  projectPath: string
  orchestrator: OrchestratorInfo | null
  /** `git rev-parse --verify HEAD` tuvo éxito. Si es false, la opción de worktree va desactivada. */
  hasCommits: boolean
  /** `git rev-parse --abbrev-ref HEAD` en el repo; null si no hay commits. */
  currentBranch: string | null
  worktreeBase: WorktreeBaseInfo
  /** Agentes vivos (running o closing) en este repo: si > 0, el worktree va activado por defecto. */
  liveAgentCount: number
  /** Slugs ocupados (carpetas de `.claude/worktrees/` + agentes vivos), para previsualizar el slug único. */
  takenWorktreeSlugs: string[]
}

/** Tope de la primera tarea de un agente (`LaunchRequest.initialPrompt`). */
export const INITIAL_PROMPT_MAX = 20_000

export interface LaunchRequest {
  projectPath: string
  title: string
  kind: AgentKind
  worktree: boolean
  /** Alias (`sonnet`, `opus`…) o ID completo. Omitido = el modelo por defecto. */
  model?: string
  /** Uno de los `efforts` del proveedor (lo comprueba el anfitrión). */
  effort?: AgentEffort
  /** Uno de los `permissionModes` del proveedor (lo comprueba el anfitrión). */
  permissionMode?: AgentPermissionMode
  /** Omitido: main elige el primero que no use ningún agente del proyecto. */
  color?: AgentColor
  /** Modo orquestador para este agente; omitido = `agentDefaults.orchestrate`. */
  orchestrate?: boolean
  /** Cuenta elegida al crearlo; omitida = la del repo, la del space o la global (ver `resolveAccount`). */
  accountId?: string
  /**
   * Proveedor del agente; omitido = Claude. Un anfitrión antiguo lo ignora y lanzaría Claude: el visor solo lo manda
   * a un anfitrión que lo anuncie en `providers` (ver `hostAcceptsProvider`).
   */
  provider?: ProviderId
  /** Tamaño inicial del PTY; main usa 120x32 si se omite. */
  cols?: number
  rows?: number
  /**
   * Primera tarea del agente (≤ `INITIAL_PROMPT_MAX`). El anfitrión la pasa como prompt inicial de la CLI (`claude --
   * "<tarea>"`, `grok -- "<tarea>"`) o, si la CLI es un `.cmd` (pasaría por `cmd.exe`), la pega en su terminal cuando
   * está lista. Nunca la teclea el renderer.
   */
  initialPrompt?: string
  /**
   * El título lo puso la app (p. ej. el sacado de la tarea en Foco), no el usuario: el anfitrión puede cambiarlo por el
   * tema de la sesión. Un «Agente N» ya cuenta como automático. Un anfitrión antiguo lo ignora.
   */
  autoTitle?: boolean
}

/** Origen del nombre de un agente: `auto` lo cambia el autotítulo; `user` nunca. */
export type AgentTitleSource = 'auto' | 'user'

export interface AgentWorktree {
  slug: string
  /** `<repo>/.claude/worktrees/<slug>` */
  path: string
  /** Ref base mostrada en el diálogo al lanzarlo. */
  baseRef: string | null
}

/** Registro persistido de un agente (fase 5: dormidos y Reanudar). */
export interface AgentRecord {
  /** UUID; también es el `--session-id` de Claude Code. */
  id: string
  title: string
  /**
   * Origen de `title`. Falta en los registros anteriores al autotítulo: ver `titleSourceOf` (automático solo si sigue
   * siendo «Agente N»). Renombrarlo desde la app lo deja en `user`.
   */
  titleSource?: AgentTitleSource
  /** Cambios automáticos de título hechos (como mucho `AUTO_TITLE_MAX_UPDATES`); falta = 0. */
  autoTitleCount?: number
  projectPath: string
  kind: AgentKind
  /** Valor de `--agent`, si se lanzó como orquestador. */
  agentName: string | null
  worktree: AgentWorktree | null
  /** Rama: `worktree-<slug>` (confirmada con git cuando aparece el worktree) o la rama del repo. */
  branch: string | null
  model: string | null
  /** Con el que se lanzó (de los `efforts` de su proveedor); null = el de su CLI. */
  effort: AgentEffort | null
  /** Con el que se lanzó (de los `permissionModes` de su proveedor); null = el de su CLI. */
  permissionMode: AgentPermissionMode | null
  createdAt: string
  lastStatus: AgentStatus
  /** Último `session_id` visto (cambia tras `/clear`); el que se reanudará en la Fase 5. Si falta, es `id`. */
  currentSessionId?: string
  /** Falta en los registros anteriores a los colores: el renderer deriva uno estable del id. */
  color?: AgentColor
  /** ISO. Archivado: no aparece entre los dormidos (Fase 5). */
  archivedAt?: string
  /** Seguía vivo cuando se cerró la app: es de «la última vez» (aviso al abrir). Se quita al reanudar o archivar. */
  endedWithApp?: boolean
  /** Se lanzó en modo orquestador: al reanudar se vuelven a pasar sus instrucciones y límites. */
  orchestrate?: boolean
  /**
   * Cuenta con la que se lanzó (fija: al reanudar se usa la misma carpeta). Falta en los registros
   * anteriores a las cuentas: entonces es la cuenta 1.
   */
  accountId?: string
  /**
   * Proveedor (la CLI del agente). Falta en los registros anteriores a los proveedores: entonces es Claude. Puede ser
   * uno que esta versión no conoce (de una versión más nueva): se conserva, se ve y no se lanza (`recordProvider`).
   */
  provider?: StoredProviderId
  /**
   * Solo lo calcula main al devolver el historial (`agentsHistory`): nunca se guarda en `orquesta.json`
   * (el esquema zod no lo incluye). Falta si no se pudo saber.
   */
  expiry?: AgentExpiry
  /** Lo creó otro agente por el MCP de Orquesta (falta si lo creó el usuario). */
  createdBy?: AgentCreatedBy
}

/**
 * Cuándo borrará Claude Code la conversación de un dormido (`cleanupPeriodDays` desde la última modificación
 * de su transcript). `gone`: el transcript ya no existe, no se puede reanudar.
 */
export type AgentExpiry = { gone: true } | { gone: false; expiresAt: string }

/**
 * Estado del worktree de un agente antes de borrarlo. Nunca se borra sin confirmación explícita,
 * y con cambios sin commitear o commits sin subir hace falta confirmarlo a propósito.
 */
export interface WorktreeStatus {
  exists: boolean
  /** Ruta absoluta del worktree; null si el agente no tiene. */
  path: string | null
  branch: string | null
  /** Líneas de `git status --porcelain` (como mucho 50). */
  uncommitted: string[]
  /** Commits de la rama que no están en ningún remoto (`git log <rama> --not --remotes`); null si no se pudo saber. */
  unpushed: number | null
  /** false si git no pudo comprobar el estado: entonces las listas vacías no significan «limpio». */
  checked: boolean
  /**
   * Archivos que git ignora y que `git worktree remove` también borraría (p. ej. `.env`), sin contar
   * carpetas que se regeneran (node_modules, dist, build…). Como mucho 50.
   */
  ignored: string[]
}

/** running = en marcha (azul), done = terminó (verde), interrupted = su agente paró o murió antes (gris). */
export const SUBAGENT_STATUSES = ['running', 'done', 'interrupted'] as const
export type SubagentStatus = (typeof SUBAGENT_STATUSES)[number]

/** Un subagente lanzado por un agente (hooks `SubagentStart`/`SubagentStop` y herramientas con `agent_id`). */
export interface SubagentSummary {
  /** `agent_id` del hook. */
  id: string
  /** `agent_type`: `Explore`, `general-purpose`, un agente de `.claude/agents/`… */
  type: string
  /** `description` con la que se lanzó; null si no se pudo saber. */
  description: string | null
  model: string | null
  status: SubagentStatus
  /** ISO */
  startedAt: string
  /** ISO; null mientras sigue en marcha. */
  endedAt: string | null
  /** Última herramienta en una línea ("Read agentManager.ts", "Bash npm test"); null si aún ninguna. */
  currentAction: string | null
  /** Herramientas usadas hasta ahora. */
  actionCount: number
}

export interface SubagentAction {
  /** ISO */
  at: string
  /** Una línea, ya recortada. */
  text: string
}

/** Vistazo a un subagente (se pide al pulsarlo). */
export interface SubagentPeek {
  agentId: string
  subagent: SubagentSummary
  /** Últimas acciones, la más reciente al final. */
  actions: SubagentAction[]
  /** Último mensaje del subagente, recortado; null si aún no hay. */
  lastMessage: string | null
}

/** Estado en vivo (solo en memoria) de un agente de esta ejecución de la app. */
export interface AgentRuntimeState {
  status: AgentStatus
  pid: number | null
  exitCode: number | null
  /** Error al lanzar o al cerrar, en español. */
  errorMessage: string | null
  activity: AgentActivity
  /** ISO del último cambio de actividad ("trabajando · 4m"). */
  activitySince: string
  /**
   * ISO del inicio del encargo: al entrar en `working` sin encargo abierto. Se conserva en `needs-input` y
   * `waiting`; null sin encargo (o tras `/clear`).
   */
  workStartedAt: string | null
  /** ISO del fin del encargo (`done` o `failed`); null mientras sigue o sin encargo. */
  workEndedAt: string | null
  /** Qué espera (solo con `activity === 'waiting'`); null en otro caso. */
  waiting: AgentWaiting | null
  /** `session_id` actual (= `record.id` hasta el primer `/clear`). */
  sessionId: string
  /** `model.display_name` de la status line. */
  model: string | null
  /** `context_window.used_percentage`; null al principio de la sesión. */
  contextPercent: number | null
  /**
   * Esfuerzo de la sesión según la status line (`effort.level`): cambia si el usuario hace `/effort`.
   * null mientras no llega o si el modelo no admite esfuerzo. Por defecto, `medium` en los modelos 5.5. En Grok
   * puede ser también `none` o `minimal`.
   */
  effort: AgentEffort | null
  /** `cost.total_cost_usd`: estimado a precio de API. No se muestra; sirve para repartir el uso de 5 h. */
  costUsd: number | null
  /** null mientras no se haya podido leer el transcript. */
  tokens: TokenUsage | null
  /**
   * Parte estimada (0–100) del límite de 5 h que ha gastado este agente en la ventana actual:
   * cada subida del % de 5 h se reparte entre los agentes cuyo coste estimado subió. null sin datos.
   */
  limitSharePercent: number | null
  /** Subagentes (en marcha y terminados, como mucho 50), del más antiguo al más reciente. Sin los internos. */
  subagents: SubagentSummary[]
  /** Último mensaje del agente al terminar (`last_assistant_message` del hook `Stop`), recortado; null si aún no. */
  lastMessage: string | null
  /** Su línea «Resumen: …» (sin el prefijo); null si no la puso. */
  summary: string | null
  /** Lo que pide ahora mismo y se puede responder desde la app (permiso, pregunta o plan); null si nada. */
  request: AgentRequest | null
  /**
   * Resumen del turno en curso o del último («Pediste / Hizo / Ahora / Falló», `@shared/turn`). Se copia solo en los
   * cambios que ya emiten `agent:update`; con Foco abierto, lo fresco llega por `agent:turn`. Aditivo: un anfitrión
   * anterior no lo manda (undefined); null antes del primer prompt.
   */
  turn?: TurnDigest | null
  /** Último aviso de «Agentes que se coordinan» de este agente (sin color: una línea en el hilo). */
  linkNote?: AgentLinkNote | null
}

// ── Peticiones: permisos, preguntas y planes que se responden desde la app ──────────────────────

/**
 * Qué pide un agente, según el hook `PermissionRequest` (que main retiene hasta que respondas):
 * permission = usar una herramienta, question = `AskUserQuestion`, plan = `ExitPlanMode`.
 */
export const AGENT_REQUEST_KINDS = ['permission', 'question', 'plan', 'spawn'] as const
export type AgentRequestKind = (typeof AGENT_REQUEST_KINDS)[number]

export interface AgentRequestOption {
  label: string
  description: string | null
}

/** Una pregunta de `AskUserQuestion`. Se puede contestar con sus opciones o con texto libre. */
export interface AgentRequestQuestion {
  question: string
  /** Etiqueta corta (`header`); null si no trae. */
  header: string | null
  options: AgentRequestOption[]
  multiSelect: boolean
}

/**
 * Petición abierta de un agente. `pending` = se puede responder desde la app; `expired` = venció el plazo
 * del hook o la app ya no puede responder: solo queda la terminal (el diálogo de Claude Code sigue ahí).
 */
export interface AgentRequest {
  /** UUID que pone main; la respuesta lo repite para no contestar a una petición vieja. */
  id: string
  kind: AgentRequestKind
  /** `tool_name` tal cual (`Write`, `Bash`, `AskUserQuestion`, `ExitPlanMode`, `mcp__…`). */
  toolName: string
  /** Subagente que lo pide (`agent_id`); null si es el agente principal. */
  subagentId: string | null
  /** Una línea legible: «Crear src/a.ts», «Ejecutar: npm test»… */
  title: string
  /** Detalle (comando completo, contenido o diff recortado…) para permisos; null si no hay. */
  detail: string | null
  /** Solo con `question`; vacío en los demás. */
  questions: AgentRequestQuestion[]
  /** Solo con `plan`: el plan en Markdown, recortado. null en los demás. */
  plan: string | null
  /** Solo con `spawn`: el agente que pide crear. Falta en los demás. */
  spawn?: AgentSpawnDetail
  /** ISO de cuándo llegó. */
  createdAt: string
  state: 'pending' | 'expired'
}

/**
 * Respuesta del usuario. Main la traduce a la salida del hook:
 * - allow: permiso → permitir; plan → aprobar (manual, sin cambiar a aceptar ediciones).
 * - deny: permiso → rechazar (con `message` opcional para Claude); plan → pedir cambios (`message` obligatorio).
 * - answer: solo preguntas. Un array por pregunta, en el mismo orden, con las etiquetas elegidas y/o un texto libre.
 */
export type AgentRequestResponse =
  | { decision: 'allow'; edit?: AgentSpawnEdit }
  | { decision: 'deny'; message: string | null }
  | { decision: 'answer'; answers: string[][] }

/**
 * Petición `spawn`: un agente pide crear otro (`agent_new`). No viene de un hook: la sostiene Orquesta hasta que el
 * usuario responda (o caduque a las 24 h); nunca se crea nada sin respuesta.
 */
export interface AgentSpawnDetail {
  task: string
  /** Nombre que propone; null = automático. */
  name: string | null
  /** Repo destino (ruta del anfitrión, como `projectPath`). */
  projectPath: string
  provider: ProviderId
  /** Cuenta resuelta; null = la que toque al crear. */
  accountId: string | null
  model: string | null
  worktree: boolean
}

/** «Editar» antes de crear: lo que el usuario cambia de la petición. */
export interface AgentSpawnEdit {
  task?: string
  name?: string | null
  worktree?: boolean
}

/** Una línea para el hilo de Foco sobre lo que hizo un agente con otros (creó uno, llegó a un límite). */
export interface AgentLinkNote {
  text: string
  /** ISO; cambia con cada aviso nuevo. */
  at: string
}

export interface AgentInfo {
  record: AgentRecord
  runtime: AgentRuntimeState
}

/** Salida del PTY agrupada (~10 ms). `seq` crece de uno en uno por agente. */
export interface AgentDataEvent {
  id: string
  data: string
  seq: number
  /**
   * Lo pone el main del visor cuando el anfitrión manda el buffer entero sin que nadie lo pidiera (se reinició, o
   * ese id tiene un buffer nuevo): `data` es todo el buffer. Hay que limpiar la terminal, escribirlo y quedarse
   * con este `seq` aunque sea menor que el anterior.
   */
  reset?: boolean
}

/** Buffer de repetición. `seq` es el del último trozo incluido: el renderer descarta eventos con seq <= este. */
export interface AgentBufferSnapshot {
  data: string
  seq: number
  /** Tamaño del PTY en ese momento, visto desde este visor. Sin él (un anfitrión anterior), no se sabe. */
  size?: TerminalSize
  /** `epoch` del buffer del que sale `seq` (para reengancharse con `BufferSince`); sin él, no se sabe. */
  epoch?: string
  /**
   * Solo al pedirla con `BufferSince`: false, `data` es lo que faltaba desde `afterSeq` (se escribe a continuación);
   * true, es el buffer entero (hay que limpiar la terminal antes). Sin él, el buffer entero.
   */
  reset?: boolean
}

/** Desde dónde pide la salida una terminal que ya pintó hasta `afterSeq` (del buffer `epoch`) y se soltó. */
export interface BufferSince {
  afterSeq: number
  epoch: string
}

/**
 * Quién marcó el tamaño del PTY de una terminal, visto desde un visor: `you`, este visor (su conexión); `other`,
 * otro visor; `none`, nadie que siga conectado (o el anfitrión no lo sabe).
 */
export type TerminalSizeOwner = 'you' | 'other' | 'none'

/** Columnas y filas del PTY de una terminal. */
export interface PtySize {
  cols: number
  rows: number
}

/** Tamaño del PTY de una terminal y quién lo marcó. Sin `owner`, `none`. */
export interface TerminalSize extends PtySize {
  owner?: TerminalSizeOwner
}

/**
 * `agent:size` / `proc:size`: el PTY de esa terminal cambió de tamaño (o lo volvió a marcar algún visor). El
 * anfitrión lo emite sin `owner`; su servidor se lo pone a cada conexión.
 */
export interface TerminalSizeEvent extends TerminalSize {
  id: string
}

/** Salida de un proceso auxiliar (servidor o tarea de bienvenida): mismo formato que la de un agente. */
export type ProcDataEvent = AgentDataEvent
export type ProcBufferSnapshot = AgentBufferSnapshot

/**
 * Lo que le falta a una terminal que ya vio hasta `afterSeq` (suscripciones del protocolo de máquinas).
 * `seq` es el del último trozo incluido, como en `AgentBufferSnapshot`.
 */
export interface BufferDelta {
  data: string
  seq: number
  /** Identifica el buffer del que sale `seq`: si cambia, el `seq` anterior ya no vale (id recreado o anfitrión reiniciado). */
  epoch: string
  /**
   * true: `data` es el buffer entero y no la continuación (no se pidió `afterSeq`, o lo que faltaba ya salió del
   * buffer o el `seq` volvió atrás o el `epoch` no es el del buffer). Hay que limpiar la terminal antes de escribirlo.
   */
  reset: boolean
  /** Tamaño actual del PTY (lo añade el anfitrión al suscribir; sin PTY, no va). */
  size?: PtySize
}

// ── Fase 3: servidor de desarrollo ──────────────────────────────────────────────────────────────

/** Configuración de un servidor de un proyecto. Se guarda en `orquesta.json` (nunca en el repo). */
export interface DevServerConfig {
  /** UUID; también es el id de su proceso (`procs`). */
  id: string
  projectPath: string
  name: string
  /** Se ejecuta con la shell del usuario (`cmd.exe /d /s /c` en Windows, `$SHELL -lc` en macOS/Linux). */
  command: string
  /** Subcarpeta relativa al proyecto; '' = la raíz. Nunca sale del proyecto. */
  cwd: string
  /** Puerto a vigilar; null = se detecta en la salida. */
  port: number | null
  env: Record<string, string>
}

/** Alta (sin `id`) o edición (con `id`). */
export type DevServerConfigInput = Omit<DevServerConfig, 'id'> & { id?: string }

/** stopped = gris, starting = azul, up = verde (puerto responde), stopping = parando, error = rojo. */
export const DEV_SERVER_STATUSES = ['stopped', 'starting', 'up', 'stopping', 'error'] as const
export type DevServerStatus = (typeof DEV_SERVER_STATUSES)[number]

export interface DevServerRuntime {
  status: DevServerStatus
  pid: number | null
  /** El configurado o el detectado en la salida. */
  port: number | null
  /** `http://localhost:<port>` cuando hay puerto. */
  url: string | null
  exitCode: number | null
  /** En español; con la última línea de la salida si terminó con error. */
  errorMessage: string | null
  /** ISO del último arranque. */
  startedAt: string | null
}

export interface DevServerInfo {
  config: DevServerConfig
  runtime: DevServerRuntime
}

/**
 * Qué abrir para ver un servidor: lo da el anfitrión y lo abre el visor (`openExternal`). `url` es la del
 * anfitrión (`http://localhost:<port>`); para otra máquina, el visor la rehará con su nombre y `port`.
 */
export interface DevServerOpenTarget {
  port: number
  url: string
}

/**
 * Resultado de abrir un servidor en el navegador de este visor (`server:view`). En otra máquina, la URL va con su
 * dirección de Tailscale y el puerto; si desde aquí no responde (lo normal si solo escucha en su localhost), no se
 * abre y la interfaz explica cómo arrancarlo para que se vea.
 */
export type ServerViewResult = { kind: 'opened'; url: string } | { kind: 'unreachable'; url: string; port: number }

/** Propuesta de la autodetección: nunca se ejecuta sin que el usuario la guarde y la levante. */
export interface DevServerSuggestion {
  name: string
  command: string
  cwd: string
  port: number | null
  /** De dónde sale, para mostrarlo: "package.json · pnpm", "docker-compose.yml"… */
  source: string
}

export type DevServerStartResult =
  | { started: true; info: DevServerInfo }
  /** El puerto configurado ya está en uso: el renderer pregunta y repite con `force`. */
  | { started: false; reason: 'port-busy'; port: number }
