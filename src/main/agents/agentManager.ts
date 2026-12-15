// Agentes vivos de esta ejecución: PTYs, lotes de salida, buffer de repetición, salida limpia y kill.

import { randomUUID } from 'node:crypto'
import { AGENT_MESSAGE_QUEUE_MAX, agentMessageText, SPAWN_REQUEST_TTL_MS } from '@shared/agentLinks'
import type { AgentCreatedBy } from '@shared/agentLinks'
import { AGENT_COLORS } from '@shared/types'
import { TURN_EMIT_MS, TURN_FIELDS, TURN_WATCH_LEASE_MS } from '@shared/turn'
import type { AgentTurnEvent, TurnField, TurnTimeline, TurnTimelineRequest } from '@shared/turn'
import type {
  AgentActivity,
  AgentAlert,
  AgentBackgroundTask,
  AgentDefaults,
  AgentBufferSnapshot,
  AgentColor,
  AgentDataEvent,
  AgentInfo,
  AgentKind,
  AgentRecord,
  AgentRequest,
  AgentRequestResponse,
  AgentRuntimeState,
  AgentSpawnDetail,
  AgentSpawnEdit,
  AgentTitleSource,
  AgentWorktree,
  BufferDelta,
  PtySize,
  SubagentPeek,
  TerminalSizeEvent,
  TokenUsage
} from '@shared/types'
import { DEFAULT_PROVIDER, PROVIDER_INFO, recordProvider, unknownProviderMessage } from '@shared/providers'
import type { AgentEffort, AgentPermissionMode, ProviderId } from '@shared/providers'
import { worktreeBranch } from '@shared/slug'
import { AUTO_TITLE_MAX_UPDATES, nextAutoTitle, titleSourceOf } from '@shared/agentTitle'
import type { SessionTitles } from '../stats/transcriptUsage'
import type { Env } from '../env/shellEnv'
import { extractSummary, MAX_BACKGROUND_TASKS, MAX_TASK_DESCRIPTION, truncate } from '../hooks/payload'
import type { PtyFactory, PtyProcess } from '../pty/ptyFactory'
import { ReplayBuffer } from '../pty/replayBuffer'
import { samePath } from '../spaces/scanRepos'
import { INITIAL_ACTIVITY, MAIN_ORIGIN, nextActivity, nextWorkSpan, sameWaiting } from './activity'
import type { ActivityResult, ActivityState, HookEventName } from './activity'
import { InterruptWatcher, INTERRUPT_POLL_MS } from './interruptWatcher'
import { defaultProviderRegistry } from '../providers/registry'
import type { ProviderRegistry } from '../providers/registry'
import type {
  ProviderAdapter,
  ProviderLaunch,
  ProviderLaunchFiles,
  ProviderSessionFiles,
  ProviderWorktrees
} from '../providers/types'
import { appendedSystemPrompt, orchestratorEnv } from './orchestrator'
import {
  buildSpawnCommand,
  cleanInitialPrompt,
  initialPromptArgs,
  initialPromptDelivery,
  initialPromptPaste,
  isConversationMissing,
  isSessionInBackground,
  resumeSessionId
} from './buildArgs'
import type { ProcInfo, ProcessTreeOps } from './processTree'
import { reapSurvivors, snapshotTree } from './processTree'
import { RequestQueue, REQUEST_EXPIRE_MS } from './requests'
import type { PermissionHookOutput, RequestInput } from './requests'
import { SubagentTracker } from './subagents'
import { batchDelay, OUTPUT_BATCH_MS, OUTPUT_QUIET_BATCH_MS } from '../pty/outputBatch'
import type { SubagentFiles, SubagentHookInput } from './subagents'
import { initialTurnState, isTurnOpen, reduceTurn } from './turnDigest'
import { hooksTimeline, rebuildTurn, TURN_READER_IDLE_MS } from './turnTimeline'
import type { TurnFileReader } from './turnTimeline'
import type { TurnContext, TurnEvent, TurnState } from './turnDigest'

// Se movió a `./ptyEnv` (lo usan también las tareas, los servidores y los adaptadores); se reexporta para no romper.
export { buildPtyEnv } from './ptyEnv'

export interface AgentManagerOptions {
  /** Salida agrupada: como mucho un lote cada `batchMs` mientras no para (ver `pty/outputBatch.ts`). */
  batchMs: number
  /** Tras un silencio, el primer lote sale a los `quietBatchMs`. */
  quietBatchMs: number
  /** Buffer de repetición por agente. Claude repinta la pantalla entera: lo antiguo sirve de poco. */
  bufferMaxChars: number
  ctrlCGapMs: number
  closeTimeoutMs: number
  /** Espera extra al `exit` tras `pty.kill()`; si no llega, se da por cerrado. */
  killGraceMs: number
  worktreePollMs: number
  /** Como mucho un `agentUpdate` por subagentes cada `subagentEmitMs` (4 por segundo). */
  subagentEmitMs: number
  /** Al reanudar, durante cuánto se busca «No conversation found» en la salida. */
  resumeCheckMs: number
  /** Cuándo se suelta (204) una petición retenida sin respuesta: un poco antes del `timeout` del hook. */
  requestExpireMs: number
  /** Cada cuánto se mira el transcript en busca de un Esc mientras el agente trabaja (ver `interruptWatcher.ts`). */
  interruptPollMs: number
  /** Primera tarea pegada (CLI `.cmd`): tras tanto tiempo sin salida de la terminal (su prompt ya está pintado)… */
  pasteQuietMs: number
  /** …o, como mucho, a los tantos ms del arranque. */
  pasteDeadlineMs: number
  /** Pausa entre el pegado y el Enter (juntos, la CLI tomaría el Enter como parte del pegado). */
  pasteEnterMs: number
  /** Un mensaje de otro agente se pega tanto después de que el destinatario quede en reposo (su prompt ya pintado). */
  messageDelayMs: number
  /** Si tras pegar un mensaje no llega su `UserPromptSubmit` en este tiempo, deja de contar como pendiente. */
  messageStartMs: number
  /** Una petición de crear un agente sin respuesta caduca (nunca se crea nada solo). */
  spawnRequestTtlMs: number
}

export const DEFAULT_AGENT_OPTIONS: AgentManagerOptions = {
  batchMs: OUTPUT_BATCH_MS,
  quietBatchMs: OUTPUT_QUIET_BATCH_MS,
  bufferMaxChars: 1024 * 1024,
  ctrlCGapMs: 150,
  closeTimeoutMs: 3000,
  killGraceMs: 2000,
  worktreePollMs: 1000,
  subagentEmitMs: 250,
  resumeCheckMs: 15000,
  requestExpireMs: REQUEST_EXPIRE_MS,
  interruptPollMs: INTERRUPT_POLL_MS,
  pasteQuietMs: 800,
  pasteDeadlineMs: 15_000,
  pasteEnterMs: 250,
  messageDelayMs: 600,
  messageStartMs: 20_000,
  spawnRequestTtlMs: SPAWN_REQUEST_TTL_MS
}

/** Error de un agente reanudado cuya conversación ya no existe. */
export const CONVERSATION_MISSING_MESSAGE =
  'La conversación ya no existe (Claude Code borra las conversaciones de más de 30 días). Puedes archivar este agente.'

/** Error de una reanudación rechazada porque la sesión sigue viva en segundo plano; `claude stop` acepta el id corto. */
export function sessionInBackgroundMessage(sessionId: string): string {
  return `Esta conversación sigue abierta en segundo plano en Claude Code. Ciérrala con \`claude stop ${sessionId.slice(0, 8)}\` en una terminal y vuelve a reanudar.`
}

/** Caracteres de salida que se guardan para encontrar el aviso aunque llegue partido en varios trozos. */
const MISSING_TAIL_CHARS = 512

export interface AgentManagerDeps {
  ptyFactory: PtyFactory
  platform: NodeJS.Platform
  /** Persistir el registro (debounced en el store). */
  persist(record: AgentRecord): void
  emitData(event: AgentDataEvent): void
  /**
   * El PTY de un agente tiene otro tamaño (al arrancar) o lo volvió a marcar un visor (cada `resize` aplicado, aunque
   * sea el mismo: cambia quién lo marca). Antes ya se emitió la salida pendiente, dibujada con el tamaño anterior.
   */
  emitSize?(event: TerminalSizeEvent): void
  emitUpdate(info: AgentInfo): void
  /** Resumen fresco del turno de un agente mirado (`agent:turn-watch`): ≤ 1 por segundo y agente. */
  emitTurn?(event: AgentTurnEvent): void
  /** Aviso al entrar en "te necesita", "terminado" o "error". */
  emitAlert?(alert: AgentAlert): void
  /** El agente se quitó de la sesión (para soltar lo asociado: lector de tokens…). */
  onRemoved?(id: string): void
  /** ¿Existe la ruta? (para detectar el worktree). */
  pathExists(path: string): Promise<boolean>
  /** `git rev-parse --abbrev-ref HEAD` en una carpeta. */
  currentBranch(dir: string): Promise<string | null>
  /** Solo Windows: foto del árbol de procesos y kill de huérfanos. */
  processOps?: ProcessTreeOps | null
  /**
   * Lectura de `.meta.json` y `.jsonl` de los subagentes de un agente y del transcript principal (interrupciones):
   * solo dentro de los `projects` de la carpeta de su cuenta.
   */
  subagentFilesFor?(record: AgentRecord): SubagentFiles | null
  /** Predeterminados de los agentes nuevos (se leen en cada lanzamiento). Omitido = sin modo orquestador. */
  agentDefaults?: () => AgentDefaults
  /** Escribe las instrucciones de orquestador y devuelve su ruta (null si no se pudo). */
  instructionsFile?: { ensure(text: string): string | null } | null
  /** Adaptadores de proveedor (argv y entorno de cada CLI). Omitido = el registro por defecto. */
  providers?: ProviderRegistry
  newId?: () => string
  /** Ids de las peticiones (permisos, preguntas, planes y crear agentes). */
  newRequestId?: () => string
  /**
   * Tokens del MCP de Orquesta: el entorno del PTY (puerto y token propio) de un agente que lo lleva, o null si el
   * servidor no está; `revoke` al salir su proceso. Omitido = ningún agente lo lleva.
   */
  mcpAccess?: { issue(agentId: string, options?: { global?: boolean }): Env | null; revoke(agentId: string): void } | null
  now?: () => Date
  options?: Partial<AgentManagerOptions>
}

/** Lanzamiento ya resuelto por quien llama (ruta canónica, orquestador, slug y rama). */
export interface AgentLaunchPlan {
  /** CLI del proveedor (`claude` hoy). */
  cliPath: string
  /** Omitido = Claude; si viene, se anota en el registro. */
  provider?: ProviderId
  env: Env
  projectPath: string
  title: string
  kind: AgentKind
  agentName: string | null
  worktree: AgentWorktree | null
  /** Rama del repo si no hay worktree. */
  branch: string | null
  model?: string | null
  /** De los `efforts` de su proveedor (la petición ya se validó). */
  effort?: AgentEffort | null
  /** De los `permissionModes` de su proveedor. */
  permissionMode?: AgentPermissionMode | null
  /**
   * Instrucciones extra como texto (orquestador y resumen) para los proveedores con `appendInstructions: 'text'`
   * (Grok, `--rules`); las prepara quien lanza. Los de `'file'` las reciben por la cascada.
   */
  instructions?: string | null
  /** Omitido: el primero de `AGENT_COLORS` que no usa ningún agente vivo del proyecto. */
  color?: AgentColor | null
  /** Modo orquestador; omitido = `agentDefaults.orchestrate`. */
  orchestrate?: boolean
  /** Cuenta ya resuelta (cascada) cuyo `CLAUDE_CONFIG_DIR` va en `env`; se guarda en el registro. */
  accountId?: string | null
  cols?: number
  rows?: number
  /** Hooks y status line de Orquesta. null si el servidor de hooks no arrancó. */
  session?: AgentSessionHooks | null
  /** Primera tarea (`LaunchRequest.initialPrompt`): prompt inicial de la CLI o, con un `.cmd`, pegada al estar lista. */
  initialPrompt?: string | null
  /**
   * Cascada ya resuelta (`cascade/cascadeService.ts`): sus archivos y variables sustituyen a las instrucciones y los
   * límites de `agentDefaults` (que entonces no se miran). Quien la prepara pone también `model`, `effort`,
   * `permissionMode` y `orchestrate` ya resueltos. Omitida: como antes de la cascada.
   */
  cascade?: AgentCascadeLaunch | null
  /** Origen del título; omitido = automático solo si es «Agente N» (`titleSourceOf`). */
  titleSource?: AgentTitleSource
  /** Lleva el MCP de Orquesta (los proveedores sin cascada; en Claude lo dice `cascade.mcp`). */
  mcp?: boolean
  /** Lo creó otro agente (`agent_new`). */
  createdBy?: AgentCreatedBy
}

/** Archivos y variables de la cascada para un lanzamiento o una reanudación. */
export interface AgentCascadeLaunch {
  /** `--settings` con la sesión de Orquesta y lo heredado; null = el de `session` tal cual (nada heredado). */
  settingsPath: string | null
  /** `--mcp-config` con los MCP heredados y aprobados; null = ninguno. */
  mcpConfigPath: string | null
  /** `--add-dir` con las copias de solo lectura de los agentes y las skills heredados; null = ninguno. */
  addDir: string | null
  /** Más `--add-dir`: las carpetas de docs con «y darles acceso» (space y equipo). Omitido = ninguna. */
  docsDirs?: string[]
  /** `--append-system-prompt-file` (nombre por contenido); null = no se pasa. */
  promptPath: string | null
  /** Límites de subagentes para el entorno del PTY, sin los que fija el repo (solo con el modo orquestador). */
  env: Env
  /** `run/<sha>` que usa el agente: no se borra mientras siga vivo (`cascadeDirsInUse`). null si no hay. */
  runDir: string | null
  /** Lleva el MCP de Orquesta (`linksEnabled`): se le da un token propio. Omitido = no. */
  mcp?: boolean
}

/** Reanudación de un agente guardado (`claude --resume`), ya resuelta por quien llama. */
export interface AgentResumePlan {
  /** CLI del proveedor del registro. */
  cliPath: string
  env: Env
  /** ¿Sigue existiendo la carpeta del worktree del registro? Si no, no se reanuda (iría a la rama de la raíz). */
  worktreeExists: boolean
  /**
   * Cuenta del registro (la 1 si el registro es anterior a las cuentas); `env` lleva su carpeta. Se anota
   * en un registro que no la tenía.
   */
  accountId?: string | null
  cols?: number
  rows?: number
  session?: AgentSessionHooks | null
  /** La cascada de ahora (los archivos no se restauran al reanudar). Omitida: como antes de la cascada. */
  cascade?: AgentCascadeLaunch | null
  /** Como `AgentLaunchPlan.instructions` (los proveedores sin cascada). */
  instructions?: string | null
  /** Como `AgentLaunchPlan.mcp`. */
  mcp?: boolean
  /** Mensaje que se pega cuando la CLI esté lista (Assist: el del usuario que la despertó). */
  initialPrompt?: string | null
}

/** Lo que necesita el PTY para informar a Orquesta: `--settings` y el entorno. */
export interface AgentSessionHooks {
  settingsPath: string
  token: string
  port: number
  /**
   * Archivos de sesión de los demás proveedores (en Grok, la status line y la plantilla de hooks que se dejan en el
   * `GROK_HOME` de cada cuenta al lanzar). Falta el de uno que no se pudo preparar.
   */
  providers?: Partial<Record<ProviderId, ProviderSessionFiles>>
}

/** Evento de hook ya interpretado (ver `hooks/payload.ts`). Los campos opcionales son para los subagentes. */
export interface AgentHookEvent extends Partial<Omit<SubagentHookInput, 'event' | 'agentId' | 'toolName'>> {
  event: HookEventName
  sessionId: string | null
  agentId: string | null
  notificationType: string | null
  toolName: string | null
  reason: string | null
  /** `prompt` de `UserPromptSubmit` (reconoce `/goal`). */
  prompt?: string | null
  /** `background_tasks` pendientes de `Stop`; null/omitido = el campo no vino. */
  backgroundTasks?: AgentBackgroundTask[] | null
  /** Nº de `session_crons` de `Stop`; null/omitido = no vino. */
  sessionCrons?: number | null
  /** `tool_input` (objeto) para casar un `PostToolUse` con una petición aprobada en la terminal. */
  toolInput?: Record<string, unknown> | null
  /** Lo que aporta al resumen del turno (prompt o herramienta), ya normalizado por el adaptador; null si nada. */
  turn?: TurnEvent | null
}

/** Datos de la status line. `undefined` = no vino y no se toca. */
export interface AgentStatusUpdate {
  sessionId: string | null
  model?: string | null
  contextPercent?: number | null
  effort?: AgentEffort | null
  costUsd?: number | null
}

interface AgentEntry {
  record: AgentRecord
  runtime: AgentRuntimeState
  pty: PtyProcess | null
  /** Tamaño del PTY: el del arranque y después el del último `resize` aplicado; null sin PTY. */
  size: PtySize | null
  /** Salida ya emitida (con su `seq`), para repintar la terminal o completar la de un visor que vuelve. */
  buffer: ReplayBuffer
  pending: string
  batchTimer: NodeJS.Timeout | null
  /** Cuándo se emitió el último lote (ms). */
  lastFlushAt: number
  closedByUs: boolean
  closing: Promise<AgentInfo> | null
  exited: Promise<void>
  resolveExited: () => void
  worktreeTimer: NodeJS.Timeout | null
  activityState: ActivityState
  subagents: SubagentTracker
  subagentTimer: NodeJS.Timeout | null
  lastSubagentEmit: number
  /** Solo al reanudar: últimos caracteres de salida mientras se busca «No conversation found»; null si no se busca. */
  missingTail: string | null
  missingTimer: NodeJS.Timeout | null
  /** Se vio «No conversation found» en los primeros `resumeCheckMs` (solo cuenta si además sale pronto). */
  conversationMissing: boolean
  /** Solo al reanudar: hasta cuándo (`Date.now()`) una salida cuenta como «la conversación no existe». */
  resumeDeadline: number | null
  /** Se vio que la sesión sigue viva en segundo plano (misma ventana y misma regla de salida que `conversationMissing`). */
  sessionInBackground: boolean
  /** Sesión que se reanuda (para el id del mensaje); null si no es una reanudación. */
  resumedSessionId: string | null
  /** Permisos, preguntas y planes retenidos (hook `PermissionRequest`) que se pueden responder desde la app. */
  requests: RequestQueue
  /** Esc en la terminal sin petición retenida (no manda ningún hook); null si no se puede leer el transcript. */
  interrupts: InterruptWatcher | null
  /** Carpeta `run/<sha>` de la cascada que usa; null si no hay. */
  runDir: string | null
  /** Resumen del turno (`turnDigest.ts`): en memoria, alimentado por los hooks. */
  turn: TurnState
  /** Hasta cuándo (`Date.now()`) alguien mira este agente en Foco (`agent:turn-watch`). */
  turnWatchUntil: number
  turnTimer: NodeJS.Timeout | null
  lastTurnEmit: number
  /** `rev` del último `agent:turn` mandado. */
  turnEmittedRev: number
  /** Entorno de la cuenta con que se lanzó (para abrir su transcript o su sesión); null antes de lanzar. */
  env: Env | null
  /** `transcript_path` del último hook del principal. */
  transcriptPath: string | null
  /** Lector de la línea de tiempo («Más»): vive mientras se pide y se suelta a los `TURN_READER_IDLE_MS`. */
  turnReader: { reader: TurnFileReader | null; idle: NodeJS.Timeout | null; reread: NodeJS.Timeout | null } | null
  /** Primera tarea por pegar (CLI `.cmd`) cuando su terminal calle; null si no hay. */
  pendingPaste: { text: string; quiet: NodeJS.Timeout | null; deadline: NodeJS.Timeout | null } | null
  /** Prompts del principal desde que se lanzó o reanudó en esta sesión (el refinamiento del título espera al segundo). */
  prompts: number
  /** Último `ai-title` leído del transcript; null si aún no hay. */
  aiTitle: string | null
  /** Mensajes de otros agentes por entregar (trabajaba o te esperaba): se pegan uno a uno al quedar en reposo. */
  inbox: string[]
  /** Mensaje ya pegado cuyo `UserPromptSubmit` no ha llegado (y su plazo). */
  messageStart: NodeJS.Timeout | null
  /** Entrega programada del siguiente mensaje de `inbox`. */
  messageTimer: NodeJS.Timeout | null
  /** Peticiones de crear un agente (`agent_new` con `ask`): no vienen de un hook; las sostiene Orquesta. */
  spawns: SpawnItem[]
}

/** Qué decidió el usuario sobre una petición de crear un agente. */
export type SpawnDecision =
  | { kind: 'create'; edit: AgentSpawnEdit }
  | { kind: 'deny'; message: string | null }
  /** Caducó o el agente que la pidió ya no está: no se crea nada. */
  | { kind: 'expired' }

interface SpawnItem {
  request: AgentRequest
  settle(decision: SpawnDecision): void
  timer: NodeJS.Timeout | null
}

/** Archivos y variables que se añaden a un lanzamiento o una reanudación (con o sin cascada). */
interface LaunchExtras {
  settingsPath: string | null
  mcpConfigPath: string | null
  addDir: string | null
  docsDirs?: string[]
  promptPath: string | null
  env: Env | undefined
  runDir: string | null
}

/** Los archivos de `LaunchExtras` tal como los recibe el adaptador. */
function launchFiles(extras: LaunchExtras): ProviderLaunchFiles {
  return {
    settingsPath: extras.settingsPath,
    mcpConfigPath: extras.mcpConfigPath,
    addDir: extras.addDir,
    docsDirs: extras.docsDirs ?? [],
    instructionsPath: extras.promptPath
  }
}

/** Relectura de la línea de tiempo tras `Stop` (el transcript puede ir por detrás). */
export const TURN_REREAD_MS = 1500
const OPEN_TURN_PHASES = new Set(['working', 'needs-input'])

/** Eventos tras los que no queda nada que responder en ese agente: 204 a todo lo retenido. */
const RELEASE_ALL_EVENTS = new Set<HookEventName>(['UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd'])
/** Trabajo de un origen: sus peticiones vencidas ya se respondieron en la terminal. */
const DROP_EXPIRED_EVENTS = new Set<HookEventName>([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'SubagentStart',
  'SubagentStop'
])
/** Hooks del principal tras los que una interrupción ya escrita no cuenta: siguió trabajando (p. ej. prompt nuevo). */
const MAIN_WORK_EVENTS = new Set<HookEventName>([
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest'
])

/** Datos del lanzamiento del PTY (comunes a `launch` y `resume`). */
interface SpawnSpec {
  cliPath: string
  /** Entorno de la cuenta (de él sale `ComSpec` en Windows). */
  env: Env
  /** Argumentos y entorno del PTY que da el adaptador del proveedor. */
  launch: ProviderLaunch
  cols?: number
  rows?: number
}

/**
 * Color de un agente nuevo (si la petición no trae uno): aleatorio entre los que no usa ningún agente
 * vivo del mismo proyecto; si están todos en uso, entre los menos usados. `random` es inyectable.
 */
export function pickAgentColor(
  used: readonly (AgentColor | undefined)[],
  random: () => number = Math.random
): AgentColor {
  const counts = new Map<AgentColor, number>(AGENT_COLORS.map((c) => [c, 0]))
  for (const c of used) if (c !== undefined && counts.has(c)) counts.set(c, (counts.get(c) as number) + 1)
  const min = Math.min(...counts.values())
  const candidates = AGENT_COLORS.filter((c) => counts.get(c) === min)
  return candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))]
}

export class AgentManager {
  private readonly agents = new Map<string, AgentEntry>()
  private readonly opts: AgentManagerOptions
  private readonly newId: () => string
  private readonly newRequestId: () => string
  private readonly now: () => Date

  constructor(private readonly deps: AgentManagerDeps) {
    this.opts = { ...DEFAULT_AGENT_OPTIONS, ...deps.options }
    this.newId = deps.newId ?? randomUUID
    this.newRequestId = deps.newRequestId ?? randomUUID
    this.now = deps.now ?? (() => new Date())
  }

  list(): AgentInfo[] {
    return Array.from(this.agents.values(), (e) => this.info(e))
  }

  get(id: string): AgentInfo {
    return this.info(this.require(id))
  }

  /** Agentes running o closing (opcionalmente, de un repo). */
  liveAgents(filter?: (record: AgentRecord) => boolean): AgentRecord[] {
    return Array.from(this.agents.values())
      .filter((e) => (e.runtime.status === 'running' || e.runtime.status === 'closing') && (!filter || filter(e.record)))
      .map((e) => e.record)
  }

  hasLiveAgents(): boolean {
    return this.liveAgents().length > 0
  }

  launch(plan: AgentLaunchPlan): AgentInfo {
    const id = this.newId()
    const adapter = this.registry().get(plan.provider ?? DEFAULT_PROVIDER)
    const color =
      plan.color ??
      pickAgentColor(this.liveAgents((r) => samePath(r.projectPath, plan.projectPath)).map((r) => r.color))
    const titleSource = plan.titleSource ?? titleSourceOf({ title: plan.title })
    const record: AgentRecord = {
      id,
      title: plan.title,
      titleSource,
      projectPath: plan.projectPath,
      kind: plan.kind,
      agentName: plan.agentName,
      worktree: plan.worktree,
      // Los worktrees de fuera del repo (Grok) no tienen rama: HEAD desacoplado.
      branch: plan.worktree ? (adapter.worktrees ? null : worktreeBranch(plan.worktree.slug)) : plan.branch,
      model: plan.model ?? null,
      effort: plan.effort ?? null,
      permissionMode: plan.permissionMode ?? null,
      createdAt: this.now().toISOString(),
      lastStatus: 'running',
      color
    }
    if (plan.accountId) record.accountId = plan.accountId
    if (plan.provider) record.provider = plan.provider
    if (plan.createdBy) record.createdBy = { ...plan.createdBy }
    const defaults = plan.cascade ? null : (this.deps.agentDefaults?.() ?? null)
    const orchestrate = plan.orchestrate ?? defaults?.orchestrate ?? false
    const extras = this.launchExtras(plan.kind, orchestrate, defaults, plan.cascade ?? null, plan.session ?? null)
    if (orchestrate) record.orchestrate = true
    const entry = this.newEntry(record, id)
    entry.runDir = extras.runDir
    this.agents.set(id, entry)
    const assist = plan.kind === 'assist'
    const mcpEnv = this.issueMcp(id, plan.mcp ?? plan.cascade?.mcp ?? false, assist)

    const launchBase = adapter.buildLaunch({
      sessionId: id,
      // Con título automático, sin nombre de sesión: así Claude Code escribe su `ai-title`.
      title: titleSource === 'auto' ? null : plan.title,
      agentName: plan.agentName,
      worktreeSlug: plan.worktree?.slug ?? null,
      worktreeRef: plan.worktree?.baseRef ?? null,
      model: plan.model,
      effort: plan.effort,
      permissionMode: plan.permissionMode,
      files: launchFiles(extras),
      instructions: plan.instructions ?? null,
      env: plan.env,
      extraEnv: mcpEnv ? { ...(extras.env ?? {}), ...mcpEnv } : extras.env,
      session: plan.session ?? null,
      agentId: id,
      mcp: mcpEnv !== null,
      ...(assist ? { assist } : {})
    })
    // La primera tarea nunca se teclea: va como prompt inicial o, con un `.cmd`, se pega cuando la CLI esté lista.
    const prompt = cleanInitialPrompt(plan.initialPrompt)
    const asArg = prompt !== null && initialPromptDelivery(plan.cliPath, this.deps.platform) === 'arg'
    const launch = asArg ? { ...launchBase, args: [...launchBase.args, ...initialPromptArgs(prompt)] } : launchBase
    const spec = { cliPath: plan.cliPath, env: plan.env, launch, cols: plan.cols, rows: plan.rows }
    if (prompt !== null && !asArg) entry.pendingPaste = { text: prompt, quiet: null, deadline: null }
    const info = this.start(entry, spec, plan.worktree)
    if (entry.pendingPaste) this.armPaste(entry)
    else if (asArg && entry.runtime.status === 'running') this.awaitStart(entry)
    return info
  }

  /** Carpetas `run/<sha>` de la cascada que usan los agentes vivos (no se pueden borrar). */
  cascadeDirsInUse(): Set<string> {
    const dirs = new Set<string>()
    for (const e of this.agents.values()) {
      if (e.runDir && (e.runtime.status === 'running' || e.runtime.status === 'closing')) dirs.add(e.runDir)
    }
    return dirs
  }

  /** Cuenta del agente de la sesión; null si no está o si su registro es anterior a las cuentas (la 1). */
  accountIdOf(id: string): string | null {
    return this.agents.get(id)?.record.accountId ?? null
  }

  /** Proveedor del agente de la sesión (sin `provider`, Claude); null si no está o es uno desconocido. */
  providerOf(id: string): ProviderId | null {
    const e = this.agents.get(id)
    return e ? recordProvider(e.record) : null
  }

  /** Sesión actual del agente (la del arranque o la nueva tras `/clear`); null si no está. */
  sessionOf(id: string): string | null {
    return this.agents.get(id)?.runtime.sessionId ?? null
  }

  /**
   * Turno cancelado en la terminal del que no llegará ningún otro hook (Grok: `StopCancelled`): reposo sin aviso. Con
   * `onlyIfWaiting`, solo si el agente esperaba al usuario (un `PermissionDenied` de las reglas no para el turno).
   */
  markInterrupted(id: string, onlyIfWaiting: boolean): void {
    const e = this.agents.get(id)
    if (!e || !this.acceptsTelemetry(e)) return
    if (onlyIfWaiting && e.activityState.activity !== 'needs-input') return
    this.onInterrupted(e)
  }

  /** ¿Está en la sesión (vivo o cerrado)? */
  has(id: string): boolean {
    return this.agents.has(id)
  }

  /** ¿Está running o closing? */
  isLive(id: string): boolean {
    const e = this.agents.get(id)
    return !!e && (e.runtime.status === 'running' || e.runtime.status === 'closing')
  }

  /**
   * `claude --resume` del mismo agente (mismo id, título y color) en un PTY nuevo. Sirve para un
   * registro de otra ejecución o para uno de esta sesión ya cerrado (entonces manda el de la sesión,
   * y la salida anterior y su `seq` se conservan). Lo desarchiva y le quita `endedWithApp`.
   */
  resume(stored: AgentRecord, plan: AgentResumePlan): AgentInfo {
    const previous = this.agents.get(stored.id)
    if (previous && (previous.runtime.status === 'running' || previous.runtime.status === 'closing')) {
      throw new Error('Ese agente ya está en marcha.')
    }
    const record = previous ? previous.record : structuredClone(stored)
    // Antes de tocar nada: un proveedor desconocido no se lanza.
    const adapter = this.adapterOf(record)
    if (record.worktree && !plan.worktreeExists) {
      throw new Error(
        `El worktree de este agente ya no existe (${record.worktree.path}). Archívalo, o vuelve a crear el worktree con git si quieres reanudarlo.`
      )
    }
    delete record.archivedAt
    delete record.endedWithApp
    record.lastStatus = 'running'
    if (!record.accountId && plan.accountId) record.accountId = plan.accountId

    const sessionId = resumeSessionId(record)
    const entry = this.newEntry(record, sessionId)
    if (previous) {
      // Se sigue en la misma terminal: lo pendiente sale antes y `seq` no vuelve atrás.
      this.flush(previous)
      this.stopWorktreeWatch(previous)
      this.stopSubagentEmit(previous)
      this.stopMissingCheck(previous)
      previous.interrupts?.stop()
      previous.requests.releaseAll()
      this.dropLinks(previous)
      entry.buffer = previous.buffer
      // Lector de tokens y reparto de 5 h desde cero: se recalculan del transcript con los hooks nuevos.
      this.deps.onRemoved?.(record.id)
    }
    this.agents.set(record.id, entry)

    const worktree = record.worktree
    // Con los predeterminados (o la cascada) de ahora: pueden haber cambiado desde que se lanzó.
    const extras = this.launchExtras(
      record.kind,
      record.orchestrate === true,
      plan.cascade ? null : (this.deps.agentDefaults?.() ?? null),
      plan.cascade ?? null,
      plan.session ?? null
    )
    entry.runDir = extras.runDir
    const assist = record.kind === 'assist'
    const mcpEnv = this.issueMcp(record.id, plan.mcp ?? plan.cascade?.mcp ?? false, assist)
    const launch = adapter.buildResume({
      sessionId,
      worktreeSlug: worktree?.slug ?? null,
      worktreePath: worktree?.path ?? null,
      permissionMode: record.permissionMode,
      effort: record.effort,
      files: launchFiles(extras),
      instructions: plan.instructions ?? null,
      env: plan.env,
      extraEnv: mcpEnv ? { ...(extras.env ?? {}), ...mcpEnv } : extras.env,
      session: plan.session ?? null,
      agentId: record.id,
      mcp: mcpEnv !== null,
      ...(assist ? { assist } : {})
    })
    entry.missingTail = ''
    entry.resumedSessionId = sessionId
    entry.resumeDeadline = Date.now() + this.opts.resumeCheckMs
    entry.missingTimer = setTimeout(() => this.stopMissingCheck(entry), this.opts.resumeCheckMs)
    const spec = { cliPath: plan.cliPath, env: plan.env, launch, cols: plan.cols, rows: plan.rows }
    // Un mensaje al reanudar (Assist): como la primera tarea con un `.cmd`, se pega cuando la CLI esté lista.
    const prompt = cleanInitialPrompt(plan.initialPrompt)
    if (prompt !== null) entry.pendingPaste = { text: prompt, quiet: null, deadline: null }
    const info = this.start(entry, spec, worktree)
    if (entry.pendingPaste) this.armPaste(entry)
    return info
  }

  /**
   * Adaptador del proveedor del agente (sin `provider` en el registro, Claude). Lanza con un mensaje claro si es un
   * proveedor que esta versión no conoce: nunca se trata como Claude.
   */
  private adapterOf(record: AgentRecord): ProviderAdapter {
    const provider = recordProvider(record)
    if (!provider) throw new Error(unknownProviderMessage(String(record.provider)))
    return this.registry().get(provider)
  }

  private registry(): ProviderRegistry {
    return this.deps.providers ?? defaultProviderRegistry()
  }

  /**
   * Archivos y variables del lanzamiento: los de la cascada si viene; si no, como antes (settings de la sesión,
   * instrucciones por `instructionsFile` y límites de `agentDefaults`).
   */
  private launchExtras(
    kind: AgentKind,
    orchestrate: boolean,
    defaults: AgentDefaults | null,
    cascade: AgentCascadeLaunch | null,
    session: AgentSessionHooks | null
  ): LaunchExtras {
    if (cascade) {
      return {
        settingsPath: cascade.settingsPath ?? session?.settingsPath ?? null,
        mcpConfigPath: cascade.mcpConfigPath,
        addDir: cascade.addDir,
        docsDirs: cascade.docsDirs ?? [],
        promptPath: cascade.promptPath,
        env: cascade.env,
        runDir: cascade.runDir
      }
    }
    const orch = this.orchestration(kind, orchestrate, defaults)
    return {
      settingsPath: session?.settingsPath ?? null,
      mcpConfigPath: null,
      addDir: null,
      promptPath: orch.instructionsPath,
      env: orch.env,
      runDir: null
    }
  }

  /**
   * Lo que se añade al prompt de sistema (instrucciones de orquestador, salvo con `--agent`, que manda el
   * `orquestador.md` del repo, y la petición del resumen) y, con el modo orquestador, los límites de subagentes.
   */
  private orchestration(
    kind: AgentKind,
    orchestrate: boolean,
    defaults: AgentDefaults | null
  ): { instructionsPath: string | null; env: Env | undefined } {
    if (!defaults) return { instructionsPath: null, env: undefined }
    const text = appendedSystemPrompt(kind, orchestrate, defaults)
    const instructionsPath = text && this.deps.instructionsFile ? this.deps.instructionsFile.ensure(text) : null
    return { instructionsPath, env: orchestrate ? orchestratorEnv(defaults) : undefined }
  }

  private newEntry(record: AgentRecord, sessionId: string): AgentEntry {
    let resolveExited: () => void = () => undefined
    const exited = new Promise<void>((r) => (resolveExited = r))
    const files = this.deps.subagentFilesFor?.(record) ?? null
    const resolveTranscript = files?.resolveTranscript?.bind(files)
    const entry: AgentEntry = {
      record,
      runtime: {
        status: 'running',
        pid: null,
        exitCode: null,
        errorMessage: null,
        activity: INITIAL_ACTIVITY.activity,
        activitySince: this.now().toISOString(),
        workStartedAt: null,
        workEndedAt: null,
        waiting: null,
        sessionId,
        model: null,
        contextPercent: null,
        effort: null,
        costUsd: null,
        tokens: null,
        limitSharePercent: null,
        subagents: [],
        lastMessage: null,
        summary: null,
        request: null
      },
      pty: null,
      size: null,
      buffer: new ReplayBuffer(this.opts.bufferMaxChars),
      pending: '',
      batchTimer: null,
      lastFlushAt: Number.NEGATIVE_INFINITY,
      closedByUs: false,
      closing: null,
      exited,
      resolveExited,
      worktreeTimer: null,
      activityState: { ...INITIAL_ACTIVITY },
      subagents: new SubagentTracker({
        agentName: record.agentName,
        files,
        now: this.now,
        onAsyncChange: () => this.scheduleSubagentEmit(entry)
      }),
      subagentTimer: null,
      lastSubagentEmit: Number.NEGATIVE_INFINITY,
      missingTail: null,
      missingTimer: null,
      conversationMissing: false,
      resumeDeadline: null,
      sessionInBackground: false,
      resumedSessionId: null,
      requests: new RequestQueue({
        expireMs: this.opts.requestExpireMs,
        newId: this.newRequestId,
        now: this.now,
        onExpired: () => this.onRequestExpired(entry),
        onClosed: () => this.onRequestClosed(entry)
      }),
      interrupts: resolveTranscript
        ? new InterruptWatcher({
            resolve: resolveTranscript,
            onInterrupt: () => this.onInterrupted(entry),
            intervalMs: this.opts.interruptPollMs,
            now: () => this.now().getTime()
          })
        : null,
      runDir: null,
      turn: initialTurnState(recordProvider(record) ?? DEFAULT_PROVIDER),
      turnWatchUntil: 0,
      turnTimer: null,
      lastTurnEmit: Number.NEGATIVE_INFINITY,
      turnEmittedRev: -1,
      env: null,
      transcriptPath: null,
      turnReader: null,
      pendingPaste: null,
      prompts: 0,
      aiTitle: null,
      inbox: [],
      messageStart: null,
      messageTimer: null,
      spawns: []
    }
    return entry
  }

  /** Lanza el PTY en `record.projectPath`, persiste y avisa. Si falla, el agente queda en `error`. */
  private start(entry: AgentEntry, spec: SpawnSpec, worktree: AgentWorktree | null): AgentInfo {
    const { record } = entry
    entry.env = spec.env
    const command = buildSpawnCommand(
      spec.cliPath,
      spec.launch.args,
      this.deps.platform,
      spec.env['ComSpec'] ?? spec.env['COMSPEC']
    )

    try {
      const size = { cols: spec.cols ?? 120, rows: spec.rows ?? 32 }
      const pty = this.deps.ptyFactory({
        file: command.file,
        args: command.args,
        cwd: spec.launch.cwd ?? record.projectPath,
        env: spec.launch.env,
        ...size
      })
      entry.pty = pty
      entry.size = size
      this.deps.emitSize?.({ id: record.id, ...size })
      entry.runtime.pid = pty.pid
      pty.onData((data) => this.onData(entry, data))
      pty.onExit(({ exitCode }) => this.onExit(entry, exitCode))
    } catch (error) {
      this.stopMissingCheck(entry)
      entry.runtime = {
        ...entry.runtime,
        status: 'error',
        pid: null,
        exitCode: null,
        errorMessage: `No se pudo lanzar claude: ${error instanceof Error ? error.message : String(error)}`
      }
      record.lastStatus = 'error'
      this.deps.mcpAccess?.revoke(record.id)
      entry.resolveExited()
    }

    this.deps.persist(record)
    if (entry.runtime.status === 'running' && worktree) this.watchWorktree(entry, worktree, spec.env)
    const info = this.info(entry)
    this.deps.emitUpdate(info)
    return info
  }

  /** Cambia el color del agente (vivo o cerrado de esta sesión), lo persiste y avisa. */
  setColor(id: string, color: AgentColor): AgentInfo {
    const e = this.require(id)
    if (e.record.color !== color) {
      e.record.color = color
      this.deps.persist(e.record)
    }
    const info = this.info(e)
    this.deps.emitUpdate(info)
    return info
  }

  /** Cambia el título en Orquesta (vivo o cerrado de esta sesión), lo persiste y avisa. El zod ya lo validó. */
  rename(id: string, title: string): AgentInfo {
    const e = this.require(id)
    const next = title.trim()
    if (next && (e.record.title !== next || e.record.titleSource !== 'user')) {
      // Puesto a mano: el autotítulo ya no lo toca.
      e.record.title = next
      e.record.titleSource = 'user'
      this.deps.persist(e.record)
    }
    const info = this.info(e)
    this.deps.emitUpdate(info)
    return info
  }

  write(id: string, data: string): void {
    const e = this.agents.get(id)
    if (!e?.pty || (e.runtime.status !== 'running' && e.runtime.status !== 'closing')) return
    e.pty.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const e = this.agents.get(id)
    if (!e?.pty || e.runtime.status !== 'running') return
    // Lo pendiente se dibujó con el tamaño anterior: sale antes que el aviso del nuevo.
    this.flush(e)
    try {
      e.pty.resize(cols, rows)
    } catch (error) {
      console.warn(`[agents] resize falló para ${id}:`, error)
      return
    }
    e.size = { cols, rows }
    this.deps.emitSize?.({ id, cols, rows })
  }

  /** Tamaño del PTY de un agente vivo; null si no tiene PTY (o no está). */
  size(id: string): PtySize | null {
    const e = this.agents.get(id)
    return e?.pty && e.size ? { ...e.size } : null
  }

  /**
   * Buffer de repetición. Antes se emite lo pendiente, para que `seq` cubra todo lo devuelto.
   * Con la forma de un solo argumento, lo de siempre (`data` y `seq`, para el renderer). Con dos o tres, un
   * `BufferDelta` para las suscripciones: solo lo que va después de `afterSeq`, o el buffer entero con `reset` si
   * `afterSeq` es undefined, ya no está entero o el `epoch` (si llega) no es el de este buffer.
   */
  getBuffer(id: string): AgentBufferSnapshot
  getBuffer(id: string, afterSeq: number | undefined, epoch?: string): BufferDelta
  getBuffer(id: string, afterSeq?: number, epoch?: string): AgentBufferSnapshot | BufferDelta {
    const e = this.require(id)
    this.flush(e)
    if (arguments.length <= 1) {
      const { data, seq } = e.buffer.snapshot()
      return { data, seq }
    }
    return afterSeq === undefined ? { ...e.buffer.snapshot(), reset: true } : e.buffer.since(afterSeq, epoch)
  }

  /** Quita de la sesión un agente ya terminado. El registro persistido se conserva. */
  dismiss(id: string): void {
    const e = this.require(id)
    if (e.runtime.status === 'running' || e.runtime.status === 'closing') {
      throw new Error('Cierra el agente antes de quitar su pestaña.')
    }
    this.stopWorktreeWatch(e)
    this.stopSubagentEmit(e)
    this.stopTurnEmit(e)
    this.releaseTurnReader(e)
    this.stopMissingCheck(e)
    e.interrupts?.stop()
    e.requests.releaseAll()
    this.dropLinks(e)
    this.agents.delete(id)
    this.deps.onRemoved?.(id)
  }

  /**
   * Agente de un hook o de la status line: por `X-Orquesta-Agent` y, si falta, por `session_id`
   * (el actual o el inicial, que es el id del agente).
   */
  resolveAgentId(agentHeader: string | null, sessionId: string | null): string | null {
    if (agentHeader && this.agents.has(agentHeader)) return agentHeader
    if (!sessionId) return null
    for (const e of this.agents.values()) {
      if (e.runtime.sessionId === sessionId || e.record.id === sessionId) return e.record.id
    }
    return null
  }

  /** Aplica un hook: sesión actual y actividad. Se ignora si el agente ya no está vivo. */
  applyHook(id: string, hook: AgentHookEvent): void {
    const e = this.agents.get(id)
    if (!e || !this.acceptsTelemetry(e)) return
    const sessionChanged = this.updateSessionId(e, hook.sessionId)
    const requestChanged = this.settleRequests(e, hook)
    const next = nextActivity(e.activityState, {
      type: 'hook',
      event: hook.event,
      agentId: hook.agentId,
      notificationType: hook.notificationType,
      toolName: hook.toolName,
      reason: hook.reason,
      prompt: hook.prompt ?? null,
      backgroundTasks: hook.backgroundTasks ?? null,
      sessionCrons: hook.sessionCrons ?? null,
      runningSubagents: hook.event === 'Stop' && !hook.backgroundTasks ? this.runningSubagentTasks(e) : []
    })
    const { state, alert } = this.withOpenRequests(e, hook, next)
    const activityChanged = this.setActivity(e, state)
    this.trackInterrupts(e, hook)
    const messageChanged = hook.agentId ? false : this.updateLastMessage(e, hook)
    const subagentsChanged = e.subagents.apply({
      event: hook.event,
      agentId: hook.agentId,
      agentType: hook.agentType ?? null,
      transcriptPath: hook.transcriptPath ?? null,
      agentTranscriptPath: hook.agentTranscriptPath ?? null,
      lastAssistantMessage: hook.lastAssistantMessage ?? null,
      toolName: hook.toolName,
      toolUseId: hook.toolUseId ?? null,
      toolSummary: hook.toolSummary ?? null,
      agentToolInput: hook.agentToolInput ?? null,
      agentToolResponseId: hook.agentToolResponseId ?? null
    })
    this.feedTurnFromHook(e, hook, state.activity, subagentsChanged)
    const titleChanged = hook.event === 'UserPromptSubmit' && !hook.agentId && this.onMainPrompt(e, hook)
    if (hook.event === 'UserPromptSubmit' && !hook.agentId) this.clearMessageStart(e)
    if (activityChanged || sessionChanged || messageChanged || requestChanged || titleChanged) this.deps.emitUpdate(this.info(e))
    else if (subagentsChanged) this.scheduleSubagentEmit(e)
    if (alert) this.alert(e, alert)
    this.scheduleMessage(e)
  }

  // ── Autotítulo (2-3 palabras del tema de la sesión, sin tokens) ──

  /**
   * Títulos leídos del transcript en la lectura de tokens. Un `custom-title` nuevo en un agente lanzado sin nombre es
   * un `/rename` en la terminal: pasa a ser del usuario. Si no, el `ai-title` de Claude Code, comprimido.
   */
  applySessionTitles(id: string, titles: SessionTitles): void {
    const e = this.agents.get(id)
    if (!e) return
    const { record } = e
    // Solo los lanzados como automáticos llevan `titleSource` (los anteriores pudieron lanzarse con `--name`).
    if (record.titleSource === 'auto' && titles.customTitle !== null && titles.customTitle !== record.title) {
      record.title = titles.customTitle.slice(0, 120)
      record.titleSource = 'user'
      this.deps.persist(record)
      this.deps.emitUpdate(this.info(e))
      return
    }
    if (titles.aiTitle === null || titles.aiTitle === e.aiTitle) return
    e.aiTitle = titles.aiTitle
    if (this.tryAutoTitle(e, titles.aiTitle, e.prompts >= 2)) this.deps.emitUpdate(this.info(e))
  }

  /** Prompt del principal: cuenta para el refinamiento y, si el proveedor no da título, es la fuente. */
  private onMainPrompt(e: AgentEntry, hook: AgentHookEvent): boolean {
    e.prompts++
    const provider = recordProvider(e.record)
    if (provider === null) return false
    if (PROVIDER_INFO[provider].capabilities.autoTitle === 'transcript') {
      // Un `ai-title` que llegó antes del segundo mensaje se aplica ahora.
      return e.aiTitle !== null && e.prompts >= 2 && this.tryAutoTitle(e, e.aiTitle, true)
    }
    const text = hook.turn?.type === 'prompt' ? hook.turn.text : (hook.prompt ?? null)
    // Sin resumen de la sesión, el primer prompt con tema fija el título (el siguiente suele ser un «sí, hazlo»).
    if (text === null || /^\s*[/<]/.test(text)) return false
    return this.tryAutoTitle(e, text, false, AUTO_TITLE_MAX_UPDATES)
  }

  /** Aplica el siguiente título automático si toca (`nextAutoTitle`); true si cambió. */
  private tryAutoTitle(e: AgentEntry, candidate: string, canRefine: boolean, fixCount?: number): boolean {
    const next = nextAutoTitle(e.record, candidate, canRefine)
    if (!next) return false
    e.record.title = next.title
    e.record.titleSource = 'auto'
    e.record.autoTitleCount = fixCount ?? next.autoTitleCount
    this.deps.persist(e.record)
    return true
  }

  // ── Peticiones (permisos, preguntas y planes) ──

  /**
   * Retiene un `PermissionRequest` del agente hasta que el usuario responda en la app. Devuelve la salida del
   * hook cuando la haya (null = 204 vacío: decide la terminal), o null ya si no se retiene (agente que no está
   * en marcha, o petición que no se puede responder bien desde aquí). Nunca decide por su cuenta.
   */
  openRequest(id: string, input: RequestInput, signal: AbortSignal): Promise<PermissionHookOutput | null> | null {
    const e = this.agents.get(id)
    if (!e || e.runtime.status !== 'running') return null
    if (signal.aborted) {
      // Claude cerró antes de que la abriéramos: rechazo en la terminal.
      this.onRequestClosed(e)
      return null
    }
    const pending = e.requests.open(input, signal)
    if (!pending) return null
    if (this.syncRequest(e)) this.deps.emitUpdate(this.info(e))
    this.syncInterruptWatch(e)
    return pending
  }

  /**
   * Respuesta del usuario a `runtime.request`. false si ya no se puede desde la app (respondida en la terminal,
   * vencida, de otra petición o agente que ya no está). Lanza si la respuesta no encaja con lo pedido.
   */
  respondRequest(id: string, requestId: string, response: AgentRequestResponse): boolean {
    const e = this.agents.get(id)
    if (!e) return false
    const spawn = e.spawns.find((item) => item.request.id === requestId)
    if (spawn) return this.respondSpawn(e, spawn, response)
    if (!this.acceptsTelemetry(e)) return false
    if (!e.requests.respond(requestId, response)) return false
    this.syncRequest(e)
    if (e.requests.size === 0) this.setActivity(e, nextActivity(e.activityState, { type: 'answered' }).state)
    this.syncInterruptWatch(e)
    this.deps.emitUpdate(this.info(e))
    return true
  }

  /** 204 a todo lo retenido de todos los agentes (p. ej. se cerró la ventana): decide la terminal. */
  releaseAllRequests(): void {
    for (const e of this.agents.values()) {
      if (!e.requests.releaseAll()) continue
      if (this.syncRequest(e)) this.deps.emitUpdate(this.info(e))
      this.syncInterruptWatch(e)
    }
  }

  /** Lo que un hook resuelve de las peticiones abiertas. true si cambió `runtime.request`. */
  private settleRequests(e: AgentEntry, hook: AgentHookEvent): boolean {
    if (e.requests.size === 0) return false
    const origin = hook.agentId || MAIN_ORIGIN
    let changed = false
    if (RELEASE_ALL_EVENTS.has(hook.event)) changed = e.requests.releaseAll()
    // Un subagente que termina ya no espera nada.
    if (hook.event === 'SubagentStop' && hook.agentId) changed = e.requests.releaseOrigin(origin) || changed
    // Su `PostToolUse`: se aprobó en la terminal.
    if (hook.event === 'PostToolUse') {
      changed = e.requests.approvedInTerminal(hook.toolName, hook.toolInput ?? null, hook.agentId) || changed
    }
    if (DROP_EXPIRED_EVENTS.has(hook.event)) changed = e.requests.dropExpired(origin) || changed
    return changed && this.syncRequest(e)
  }

  /**
   * Con peticiones abiertas el agente sigue en «te necesita» aunque llegue trabajo del mismo origen (p. ej. otra
   * herramienta que iba en paralelo), y el `permission_prompt` de Claude Code (~6 s después) no repite el aviso.
   */
  private withOpenRequests(e: AgentEntry, hook: AgentHookEvent, next: ActivityResult): ActivityResult {
    if (e.requests.size === 0) return next
    const prev = e.activityState
    if (prev.activity === 'needs-input' && next.state.activity === 'working') return { state: prev, alert: null }
    if (hook.event === 'Notification' && hook.notificationType === 'permission_prompt') return { ...next, alert: null }
    return next
  }

  /** Copia la petición visible a `runtime.request`. true si cambió. */
  private syncRequest(e: AgentEntry): boolean {
    const hook = e.requests.current()
    const spawn = e.spawns[0]?.request ?? null
    const next = hook?.state === 'pending' ? hook : spawn ? structuredClone(spawn) : hook
    const prev = e.runtime.request
    if (prev === null && next === null) return false
    if (prev && next && prev.id === next.id && prev.state === next.state) return false
    e.runtime.request = next
    return true
  }

  /** Venció el plazo de una petición: queda «responde en la terminal». */
  private onRequestExpired(e: AgentEntry): void {
    if (this.agents.get(e.record.id) !== e) return
    if (this.syncRequest(e)) this.deps.emitUpdate(this.info(e))
    this.syncInterruptWatch(e)
  }

  /**
   * Claude cerró una petición retenida antes de responder: se rechazó o se interrumpió en la terminal. Si no
   * queda ninguna, reposo: no llegará `Stop`.
   */
  private onRequestClosed(e: AgentEntry): void {
    if (this.agents.get(e.record.id) !== e || !this.acceptsTelemetry(e)) return
    let changed = this.syncRequest(e)
    if (e.requests.size === 0) {
      this.feedTurn(e, { type: 'interrupted' })
      changed = this.setActivity(e, nextActivity(e.activityState, { type: 'interrupted' }).state) || changed
    }
    this.syncInterruptWatch(e)
    if (changed) this.deps.emitUpdate(this.info(e))
  }

  // ── Agentes que se coordinan (MCP de Orquesta) ──

  /** Token propio del MCP si el agente lo lleva; su entorno (puerto y token) o null. */
  private issueMcp(id: string, on: boolean, global = false): Env | null {
    if (!on || !this.deps.mcpAccess) return null
    // El de Assist es de ámbito global: lo dice su token, nunca un parámetro de la llamada.
    return this.deps.mcpAccess.issue(id, global ? { global: true } : {})
  }

  /** Al salir o quitarse: fuera su token, sus mensajes por entregar y sus peticiones de crear (caducan). */
  private dropLinks(e: AgentEntry): void {
    this.deps.mcpAccess?.revoke(e.record.id)
    e.inbox = []
    this.clearMessageStart(e)
    if (e.messageTimer) clearTimeout(e.messageTimer)
    e.messageTimer = null
    const spawns = e.spawns
    e.spawns = []
    for (const item of spawns) {
      if (item.timer) clearTimeout(item.timer)
      item.settle({ kind: 'expired' })
    }
  }

  /**
   * Mensaje para un agente vivo, de otro agente (`fromName`: con la cabecera «no es del usuario») o de Orquesta (`null`:
   * el texto tal cual, ya con su propia marca). En reposo se pega y se pulsa Enter; trabajando o esperándote, a la cola
   * (nunca se teclea encima de un diálogo). Lanza si no está vivo o la cola está llena.
   */
  deliverMessage(id: string, text: string, fromName: string | null): { sent: true } | { queued: number } {
    const e = this.agents.get(id)
    if (!e || e.runtime.status !== 'running' || !e.pty) throw new Error('Ese agente no está en marcha.')
    if (e.inbox.length >= AGENT_MESSAGE_QUEUE_MAX) {
      throw new Error(`Ese agente ya tiene ${AGENT_MESSAGE_QUEUE_MAX} mensajes por leer.`)
    }
    const full = fromName === null ? text : agentMessageText(fromName, text)
    if (e.inbox.length === 0 && this.atRest(e)) {
      this.pasteMessage(e, full)
      return { sent: true }
    }
    e.inbox.push(full)
    this.scheduleMessage(e)
    return { queued: e.inbox.length }
  }

  /** Mensajes de otros agentes aún sin empezar: en cola o pegados sin su `UserPromptSubmit`. 0 si no está. */
  inboxSize(id: string): number {
    const e = this.agents.get(id)
    return e ? e.inbox.length + (e.messageStart ? 1 : 0) : 0
  }

  /** Puede recibir un prompt ahora: en reposo, sin nada que responder ni otro mensaje a medio entrar. */
  private atRest(e: AgentEntry): boolean {
    if (e.runtime.status !== 'running' || !e.pty || e.pendingPaste || e.messageStart) return false
    if (e.requests.size > 0) return false
    const activity = e.activityState.activity
    return activity === 'idle' || activity === 'done' || activity === 'waiting' || activity === 'failed'
  }

  /** El siguiente mensaje de la cola, un poco después de quedar en reposo (su prompt ya pintado). */
  private scheduleMessage(e: AgentEntry): void {
    if (e.inbox.length === 0 || e.messageTimer || !this.atRest(e)) return
    e.messageTimer = setTimeout(() => {
      e.messageTimer = null
      if (this.agents.get(e.record.id) !== e || !this.atRest(e)) return
      const next = e.inbox.shift()
      if (next !== undefined) this.pasteMessage(e, next)
      this.deps.emitUpdate(this.info(e))
    }, this.opts.messageDelayMs)
  }

  /** Como la primera tarea: pegado de una sola escritura y, tras una pausa, Enter (vale igual para Claude y Grok). */
  private pasteMessage(e: AgentEntry, text: string): void {
    if (!e.pty) return
    e.pty.write(initialPromptPaste(text))
    setTimeout(() => {
      if (e.pty && e.runtime.status === 'running') e.pty.write('\r')
    }, this.opts.pasteEnterMs)
    this.awaitStart(e)
  }

  /**
   * Un prompt acaba de entrar (mensaje o primera tarea): hasta su `UserPromptSubmit` (o el plazo) no se pega otro, que
   * se mezclaría con él.
   */
  private awaitStart(e: AgentEntry): void {
    this.clearMessageStart(e)
    e.messageStart = setTimeout(() => {
      e.messageStart = null
      // `agent_wait` mira `inboxSize`: que se entere aunque el estado no cambie.
      if (this.agents.get(e.record.id) === e) this.deps.emitUpdate(this.info(e))
      this.scheduleMessage(e)
    }, this.opts.messageStartMs)
  }

  private clearMessageStart(e: AgentEntry): void {
    if (e.messageStart) clearTimeout(e.messageStart)
    e.messageStart = null
  }

  /**
   * Abre una petición `spawn` en el agente que quiere crear otro: entra en Foco como «Te necesita» y se responde como
   * las demás (`respondRequest`). `decision` se cumple cuando el usuario responde, al caducar o si el agente se va.
   */
  openSpawnRequest(parentId: string, detail: AgentSpawnDetail): { requestId: string; decision: Promise<SpawnDecision> } {
    const e = this.agents.get(parentId)
    if (!e || e.runtime.status !== 'running') throw new Error('Ese agente no está en marcha.')
    const title = detail.name ?? detail.task.split(/\r?\n/)[0]?.trim().slice(0, 120) ?? 'Agente nuevo'
    const request: AgentRequest = {
      id: this.newRequestId(),
      kind: 'spawn',
      toolName: 'mcp__orquesta__agent_new',
      subagentId: null,
      title: `Crear agente: ${title}`,
      detail: null,
      questions: [],
      plan: null,
      spawn: { ...detail },
      createdAt: this.now().toISOString(),
      state: 'pending'
    }
    let settle: (decision: SpawnDecision) => void = () => undefined
    const decision = new Promise<SpawnDecision>((resolve) => (settle = resolve))
    const item: SpawnItem = { request, settle, timer: null }
    item.timer = setTimeout(() => {
      item.timer = null
      this.removeSpawn(e, item, { kind: 'expired' })
    }, this.opts.spawnRequestTtlMs)
    const wasAsking = e.spawns.length > 0 || e.runtime.activity === 'needs-input'
    e.spawns.push(item)
    this.syncRequest(e)
    this.deps.emitUpdate(this.info(e))
    if (!wasAsking) this.alert(e, 'attention')
    return { requestId: request.id, decision }
  }

  /** Peticiones de crear sin responder (cuentan para los límites). */
  pendingSpawns(): { parentId: string; projectPath: string }[] {
    const out: { parentId: string; projectPath: string }[] = []
    for (const e of this.agents.values()) {
      for (const item of e.spawns) out.push({ parentId: e.record.id, projectPath: item.request.spawn?.projectPath ?? '' })
    }
    return out
  }

  /** «Crear» (con lo editado) o «Rechazar con mensaje». Lanza si la respuesta no es de las que valen aquí. */
  private respondSpawn(e: AgentEntry, item: SpawnItem, response: AgentRequestResponse): boolean {
    if (response.decision === 'allow') this.removeSpawn(e, item, { kind: 'create', edit: response.edit ?? {} })
    else if (response.decision === 'deny') this.removeSpawn(e, item, { kind: 'deny', message: response.message })
    else throw new Error('Para crear un agente: Crear, Editar o Rechazar.')
    return true
  }

  private removeSpawn(e: AgentEntry, item: SpawnItem, decision: SpawnDecision): void {
    const i = e.spawns.indexOf(item)
    if (i === -1) return
    e.spawns.splice(i, 1)
    if (item.timer) clearTimeout(item.timer)
    item.settle(decision)
    this.syncRequest(e)
    if (this.agents.get(e.record.id) === e) this.deps.emitUpdate(this.info(e))
  }

  /** Aviso sin color al hilo de Foco del agente (creó otro, llegó a un límite). */
  setLinkNote(id: string, text: string): void {
    const e = this.agents.get(id)
    if (!e) return
    e.runtime.linkNote = { text: text.slice(0, 300), at: this.now().toISOString() }
    this.deps.emitUpdate(this.info(e))
  }

  // ── Interrupciones (Esc en la terminal sin petición retenida) ──

  /** Lectura inmediata del transcript del agente en busca de un Esc (tests y depuración). */
  checkInterrupts(id: string): Promise<void> {
    return this.agents.get(id)?.interrupts?.poll() ?? Promise.resolve()
  }

  /** Transcript y trabajo del agente principal para la vigilancia de interrupciones; la enciende o la apaga. */
  private trackInterrupts(e: AgentEntry, hook: AgentHookEvent): void {
    const watcher = e.interrupts
    if (!watcher) return
    // Solo el principal: los transcripts de los subagentes van aparte.
    if (!hook.agentId) {
      if (hook.transcriptPath) watcher.setTranscript(hook.transcriptPath)
      if (MAIN_WORK_EVENTS.has(hook.event)) watcher.noteWork()
    }
    this.syncInterruptWatch(e)
  }

  /**
   * Se vigila mientras el principal trabaja o espera algo que la app no retiene (con una petición retenida, el Esc
   * cierra su conexión y lo resuelve `onRequestClosed`). Fuera de eso, sin timers.
   */
  private syncInterruptWatch(e: AgentEntry): void {
    const watcher = e.interrupts
    if (!watcher) return
    const activity = e.activityState.activity
    const watch =
      this.agents.get(e.record.id) === e &&
      e.runtime.status === 'running' &&
      (activity === 'working' || (activity === 'needs-input' && !e.requests.hasPending()))
    if (watch) watcher.start()
    else watcher.stop()
  }

  /**
   * El transcript trae un Esc del usuario y no llegará ningún hook: reposo sin aviso, como un rechazo en la terminal.
   * Lo vencido («responde en la terminal») ya no espera nada.
   */
  private onInterrupted(e: AgentEntry): void {
    if (this.agents.get(e.record.id) !== e || e.runtime.status !== 'running') return
    this.feedTurn(e, { type: 'interrupted' })
    let changed = !e.requests.hasPending() && e.requests.releaseAll() && this.syncRequest(e)
    changed = this.setActivity(e, nextActivity(e.activityState, { type: 'interrupted' }).state) || changed
    this.syncInterruptWatch(e)
    if (changed) this.deps.emitUpdate(this.info(e))
    this.scheduleMessage(e)
  }

  /**
   * Solo del agente principal: `Stop` deja su último mensaje y la línea «Resumen: …»; `UserPromptSubmit`
   * los borra (el resumen es del último turno). true si cambió algo.
   */
  private updateLastMessage(e: AgentEntry, hook: AgentHookEvent): boolean {
    const r = e.runtime
    let lastMessage: string | null
    if (hook.event === 'Stop') lastMessage = hook.lastAssistantMessage ?? null
    else if (hook.event === 'UserPromptSubmit') lastMessage = null
    else return false
    const summary = extractSummary(lastMessage)
    if (r.lastMessage === lastMessage && r.summary === summary) return false
    r.lastMessage = lastMessage
    r.summary = summary
    return true
  }

  /** Últimas acciones y último mensaje de un subagente. */
  async peekSubagent(id: string, subagentId: string): Promise<SubagentPeek> {
    const e = this.require(id)
    const data = await e.subagents.peek(subagentId)
    if (!data) throw new Error('Ese subagente no existe.')
    return { agentId: id, ...data }
  }

  // ── Foco: resumen y línea de tiempo del turno ──

  /**
   * `agent:turn-watch`: manda `agent:turn` de esos agentes durante `TURN_WATCH_LEASE_MS` (cada llamada la alarga). El
   * primero sale enseguida, para que la ficha no espere al siguiente cambio.
   */
  watchTurns(ids: readonly string[]): void {
    const until = Date.now() + TURN_WATCH_LEASE_MS
    for (const id of ids) {
      const e = this.agents.get(id)
      if (!e) continue
      const fresh = e.turnWatchUntil <= Date.now()
      e.turnWatchUntil = until
      if (fresh) e.turnEmittedRev = -1
      this.scheduleTurnEmit(e)
    }
  }

  /** ¿Alguien mira este agente en Foco? */
  private turnWatched(e: AgentEntry): boolean {
    return e.turnWatchUntil > Date.now()
  }

  /** Lo que el reductor necesita de este agente. */
  private turnContext(e: AgentEntry): TurnContext {
    const provider = e.turn.digest.provider
    const caps = PROVIDER_INFO[provider].capabilities.turn
    const unavailable: TurnField[] = TURN_FIELDS.filter((f) => !caps.includes(f))
    // Sin `PostToolUse` con líneas: en Grok, las líneas solo salen de su sesión (la línea de tiempo).
    if (provider !== 'claude') unavailable.push('lineCounts')
    return {
      provider,
      cwd: e.record.worktree?.path ?? e.record.projectPath,
      caseInsensitive: this.deps.platform === 'win32',
      unavailable,
      now: this.now().toISOString()
    }
  }

  /**
   * Aplica un evento al resumen del turno. Sin E/S ni eventos nuevos: el digest viaja en los `agent:update` que ya se
   * emiten y, solo si alguien lo mira, por `agent:turn` (≤ 1/s).
   */
  private feedTurn(e: AgentEntry, event: TurnEvent): void {
    const next = reduceTurn(e.turn, event, this.turnContext(e))
    if (next === e.turn) return
    e.turn = next
    if (this.turnWatched(e)) this.scheduleTurnEmit(e)
  }

  /** Lo que un hook aporta al turno: su prompt o herramienta (solo del principal) y las fases. */
  private feedTurnFromHook(e: AgentEntry, hook: AgentHookEvent, activity: AgentActivity, subagentsChanged: boolean): void {
    if (subagentsChanged) {
      this.feedTurn(e, {
        type: 'subagents',
        subagents: e.subagents.list().map((a) => ({ id: a.id, type: a.type, description: a.description, status: a.status, startedAt: a.startedAt }))
      })
    }
    if (hook.agentId) return
    if (hook.transcriptPath) e.transcriptPath = hook.transcriptPath
    if (hook.turn) this.feedTurn(e, hook.turn)
    if (hook.event === 'Stop') {
      this.feedTurn(e, { type: 'stop' })
      this.scheduleTurnReread(e)
    }
    else if (hook.event === 'StopFailure' && !hook.turn) {
      this.feedTurn(e, { type: 'failure', failure: { kind: 'api', text: 'unknown', detail: null } })
    } else if (activity === 'needs-input' && e.turn.digest.phase !== 'needs-input') {
      // Sin responder en la app (Grok): el permiso es lo último que pidió el principal.
      const inApp = PROVIDER_INFO[e.turn.digest.provider].capabilities.turn.includes('answerInApp')
      this.feedTurn(e, { type: 'needs-input', permission: inApp ? null : e.turn.digest.current })
    }
  }

  /** `agent:turn` de un agente mirado: como mucho uno cada `TURN_EMIT_MS`, sin perder el último. */
  private scheduleTurnEmit(e: AgentEntry): void {
    const emit = this.deps.emitTurn
    if (!emit || e.turnTimer || this.agents.get(e.record.id) !== e) return
    const send = (): void => {
      e.lastTurnEmit = Date.now()
      if (!this.turnWatched(e) || e.turn.digest.rev === e.turnEmittedRev) return
      e.turnEmittedRev = e.turn.digest.rev
      emit({ agentId: e.record.id, digest: e.turn.digest })
    }
    const wait = e.lastTurnEmit + TURN_EMIT_MS - Date.now()
    if (wait <= 0) return send()
    e.turnTimer = setTimeout(() => {
      e.turnTimer = null
      if (this.agents.get(e.record.id) === e) send()
    }, wait)
  }

  private stopTurnEmit(e: AgentEntry): void {
    if (e.turnTimer) clearTimeout(e.turnTimer)
    e.turnTimer = null
  }

  /** `agent:turn-timeline`: la línea de tiempo del turno, leída bajo demanda. */
  /**
   * `agent:turn-timeline`: lee bajo demanda el transcript de Claude o la sesión de Grok (solo lo nuevo tras la primera
   * vez). Sin archivo que leer o si falla, `source: 'hooks'` vacío (la ficha se queda con el digest). Con el digest vacío
   * (anfitrión reiniciado o agente reanudado), lo rehace con el turno leído.
   */
  async turnTimeline(id: string, request: TurnTimelineRequest): Promise<TurnTimeline> {
    const e = this.require(id)
    const slot = this.turnReaderSlot(e)
    const digest = e.turn.digest
    const promptId = digest.turn > 0 ? digest.promptId : null
    if (!slot.reader) slot.reader = await this.openTurnReader(e)
    const reader = slot.reader
    if (!reader || this.agents.get(id) !== e) return hooksTimeline(id, promptId)
    try {
      if (digest.turn === 0) await this.rebuildFromFile(e, reader)
      return await reader.timeline(id, e.turn.digest.turn > 0 ? e.turn.digest.promptId : null, request)
    } catch {
      console.error(`[turn] No se pudo leer la línea de tiempo de ${id}`)
      slot.reader = null
      return hooksTimeline(id, promptId)
    }
  }

  /** El lector de «Más» del agente; cada petición alarga su vida `TURN_READER_IDLE_MS`. */
  private turnReaderSlot(e: AgentEntry): NonNullable<AgentEntry['turnReader']> {
    const slot = e.turnReader ?? { reader: null, idle: null, reread: null }
    e.turnReader = slot
    if (slot.idle) clearTimeout(slot.idle)
    slot.idle = setTimeout(() => this.releaseTurnReader(e), TURN_READER_IDLE_MS)
    slot.idle.unref?.()
    return slot
  }

  private releaseTurnReader(e: AgentEntry): void {
    const slot = e.turnReader
    if (!slot) return
    if (slot.idle) clearTimeout(slot.idle)
    if (slot.reread) clearTimeout(slot.reread)
    e.turnReader = null
  }

  private async openTurnReader(e: AgentEntry): Promise<TurnFileReader | null> {
    let adapter: ProviderAdapter
    try {
      adapter = this.adapterOf(e.record)
    } catch {
      return null
    }
    if (!adapter.turnReader || !e.env) return null
    try {
      return await adapter.turnReader({
        env: e.env,
        sessionId: e.runtime.sessionId,
        transcriptPath: e.transcriptPath,
        cwd: e.record.worktree?.path ?? e.record.projectPath,
        platform: this.deps.platform
      })
    } catch {
      return null
    }
  }

  /** Digest vacío: se rehace con el último turno del archivo (marcado `partial` si no se llegó a su prompt). */
  private async rebuildFromFile(e: AgentEntry, reader: TurnFileReader): Promise<void> {
    const segments = await reader.segments(null, false)
    const last = segments[segments.length - 1]
    if (!last || e.turn.digest.turn > 0) return
    const rebuilt = rebuildTurn(last, this.turnContext(e), 1)
    // Un turno sin acabar en el archivo y el agente en reposo: se dio por terminado sin que lo viéramos.
    const activity = e.runtime.activity
    if (OPEN_TURN_PHASES.has(rebuilt.digest.phase) && activity !== 'working' && activity !== 'needs-input') {
      rebuilt.digest = { ...rebuilt.digest, phase: 'done', current: null }
    }
    e.turn = { ...rebuilt, tokensNow: null, tokensAtStart: null }
    if (this.turnWatched(e)) this.scheduleTurnEmit(e)
  }

  /**
   * El transcript puede ir por detrás del hook `Stop`: con «Más» abierto, un `agent:turn` con `rev` nuevo a los
   * `TURN_REREAD_MS` hace que el visor vuelva a pedir la línea de tiempo.
   */
  private scheduleTurnReread(e: AgentEntry): void {
    const slot = e.turnReader
    if (!slot?.reader || !this.turnWatched(e)) return
    if (slot.reread) clearTimeout(slot.reread)
    slot.reread = setTimeout(() => {
      slot.reread = null
      if (this.agents.get(e.record.id) !== e) return
      e.turn = { ...e.turn, digest: { ...e.turn.digest, rev: e.turn.digest.rev + 1 } }
      this.scheduleTurnEmit(e)
    }, TURN_REREAD_MS)
    slot.reread.unref?.()
  }

  /** Parte estimada del límite de 5 h (ver `stats/limitShare.ts`). */
  setLimitShare(id: string, percent: number | null): void {
    const e = this.agents.get(id)
    if (!e || e.runtime.limitSharePercent === percent) return
    e.runtime.limitSharePercent = percent
    this.deps.emitUpdate(this.info(e))
  }

  /** Cambios de subagentes: como mucho un `agentUpdate` cada `subagentEmitMs`, sin perder el último estado. */
  private scheduleSubagentEmit(e: AgentEntry): void {
    if (e.subagentTimer || this.agents.get(e.record.id) !== e) return
    const wait = e.lastSubagentEmit + this.opts.subagentEmitMs - Date.now()
    if (wait <= 0) {
      e.lastSubagentEmit = Date.now()
      this.deps.emitUpdate(this.info(e))
      return
    }
    e.subagentTimer = setTimeout(() => {
      e.subagentTimer = null
      if (this.agents.get(e.record.id) !== e) return
      e.lastSubagentEmit = Date.now()
      this.deps.emitUpdate(this.info(e))
    }, wait)
  }

  private stopSubagentEmit(e: AgentEntry): void {
    if (e.subagentTimer) clearTimeout(e.subagentTimer)
    e.subagentTimer = null
  }

  /**
   * Aplica los datos de la status line (modelo, % de contexto y coste). El coste solo no emite: la
   * interfaz no lo muestra (el reparto de 5 h lo recibe aparte, en el router) y cambia en casi cada línea.
   */
  applyStatus(id: string, status: AgentStatusUpdate): void {
    const e = this.agents.get(id)
    if (!e || !this.acceptsTelemetry(e)) return
    let changed = this.updateSessionId(e, status.sessionId)
    const r = e.runtime
    if (status.model !== undefined && status.model !== r.model) {
      r.model = status.model
      changed = true
    }
    if (status.contextPercent !== undefined && status.contextPercent !== r.contextPercent) {
      r.contextPercent = status.contextPercent
      changed = true
    }
    if (status.effort !== undefined && status.effort !== r.effort) {
      r.effort = status.effort
      changed = true
    }
    if (status.costUsd !== undefined) r.costUsd = status.costUsd
    if (changed) this.deps.emitUpdate(this.info(e))
  }

  /** Tokens leídos del transcript (null = ocultar). */
  setTokens(id: string, tokens: TokenUsage | null): void {
    const e = this.agents.get(id)
    if (!e) return
    e.runtime.tokens = tokens ? { ...tokens } : null
    // Los del turno salen de restar los del principio (sin `cache_read`: lo nuevo que entra y lo que sale).
    if (tokens) this.feedTurn(e, { type: 'tokens', total: { input: tokens.input + tokens.cacheCreation, output: tokens.output } })
    this.deps.emitUpdate(this.info(e))
  }

  private acceptsTelemetry(e: AgentEntry): boolean {
    return e.runtime.status === 'running' || e.runtime.status === 'closing'
  }

  /** Tras `/clear` Claude Code cambia de `session_id` en el mismo proceso: se guarda para reanudar. */
  private updateSessionId(e: AgentEntry, sessionId: string | null): boolean {
    if (!sessionId || sessionId === e.runtime.sessionId) return false
    e.runtime.sessionId = sessionId
    if ((e.record.currentSessionId ?? e.record.id) !== sessionId) {
      e.record.currentSessionId = sessionId
      this.deps.persist(e.record)
    }
    return true
  }

  /** Respaldo de `waiting` sin `background_tasks` (Claude Code antiguo): subagentes en marcha del tracker. */
  private runningSubagentTasks(e: AgentEntry): AgentBackgroundTask[] {
    return e.subagents
      .list()
      .filter((s) => s.status === 'running')
      .slice(0, MAX_BACKGROUND_TASKS)
      .map((s) => ({ type: 'subagent', description: s.description ? truncate(s.description, MAX_TASK_DESCRIPTION) : null }))
  }

  /** true si cambió la actividad visible o lo que espera (`runtime.waiting`). */
  private setActivity(e: AgentEntry, state: ActivityState): boolean {
    e.activityState = state
    const waitingChanged = !sameWaiting(e.runtime.waiting, state.waiting)
    if (waitingChanged) e.runtime.waiting = state.waiting
    if (state.activity === e.runtime.activity) return waitingChanged
    const nowIso = this.now().toISOString()
    e.runtime.activity = state.activity
    e.runtime.activitySince = nowIso
    const span = nextWorkSpan(e.runtime, state.activity, nowIso)
    e.runtime.workStartedAt = span.workStartedAt
    e.runtime.workEndedAt = span.workEndedAt
    return true
  }

  private alert(e: AgentEntry, kind: AgentAlert['kind']): void {
    try {
      this.deps.emitAlert?.({ agentId: e.record.id, kind })
    } catch (error) {
      console.error('[agents] Error al emitir un aviso:', error)
    }
  }

  /**
   * Salida limpia: dos Ctrl+C separados, espera hasta `closeTimeoutMs` y, si sigue vivo, `pty.kill()`.
   * Termina como `closed` aunque el código no sea 0. Nunca borra el worktree.
   */
  close(id: string): Promise<AgentInfo> {
    const e = this.require(id)
    if (e.closing) return e.closing
    if (e.runtime.status !== 'running' || !e.pty) return Promise.resolve(this.info(e))
    e.closedByUs = true
    this.setStatus(e, 'closing')
    e.interrupts?.stop()
    e.closing = this.doClose(e).finally(() => {
      e.closing = null
    })
    return e.closing
  }

  /**
   * Cierra todos los vivos. Con `endedWithApp` (cierre de la app) antes se marca en sus registros,
   * que se guardan con el resto, para avisar al volver a abrir.
   */
  closeAll(options: { endedWithApp?: boolean } = {}): Promise<AgentInfo[]> {
    const live = this.liveAgents()
    if (options.endedWithApp) {
      for (const record of live) {
        if (record.endedWithApp) continue
        record.endedWithApp = true
        this.deps.persist(record)
      }
    }
    return Promise.all(live.map((r) => this.close(r.id)))
  }

  private async doClose(e: AgentEntry): Promise<AgentInfo> {
    const pty = e.pty
    const pid = e.runtime.pid
    const ops = this.deps.platform === 'win32' ? (this.deps.processOps ?? null) : null
    const label = `«${e.record.title}» (PID ${pid ?? '?'})`

    let snapshot: ProcInfo[] = []
    if (ops && pid) {
      try {
        snapshot = await snapshotTree(ops, pid)
      } catch (error) {
        console.warn(`[orphans] ${label}: no se pudo tomar la foto de procesos:`, error)
      }
    }

    if (pty && this.isAlive(e)) {
      pty.write('\x03')
      await this.raceExit(e, this.opts.ctrlCGapMs)
      if (this.isAlive(e)) pty.write('\x03')
    }
    const exitedClean = await this.raceExit(e, this.opts.closeTimeoutMs)
    if (!exitedClean && pty) {
      console.info(`[agents] ${label}: no salió en ${this.opts.closeTimeoutMs} ms; pty.kill().`)
      try {
        pty.kill()
      } catch (error) {
        console.warn(`[agents] ${label}: pty.kill() falló:`, error)
      }
      if (!(await this.raceExit(e, this.opts.killGraceMs))) {
        // Sin evento exit: se da por cerrado igualmente.
        this.onExit(e, null)
      }
    }

    if (ops && snapshot.length > 0) {
      try {
        await reapSurvivors(ops, snapshot, label)
      } catch (error) {
        console.warn(`[orphans] ${label}: no se pudo comprobar los huérfanos:`, error)
      }
    }
    return this.info(e)
  }

  private isAlive(e: AgentEntry): boolean {
    return e.pty !== null
  }

  /** true si el proceso salió antes de `ms`. */
  private async raceExit(e: AgentEntry, ms: number): Promise<boolean> {
    if (!this.isAlive(e)) return true
    let timer: NodeJS.Timeout | null = null
    const timeout = new Promise<false>((r) => {
      timer = setTimeout(() => r(false), ms)
    })
    const result = await Promise.race([e.exited.then(() => true as const), timeout])
    if (timer) clearTimeout(timer)
    return result
  }

  /**
   * Primera tarea por pegar: cuando la terminal lleva `pasteQuietMs` sin sacar nada (la CLI ya pintó su prompt) o, como
   * mucho, a los `pasteDeadlineMs`. Cada salida nueva vuelve a esperar.
   */
  private armPaste(e: AgentEntry): void {
    const p = e.pendingPaste
    if (!p) return
    if (p.quiet) clearTimeout(p.quiet)
    p.quiet = setTimeout(() => this.firePaste(e), this.opts.pasteQuietMs)
    p.deadline ??= setTimeout(() => this.firePaste(e), this.opts.pasteDeadlineMs)
  }

  private cancelPaste(e: AgentEntry): void {
    const p = e.pendingPaste
    if (!p) return
    if (p.quiet) clearTimeout(p.quiet)
    if (p.deadline) clearTimeout(p.deadline)
    e.pendingPaste = null
  }

  /** Pega la tarea de una sola escritura (sin que se mezcle nada en medio) y, tras una pausa, Enter. */
  private firePaste(e: AgentEntry): void {
    const p = e.pendingPaste
    this.cancelPaste(e)
    if (!p || !e.pty || e.runtime.status !== 'running') return
    e.pty.write(initialPromptPaste(p.text))
    setTimeout(() => {
      if (e.pty && e.runtime.status === 'running') e.pty.write('\r')
    }, this.opts.pasteEnterMs)
    this.awaitStart(e)
  }

  private onData(e: AgentEntry, data: string): void {
    if (e.missingTail !== null) this.checkMissing(e, data)
    if (e.pendingPaste) this.armPaste(e)
    e.pending += data
    if (!e.batchTimer) {
      const wait = batchDelay(e.lastFlushAt, Date.now(), this.opts.batchMs, this.opts.quietBatchMs)
      e.batchTimer = setTimeout(() => this.flush(e), wait)
    }
  }

  /** Reanudación: «No conversation found» en los primeros `resumeCheckMs`. */
  private checkMissing(e: AgentEntry, data: string): void {
    const tail = ((e.missingTail ?? '') + data).slice(-MISSING_TAIL_CHARS)
    const missing = isConversationMissing(tail)
    if (!missing && !isSessionInBackground(tail)) {
      e.missingTail = tail
      return
    }
    // Solo se anota: la propia conversación puede contener la frase y la TUI la repinta al reanudar.
    // Decide la salida (ver `onExit`); mientras siga vivo no hay error.
    this.stopMissingCheck(e)
    if (missing) e.conversationMissing = true
    else e.sessionInBackground = true
  }

  private stopMissingCheck(e: AgentEntry): void {
    if (e.missingTimer) clearTimeout(e.missingTimer)
    e.missingTimer = null
    e.missingTail = null
  }

  private flush(e: AgentEntry): void {
    if (e.batchTimer) {
      clearTimeout(e.batchTimer)
      e.batchTimer = null
    }
    if (e.pending === '') return
    const data = e.pending
    e.pending = ''
    e.lastFlushAt = Date.now()
    const seq = e.buffer.append(data)
    this.deps.emitData({ id: e.record.id, data, seq })
  }

  private onExit(e: AgentEntry, exitCode: number | null): void {
    if (!e.pty) return
    this.flush(e)
    e.pty = null
    this.stopWorktreeWatch(e)
    this.stopMissingCheck(e)
    e.interrupts?.stop()
    this.cancelPaste(e)
    // El estado final (con los subagentes interrumpidos) sale en el agentUpdate de setStatus.
    e.subagents.interruptRunning()
    this.stopSubagentEmit(e)
    e.requests.releaseAll()
    this.dropLinks(e)
    this.syncRequest(e)
    e.runtime.exitCode = exitCode
    this.stopTurnEmit(e)
    const { state, alert } = nextActivity(e.activityState, { type: 'exit', exitCode, closedByUs: e.closedByUs })
    this.setActivity(e, state)
    const early = !e.closedByUs && e.resumeDeadline !== null && Date.now() <= e.resumeDeadline
    const missing = e.conversationMissing && early
    const inBackground = e.sessionInBackground && early
    // Cerrado a mitad de un encargo (por nosotros o con 0): el turno queda interrumpido.
    if (isTurnOpen(e.turn) && (e.closedByUs || exitCode === 0)) this.feedTurn(e, { type: 'interrupted' })
    if (missing) {
      // Vio el aviso y salió enseguida sin que lo cerráramos: no se pudo reanudar (aunque saliera con 0).
      e.runtime.errorMessage = CONVERSATION_MISSING_MESSAGE
      this.setStatus(e, 'error')
    } else if (inBackground) {
      e.runtime.errorMessage = sessionInBackgroundMessage(e.resumedSessionId ?? e.record.id)
      this.setStatus(e, 'error')
    } else if (e.closedByUs || exitCode === 0) {
      e.runtime.errorMessage = null
      this.setStatus(e, 'closed')
    } else {
      e.runtime.errorMessage = `claude terminó con código ${exitCode ?? 'desconocido'}.`
      this.feedTurn(e, { type: 'failure', failure: { kind: 'process', text: e.runtime.errorMessage, detail: null } })
      this.setStatus(e, 'error')
    }
    if (alert) this.alert(e, alert)
    e.resolveExited()
  }

  private setStatus(e: AgentEntry, status: AgentRuntimeState['status']): void {
    e.runtime.status = status
    e.record.lastStatus = status
    this.deps.persist(e.record)
    this.deps.emitUpdate(this.info(e))
  }

  /**
   * La CLI crea el worktree después del diálogo de confianza: se sondea hasta que aparece. Los de Claude están en la
   * ruta prevista y salen en su rama; los de fuera del repo (Grok) se buscan con su adaptador (la ruta real se guarda)
   * y salen con HEAD desacoplado (sin rama).
   */
  private watchWorktree(e: AgentEntry, worktree: AgentWorktree, env: Env): void {
    let external: ProviderWorktrees | null = null
    try {
      external = this.adapterOf(e.record).worktrees ?? null
    } catch {
      return
    }
    const tick = async (): Promise<void> => {
      e.worktreeTimer = null
      if (!e.pty) return
      const again = (): void => {
        if (e.pty) e.worktreeTimer = setTimeout(() => void tick(), this.opts.worktreePollMs)
      }
      const path = external
        ? await external.locate(env, e.record.projectPath, worktree.slug, env).catch(() => null)
        : (await this.deps.pathExists(worktree.path).catch(() => false))
          ? worktree.path
          : null
      if (!e.pty) return
      if (!path) return again()
      const branch = await this.deps.currentBranch(path).catch(() => null)
      if (!e.pty) return
      // La carpeta existe pero git aún no ha terminado el checkout: se vuelve a mirar.
      if (!branch || (branch === 'HEAD' && !external)) return again()
      const nextBranch = branch === 'HEAD' ? null : branch
      const current = e.record.worktree
      const moved = current !== null && current.path !== path
      if (moved && current) e.record.worktree = { ...current, path }
      if (moved || nextBranch !== e.record.branch) {
        e.record.branch = nextBranch
        this.deps.persist(e.record)
        this.deps.emitUpdate(this.info(e))
      }
    }
    e.worktreeTimer = setTimeout(() => void tick(), this.opts.worktreePollMs)
  }

  private stopWorktreeWatch(e: AgentEntry): void {
    if (e.worktreeTimer) clearTimeout(e.worktreeTimer)
    e.worktreeTimer = null
  }

  private require(id: string): AgentEntry {
    const e = this.agents.get(id)
    if (!e) throw new Error('Ese agente no existe en esta sesión.')
    return e
  }

  private info(e: AgentEntry): AgentInfo {
    // Una petición de crear abierta: te necesita, aunque su turno ya acabara (la llamada devolvió `pending`).
    const spawn = e.spawns[0]?.request ?? null
    const asking = spawn !== null && e.runtime.activity !== 'needs-input' && e.runtime.status === 'running'
    return {
      record: structuredClone(e.record),
      runtime: {
        ...e.runtime,
        ...(asking ? { activity: 'needs-input' as const, activitySince: spawn.createdAt } : {}),
        tokens: e.runtime.tokens ? { ...e.runtime.tokens } : null,
        waiting: e.runtime.waiting ? structuredClone(e.runtime.waiting) : null,
        request: e.runtime.request ? structuredClone(e.runtime.request) : null,
        // El digest no se muta nunca (el reductor crea uno nuevo): se comparte sin copiar.
        turn: e.turn.digest.turn > 0 ? e.turn.digest : null,
        subagents: e.subagents.list()
      }
    }
  }
}
