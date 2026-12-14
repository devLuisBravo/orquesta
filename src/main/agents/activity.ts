// Máquina de estados de la actividad de un agente (hooks de Claude Code → color). Función pura.

import type { AgentActivity, AgentAlertKind, AgentBackgroundTask, AgentWaiting } from '@shared/types'

/** Eventos de hook que pedimos en `--settings` (sin `SessionStart`: no admite `http`). */
export const HOOK_EVENTS = [
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  // La herramienta falló (en `Bash`, «Exit code N» en `error`). Comprobado que llega por `http` (CLI 2.1.346).
  'PostToolUseFailure',
  'PermissionRequest',
  'SubagentStart',
  'SubagentStop',
  'Notification',
  'Stop',
  'StopFailure',
  'SessionEnd'
] as const
export type HookEventName = (typeof HOOK_EVENTS)[number]

export function isHookEventName(value: string): value is HookEventName {
  return (HOOK_EVENTS as readonly string[]).includes(value)
}

/** Tipos de `Notification` que significan "te necesita". */
const NEEDS_INPUT_NOTIFICATIONS = new Set([
  'permission_prompt',
  'elicitation_dialog',
  'elicitation_url_dialog',
  'agent_needs_input'
])

/** Herramientas que, en `PreToolUse`, esperan una respuesta tuya. */
const NEEDS_INPUT_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])

const WORKING_EVENTS = new Set<HookEventName>([
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'SubagentStart',
  'SubagentStop'
])

const SUBAGENT_EVENTS = new Set<HookEventName>(['SubagentStart', 'SubagentStop'])

/**
 * Estados de reposo: de ellos solo sale el agente principal (prompt o herramienta propia). `waiting`
 * también: un subagente en segundo plano que sigue trabajando no lo devuelve a azul.
 */
const REST_ACTIVITIES = new Set<AgentActivity>(['idle', 'done', 'failed', 'waiting'])

/** `Notification` que Claude Code manda ~60 s después de acabar si no tecleas y no queda ningún agente en segundo plano. */
export const IDLE_NOTIFICATION = 'idle_prompt'

/** Origen de un evento: `main` (agente principal) o el `agent_id` del subagente. */
export const MAIN_ORIGIN = 'main'

export interface ActivityState {
  activity: AgentActivity
  /** Quién pidió la entrada pendiente (solo con `needs-input`). */
  needsInputOrigin: string | null
  /** Hay un `/goal` activo (lo deducimos del prompt: ningún hook lo dice). */
  goalActive: boolean
  /** Qué espera (solo con `waiting`). */
  waiting: AgentWaiting | null
}

export const INITIAL_ACTIVITY: ActivityState = { activity: 'idle', needsInputOrigin: null, goalActive: false, waiting: null }

export type ActivityInput =
  | {
      type: 'hook'
      event: HookEventName
      /** `agent_id` del payload: presente si el evento ocurre dentro de un subagente. */
      agentId?: string | null
      notificationType?: string | null
      toolName?: string | null
      /** `reason` de `SessionEnd`. */
      reason?: string | null
      /** `prompt` de `UserPromptSubmit` (para `/goal`). */
      prompt?: string | null
      /** Tareas pendientes de `Stop`; null/omitido = el campo no vino (Claude Code antiguo). */
      backgroundTasks?: AgentBackgroundTask[] | null
      /** Nº de `session_crons` de `Stop`; null/omitido = no vino. */
      sessionCrons?: number | null
      /** Subagentes en marcha según el tracker: respaldo si `backgroundTasks` no vino. */
      runningSubagents?: AgentBackgroundTask[]
    }
  | { type: 'exit'; exitCode: number | null; closedByUs: boolean }
  /**
   * Claude cerró un `PermissionRequest` retenido antes de que respondiéramos y no queda ninguna otra petición:
   * se rechazó o se interrumpió en la terminal. No llegará `Stop` ni ningún otro hook.
   */
  | { type: 'interrupted' }
  /** El usuario respondió desde la app a la última petición abierta: la herramienta sigue (o Claude replantea). */
  | { type: 'answered' }

/** Intervalo del encargo en curso o del último (ver `AgentRuntimeState.workStartedAt`). */
export interface WorkSpan {
  workStartedAt: string | null
  workEndedAt: string | null
}

/**
 * Intervalo del encargo al entrar en `activity` (solo en cambios de actividad): `working` sin encargo
 * abierto empieza otro; `done`/`failed` lo cierran; `idle` (`/clear`) lo borra; `needs-input` y
 * `waiting` lo conservan. Devuelve el mismo objeto si no cambia.
 */
export function nextWorkSpan(span: WorkSpan, activity: AgentActivity, nowIso: string): WorkSpan {
  switch (activity) {
    case 'working':
      return span.workStartedAt === null || span.workEndedAt !== null ? { workStartedAt: nowIso, workEndedAt: null } : span
    case 'done':
    case 'failed':
      return span.workStartedAt === null || span.workEndedAt !== null ? span : { ...span, workEndedAt: nowIso }
    case 'idle':
      return span.workStartedAt === null && span.workEndedAt === null ? span : { workStartedAt: null, workEndedAt: null }
    default:
      return span
  }
}

export interface ActivityResult {
  state: ActivityState
  /** Aviso a emitir: solo al entrar en un estado. */
  alert: AgentAlertKind | null
}

/** Entra en `activity` (conserva `goalActive`). Entrar en `waiting` no avisa: volverá a trabajar solo. */
function enter(
  prev: ActivityState,
  activity: AgentActivity,
  origin: string | null = null,
  waiting: AgentWaiting | null = null
): ActivityResult {
  const state: ActivityState = {
    activity,
    needsInputOrigin: activity === 'needs-input' ? origin : null,
    goalActive: prev.goalActive,
    waiting: activity === 'waiting' ? waiting : null
  }
  if (prev.activity === activity) {
    // Ya estaba: sin aviso. En needs-input se conserva quién lo pidió primero.
    return { state: activity === 'needs-input' ? prev : state, alert: null }
  }
  const alert: AgentAlertKind | null =
    activity === 'needs-input' ? 'attention' : activity === 'done' ? 'done' : activity === 'failed' ? 'error' : null
  return { state, alert }
}

const unchanged = (prev: ActivityState): ActivityResult => ({ state: prev, alert: null })

const withGoal = (prev: ActivityState, goalActive: boolean): ActivityState =>
  prev.goalActive === goalActive ? prev : { ...prev, goalActive, waiting: prev.waiting ? { ...prev.waiting, goal: goalActive } : null }

/** Argumentos de `/goal` que lo borran (https://code.claude.com/docs/en/goal.md#clear-a-goal). */
const GOAL_CLEAR_ARGS = new Set(['clear', 'stop', 'off', 'reset', 'none', 'cancel'])
const GOAL_RE = /^\/goal(?:\s+([\s\S]*))?$/i
const CLEAR_RE = /^\/clear(?:\s|$)/i

/**
 * Efecto de un prompt sobre el goal: `/goal <condición>` lo activa; `/goal clear` (o un alias) y
 * `/clear` lo apagan; `/goal` a secas solo enseña el estado. null = no lo toca.
 */
export function goalChange(prompt: string | null | undefined): boolean | null {
  const text = prompt?.trim() ?? ''
  if (CLEAR_RE.test(text)) return false
  const m = GOAL_RE.exec(text)
  if (!m) return null
  const arg = (m[1] ?? '').trim()
  if (arg === '') return null
  return !GOAL_CLEAR_ARGS.has(arg.toLowerCase())
}

/** Qué deja pendiente un `Stop`. null si nada (→ done). Sin `background_tasks`, los subagentes del tracker. */
function stopWaiting(prev: ActivityState, input: Extract<ActivityInput, { type: 'hook' }>): AgentWaiting | null {
  const tasks = input.backgroundTasks ?? input.runningSubagents ?? []
  const crons = input.sessionCrons ?? 0
  if (tasks.length === 0 && crons === 0 && !prev.goalActive) return null
  return { tasks, crons, goal: prev.goalActive }
}

/** Igualdad por valor de dos `AgentWaiting` (para emitir solo si cambia). */
export function sameWaiting(a: AgentWaiting | null, b: AgentWaiting | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.crons === b.crons &&
    a.goal === b.goal &&
    a.tasks.length === b.tasks.length &&
    a.tasks.every((t, i) => t.type === b.tasks[i]?.type && t.description === b.tasks[i]?.description)
  )
}

function needsInput(input: Extract<ActivityInput, { type: 'hook' }>): boolean {
  switch (input.event) {
    case 'PermissionRequest':
      return true
    case 'Notification':
      return NEEDS_INPUT_NOTIFICATIONS.has(input.notificationType ?? '')
    case 'PreToolUse':
      return NEEDS_INPUT_TOOLS.has(input.toolName ?? '')
    default:
      return false
  }
}

/**
 * Siguiente actividad. Tabla del plan de la Fase 2:
 * - trabajo (prompt, herramientas, subagentes) → working;
 * - permiso, pregunta o plan pendiente → needs-input (aviso `attention`);
 * - Stop → waiting (sin aviso) si quedan tareas en segundo plano, crons o un `/goal`; si no, done (`done`);
 * - en waiting, `idle_prompt` → done (`done`), salvo con crons pendientes (seguro que vuelve);
 * - StopFailure o salida con código ≠ 0 no pedida → failed (`error`);
 * - SessionEnd por `/clear` → idle (y se apaga el goal);
 * - petición retenida cerrada por Claude (rechazo o Esc en la terminal) → idle; respondida en la app → working.
 * Regla anti-falsos azules: un evento de trabajo de otro origen (p. ej. un subagente en segundo plano)
 * no saca de needs-input ni de los estados de reposo (incluido waiting).
 */
export function nextActivity(prev: ActivityState, input: ActivityInput): ActivityResult {
  if (input.type === 'exit') {
    if (input.closedByUs || input.exitCode === 0) return unchanged(prev)
    return enter(prev, 'failed')
  }
  // Rechazo o Esc en la terminal: reposo sin aviso (lo hiciste tú). El goal se conserva.
  if (input.type === 'interrupted') {
    return prev.activity === 'needs-input' || prev.activity === 'working' ? enter(prev, 'idle') : unchanged(prev)
  }
  if (input.type === 'answered') return prev.activity === 'needs-input' ? enter(prev, 'working') : unchanged(prev)

  const origin = input.agentId ? input.agentId : MAIN_ORIGIN

  if (input.event === 'UserPromptSubmit' && origin === MAIN_ORIGIN) {
    const goal = goalChange(input.prompt)
    if (goal !== null) prev = withGoal(prev, goal)
  }

  if (needsInput(input)) return enter(prev, 'needs-input', origin)

  switch (input.event) {
    case 'Stop': {
      const waiting = stopWaiting(prev, input)
      return waiting ? enter(prev, 'waiting', null, waiting) : enter(prev, 'done')
    }
    case 'StopFailure':
      return enter(prev, 'failed')
    case 'SessionEnd':
      return input.reason === 'clear' ? enter(withGoal(prev, false), 'idle') : unchanged(prev)
    case 'Notification': {
      if (input.notificationType !== IDLE_NOTIFICATION) return unchanged(prev)
      // Lleva un rato sin hacer nada y sin agentes en segundo plano: el goal ya no corre.
      const next = withGoal(prev, false)
      if (next.activity !== 'waiting') return unchanged(next)
      // Los crons (`/loop`, `ScheduleWakeup`) no frenan `idle_prompt` y lo despertarán seguro.
      const crons = next.waiting?.crons ?? 0
      return crons > 0 ? unchanged(next) : enter(next, 'done')
    }
    case 'PermissionRequest':
      return unchanged(prev)
    default:
      break
  }

  if (!WORKING_EVENTS.has(input.event)) return unchanged(prev)
  if (prev.activity === 'needs-input') {
    return prev.needsInputOrigin === origin ? enter(prev, 'working') : unchanged(prev)
  }
  // Desde un estado de reposo solo el principal reabre el trabajo. Tras `Stop`, Claude Code sigue
  // ejecutando subagentes internos (títulos, resúmenes…) que mandan SubagentStop sin SubagentStart:
  // no deben devolver el agente a azul.
  if (REST_ACTIVITIES.has(prev.activity) && (origin !== MAIN_ORIGIN || SUBAGENT_EVENTS.has(input.event))) {
    return unchanged(prev)
  }
  return enter(prev, 'working')
}
