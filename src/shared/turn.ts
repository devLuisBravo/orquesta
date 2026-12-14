// «Línea de tiempo legible» de un agente (`docs/rediseno/02-linea-de-tiempo.md`): el resumen del turno en curso
// (`TurnDigest`, «Pediste / Hizo / Ahora / Falló») y su línea de tiempo bajo demanda (`TurnTimeline`, «Más»).
// Sin Node ni DOM. El anfitrión manda datos estructurados; las frases en español las compone el renderer.

import type { ProviderId } from './providers'
import type { SubagentStatus } from './types'

/** Lo que una IA puede dar. La ficha marca «no disponible» lo que no esté en `ProviderCapabilities.turn`. */
export const TURN_FIELDS = [
  'asked',
  'files',
  'lineCounts',
  'commands',
  'exitCodes',
  'tests',
  'subagents',
  'git',
  'current',
  'question',
  'answerInApp',
  'failure',
  'timeline',
  'turnTokens'
] as const
export type TurnField = (typeof TURN_FIELDS)[number]

export const TURN_PHASES = ['working', 'needs-input', 'done', 'failed', 'interrupted'] as const
export type TurnPhase = (typeof TURN_PHASES)[number]

// ── Topes ──

/** «Pediste»: primer prompt del turno. */
export const MAX_ASKED = 4000
/** Correcciones (mensajes después del primero, dentro del mismo encargo): las últimas tantas… */
export const MAX_FOLLOW_UPS = 3
/** …de como mucho tantos caracteres cada una. */
export const MAX_FOLLOW_UP = 500
export const MAX_DIGEST_FILES = 30
/** Ruta de un archivo del digest. */
export const MAX_FILE_PATH = 300
export const MAX_RECENT_COMMANDS = 5
/** Primera línea de un comando. */
export const MAX_COMMAND_TEXT = 120
export const MAX_DIGEST_SUBAGENTS = 10
/** «Ahora»: la herramienta en curso en una línea. */
export const MAX_CURRENT = 160
/** Una línea de `TurnFailure.text`. */
export const MAX_FAILURE_TEXT = 300
/** Últimas líneas de la salida de un comando fallido o del error. */
export const MAX_FAILURE_DETAIL = 1500
export const MAX_FAILURE_DETAIL_LINES = 20
/** Digest entero, serializado: el reductor recorta `files`, `followUps` y `detail` hasta caber. */
export const MAX_DIGEST_BYTES = 16 * 1024
export const MAX_TIMELINE_ENTRIES = 200
/** `TimelineEntry.target`. */
export const MAX_TIMELINE_TARGET = 160
/** `TimelineEntry.detail`. */
export const MAX_TIMELINE_DETAIL = 600
/** Agentes por petición de `agent:turn-watch` (la ficha abierta y el «Siguiente», con margen). */
export const MAX_TURN_WATCH_IDS = 20

/** Concesión de `agent:turn-watch`: el anfitrión manda `agent:turn` de esos agentes durante este tiempo. */
export const TURN_WATCH_LEASE_MS = 10_000
/** El renderer la renueva cada tanto mientras Foco está visible. */
export const TURN_WATCH_RENEW_MS = 5_000
/** Como mucho un `agent:turn` por agente cada tanto. */
export const TURN_EMIT_MS = 1_000

// ── Resumen del turno ──

export interface TurnAsked {
  /** Primer prompt del turno, ya limpio (sin envoltorios `<pasted_content>`), ≤ `MAX_ASKED`. */
  text: string
  truncated: boolean
  /** ISO */
  at: string
  /** Mensajes que mandaste después dentro del mismo encargo (correcciones): los últimos 3, ≤ 500 cada uno. */
  followUps: string[]
  /** El encargo lo mandó otro agente por el MCP de Orquesta: su nombre («Le pidió api-auth»). Falta si fue el usuario. */
  from?: string
}

export const FILE_CHANGES = ['created', 'edited', 'deleted', 'unknown'] as const
export type FileChange = (typeof FILE_CHANGES)[number]

export interface TurnFile {
  /** Relativa al cwd del agente, con `/`. Si sale del repo, solo el nombre. */
  path: string
  change: FileChange
  /** Líneas; null = el proveedor no lo da o no se pudo contar. */
  added: number | null
  removed: number | null
  /** Veces que se tocó en el turno. */
  touches: number
}

export const COMMAND_KINDS = ['test', 'build', 'lint', 'typecheck', 'install', 'git', 'other'] as const
export type CommandKind = (typeof COMMAND_KINDS)[number]

export const STEP_OUTCOMES = ['running', 'ok', 'failed', 'interrupted', 'unknown'] as const
export type StepOutcome = (typeof STEP_OUTCOMES)[number]

export interface TurnCommand {
  /** Primera línea, ≤ `MAX_COMMAND_TEXT`, saneada (sin ANSI ni lo que parezca un secreto). */
  text: string
  kind: CommandKind
  outcome: StepOutcome
  /** null = desconocido (Claude no lo da en el éxito; en el fallo sale de «Exit code N»). */
  exitCode: number | null
  /** ISO */
  at: string
}

export const TEST_OUTCOMES = ['passed', 'failed', 'unknown'] as const
export type TestOutcome = (typeof TEST_OUTCOMES)[number]

export interface TurnTests {
  command: string
  outcome: TestOutcome
  passed: number | null
  failed: number | null
  skipped: number | null
  /** Runner reconocido (`vitest`, `jest`, `playwright`, `pytest`, `go`, `cargo`, `dotnet`…); null = solo el código de salida. */
  runner: string | null
  /** ISO */
  at: string
}

export interface TurnSubagent {
  id: string
  type: string
  description: string | null
  status: SubagentStatus
}

export interface TurnGit {
  commits: number
  pushed: boolean
  /** `gh pr create` con éxito: número y URL sacados de su salida. */
  pr: { number: number; url: string } | null
}

export const FAILURE_KINDS = ['api', 'process', 'command', 'interrupted'] as const
export type FailureKind = (typeof FAILURE_KINDS)[number]

export interface TurnFailure {
  kind: FailureKind
  /**
   * Una línea. En `api`, el código del error tal cual (`rate_limit`, `authentication_failed`…: el renderer lo
   * traduce); en `command`, el comando; en `process`, el mensaje del proceso.
   */
  text: string
  /** Últimas líneas de la salida del comando o del error, ≤ `MAX_FAILURE_DETAIL`, saneadas. */
  detail: string | null
  /** Solo en `command`: su código de salida si se sabe. */
  exitCode?: number | null
}

/** «Pediste / Hizo / Ahora / Falló» de un agente. Viaja en `AgentRuntimeState.turn` y en `agent:turn`. */
export interface TurnDigest {
  v: 1
  provider: ProviderId
  /** `prompt_id` (Claude) / `promptId` (Grok); null si no vino. */
  promptId: string | null
  /** Crece en cada encargo nuevo del agente (en esta ejecución del anfitrión). */
  turn: number
  /** Crece con cada cambio: el visor descarta lo que no sea más nuevo (para el mismo `turn`). */
  rev: number
  phase: TurnPhase
  /** ISO */
  startedAt: string | null
  /** ISO */
  endedAt: string | null
  asked: TurnAsked | null
  /** ≤ `MAX_DIGEST_FILES`: primero los creados y luego por nº de cambios. */
  files: TurnFile[]
  filesTotal: number
  /** `recent` ≤ `MAX_RECENT_COMMANDS`, el más reciente al final. */
  commands: { total: number; failed: number; recent: TurnCommand[] }
  /** El último run de tests del turno. */
  tests: TurnTests | null
  /** `items` ≤ `MAX_DIGEST_SUBAGENTS` (los más recientes). */
  subagents: { total: number; running: number; items: TurnSubagent[] }
  git: TurnGit | null
  /** Lecturas y búsquedas (se resumen, no se listan). */
  reads: number
  /** «Ahora»: última herramienta en curso del agente principal («Bash npm test»); null fuera de `working`. */
  current: string | null
  /**
   * Permiso pendiente deducido en los proveedores que no lo dejan responder en la app (Grok: `Notification
   * permission_prompt` + último `PreToolUse`): «run_terminal_command npm install». Se responde en su terminal. null en
   * Claude (lo suyo va en `runtime.request`) o si no hay.
   */
  pendingPermission: string | null
  failure: TurnFailure | null
  /** Tokens del turno; null si no se sabe. */
  tokens: { input: number; output: number } | null
  /** Lo que este proveedor no da o no se ha podido saber en este turno (la ficha lo marca). */
  unavailable: TurnField[]
  /** true = reconstruido desde archivo tras reiniciar el anfitrión o reanudar (puede faltar el principio). */
  partial: boolean
}

/** `agent:turn`: el digest de un agente con concesión viva (`agent:turn-watch`). */
export interface AgentTurnEvent {
  agentId: string
  digest: TurnDigest
}

// ── Línea de tiempo («Más») ──

export const TIMELINE_ACTIONS = [
  'prompt',
  'say',
  'read',
  'search',
  'edit',
  'create',
  'delete',
  'run',
  'test',
  'subagent-start',
  'subagent-end',
  'web',
  'mcp',
  'skill',
  'ask',
  'plan',
  'permission',
  'interrupt',
  'compact',
  'error',
  'end'
] as const
export type TimelineAction = (typeof TIMELINE_ACTIONS)[number]

export interface TimelineEntry {
  seq: number
  /** ISO; null si la fuente no lo da. */
  at: string | null
  action: TimelineAction
  /** Objetivo corto: ruta, comando, tipo de subagente, servidor MCP… ≤ `MAX_TIMELINE_TARGET`. */
  target: string | null
  /** Las lecturas y búsquedas seguidas se agrupan: «Leyó 6 archivos». */
  count?: number
  outcome?: StepOutcome
  /** Solo en `error`, en comandos fallidos y en `say`: ≤ `MAX_TIMELINE_DETAIL`, saneado. */
  detail?: string
  /** Líneas de una edición, si se conocen. */
  lines?: { added: number; removed: number }
  /** Paso de un subagente (solo su inicio y su fin entran en la línea del principal). */
  subagentId?: string
}

export const TIMELINE_SOURCES = ['transcript', 'session', 'hooks'] as const
export type TimelineSource = (typeof TIMELINE_SOURCES)[number]

export interface TurnTimeline {
  agentId: string
  promptId: string | null
  source: TimelineSource
  /**
   * ≤ `MAX_TIMELINE_ENTRIES`; los más antiguos se pliegan. Con `afterSeq`, solo las nuevas y las que cambiaron (una
   * lectura agrupada que crece, un comando que acaba): el visor sustituye la que tenga con el mismo `seq`.
   */
  entries: TimelineEntry[]
  /** Hubo más de lo que cabe: se quitaron entradas del principio. */
  truncated: boolean
  /** Cursor: la siguiente petición lo manda como `afterSeq` (con el mismo `epoch`). No es un `seq` de entrada. */
  lastSeq: number
  /** Cambia si el archivo se rehízo (`/clear`, otra sesión, otro turno): el visor tira lo que tenga. */
  epoch: string
  /** Tokens del turno según el archivo; null si no se sabe. */
  tokens: { input: number; output: number } | null
}

/** Qué turno pide `agent:turn-timeline` y desde dónde. */
export interface TurnTimelineRequest {
  turn: 'current' | 'previous'
  /** `lastSeq` de la respuesta anterior: solo lo nuevo o cambiado desde entonces (si `epoch` coincide; si no, todo). */
  afterSeq?: number
  epoch?: string
}

/** Un digest vacío (antes del primer prompt). */
export function emptyTurnDigest(provider: ProviderId): TurnDigest {
  return {
    v: 1,
    provider,
    promptId: null,
    turn: 0,
    rev: 0,
    phase: 'done',
    startedAt: null,
    endedAt: null,
    asked: null,
    files: [],
    filesTotal: 0,
    commands: { total: 0, failed: 0, recent: [] },
    tests: null,
    subagents: { total: 0, running: 0, items: [] },
    git: null,
    reads: 0,
    current: null,
    pendingPermission: null,
    failure: null,
    tokens: null,
    unavailable: [],
    partial: false
  }
}

/** ¿Es `b` más nuevo que `a`? (el visor descarta lo viejo). */
export function isNewerDigest(a: TurnDigest | null | undefined, b: TurnDigest): boolean {
  if (!a) return true
  if (b.turn !== a.turn) return b.turn > a.turn
  return b.rev > a.rev
}
