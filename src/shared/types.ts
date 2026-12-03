// Tipos del dominio. Sin Node ni DOM: los usan main, preload y renderer.

export const MODEL_ALIASES = ['sonnet', 'opus', 'haiku', 'fable'] as const
export type ModelAlias = (typeof MODEL_ALIASES)[number]

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]

/** Modos de `--permission-mode` que ofrece la app. `bypassPermissions` no se ofrece a propósito. */
export const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const
export type PermissionMode = (typeof PERMISSION_MODES)[number]

export type AgentKind = 'orchestrator' | 'claude'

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
 * idle = gris (nuevo o tras /clear), working = azul, needs-input = naranja, done = verde, failed = rojo.
 * Un proceso `closed`/`error` manda sobre la actividad al pintar.
 */
export const AGENT_ACTIVITIES = ['idle', 'working', 'needs-input', 'done', 'failed'] as const
export type AgentActivity = (typeof AGENT_ACTIVITIES)[number]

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

export const APP_THEMES = ['dark', 'light', 'system'] as const
export type AppTheme = (typeof APP_THEMES)[number]

export interface AppSettings {
  soundEnabled: boolean
  /** 0–1 */
  volume: number
  /** Interfaz y terminales. `system` sigue al tema del sistema operativo. */
  theme: AppTheme
  /** Buscar versiones nuevas en GitHub Releases al arrancar y cada 6 h. */
  checkUpdates: boolean
}

/** Un `orquesta.json` antiguo puede traer más claves (p. ej. `showCost`): se ignoran al cargar. */
export const DEFAULT_APP_SETTINGS: AppSettings = { soundEnabled: true, volume: 0.6, theme: 'dark', checkUpdates: true }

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

/** Tareas de la bienvenida que se ejecutan en una terminal visible. El comando lo fija main. */
export const SETUP_TASKS = ['install-claude', 'login'] as const
export type SetupTask = (typeof SETUP_TASKS)[number]

export interface SetupTaskInfo {
  /** UUID del proceso: sirve para su terminal (`procs`). */
  id: string
  task: SetupTask
  status: 'running' | 'exited'
  exitCode: number | null
}

export const WORKTREE_NO_COMMITS_MESSAGE =
  'Este repo aún no tiene commits; Claude Code no puede crear un worktree. Haz un primer commit.'

export interface AppInfo {
  platform: 'win32' | 'darwin' | 'linux' | 'other'
  appVersion: string
  /** Ruta resuelta de `claude` (.exe/.cmd en Windows) o null si no se encontró. */
  claudePath: string | null
  /** Salida de `claude --version`, p. ej. "2.1.335 (Claude Code)". */
  claudeVersion: string | null
}

export interface Space {
  id: string
  /** Ruta absoluta de la carpeta. */
  path: string
  /** Nombre visible (basename de la ruta). */
  name: string
  addedAt: string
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

export interface LaunchRequest {
  projectPath: string
  title: string
  kind: AgentKind
  worktree: boolean
  /** Alias (`sonnet`, `opus`…) o ID completo. Omitido = el modelo por defecto. */
  model?: string
  effort?: EffortLevel
  permissionMode?: PermissionMode
  /** Omitido: main elige el primero que no use ningún agente del proyecto. */
  color?: AgentColor
  /** Tamaño inicial del PTY; main usa 120x32 si se omite. */
  cols?: number
  rows?: number
}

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
  projectPath: string
  kind: AgentKind
  /** Valor de `--agent`, si se lanzó como orquestador. */
  agentName: string | null
  worktree: AgentWorktree | null
  /** Rama: `worktree-<slug>` (confirmada con git cuando aparece el worktree) o la rama del repo. */
  branch: string | null
  model: string | null
  effort: EffortLevel | null
  permissionMode: PermissionMode | null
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
}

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
  /** `session_id` actual (= `record.id` hasta el primer `/clear`). */
  sessionId: string
  /** `model.display_name` de la status line. */
  model: string | null
  /** `context_window.used_percentage`; null al principio de la sesión. */
  contextPercent: number | null
  /**
   * Esfuerzo de la sesión según la status line (`effort.level`): cambia si el usuario hace `/effort`.
   * null mientras no llega o si el modelo no admite esfuerzo. Por defecto, `medium` en los modelos 5.5.
   */
  effort: EffortLevel | null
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
}

/** Buffer de repetición. `seq` es el del último trozo incluido: el renderer descarta eventos con seq <= este. */
export interface AgentBufferSnapshot {
  data: string
  seq: number
}

/** Salida de un proceso auxiliar (servidor o tarea de bienvenida): mismo formato que la de un agente. */
export type ProcDataEvent = AgentDataEvent
export type ProcBufferSnapshot = AgentBufferSnapshot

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
