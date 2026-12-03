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
 * Estado de proceso de un agente. Fase 1: vivo, cerrando, cerrado y error.
 * Los estados por hooks (trabajando, te necesita, terminado…) llegan en la Fase 2.
 */
export const AGENT_STATUSES = ['running', 'closing', 'closed', 'error'] as const
export type AgentStatus = (typeof AGENT_STATUSES)[number]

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
}

/** Estado en vivo (solo en memoria) de un agente de esta ejecución de la app. */
export interface AgentRuntimeState {
  status: AgentStatus
  pid: number | null
  exitCode: number | null
  /** Error al lanzar o al cerrar, en español. */
  errorMessage: string | null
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
