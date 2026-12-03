// Máquina de estados de la actividad de un agente (hooks de Claude Code → color). Función pura.

import type { AgentActivity, AgentAlertKind } from '@shared/types'

/** Eventos de hook que pedimos en `--settings` (sin `SessionStart`: no admite `http`). */
export const HOOK_EVENTS = [
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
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
  'SubagentStart',
  'SubagentStop'
])

const SUBAGENT_EVENTS = new Set<HookEventName>(['SubagentStart', 'SubagentStop'])

/** Estados de reposo: de ellos solo sale el agente principal (prompt o herramienta propia). */
const REST_ACTIVITIES = new Set<AgentActivity>(['idle', 'done', 'failed'])

/** Origen de un evento: `main` (agente principal) o el `agent_id` del subagente. */
export const MAIN_ORIGIN = 'main'

export interface ActivityState {
  activity: AgentActivity
  /** Quién pidió la entrada pendiente (solo con `needs-input`). */
  needsInputOrigin: string | null
}

export const INITIAL_ACTIVITY: ActivityState = { activity: 'idle', needsInputOrigin: null }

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
    }
  | { type: 'exit'; exitCode: number | null; closedByUs: boolean }

export interface ActivityResult {
  state: ActivityState
  /** Aviso a emitir: solo al entrar en un estado. */
  alert: AgentAlertKind | null
}

function enter(prev: ActivityState, activity: AgentActivity, origin: string | null = null): ActivityResult {
  const state: ActivityState = { activity, needsInputOrigin: activity === 'needs-input' ? origin : null }
  if (prev.activity === activity) {
    // Ya estaba: sin aviso. En needs-input se conserva quién lo pidió primero.
    return { state: activity === 'needs-input' ? prev : state, alert: null }
  }
  const alert: AgentAlertKind | null =
    activity === 'needs-input' ? 'attention' : activity === 'done' ? 'done' : activity === 'failed' ? 'error' : null
  return { state, alert }
}

const unchanged = (prev: ActivityState): ActivityResult => ({ state: prev, alert: null })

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
 * - Stop → done (`done`); StopFailure o salida con código ≠ 0 no pedida → failed (`error`);
 * - SessionEnd por `/clear` → idle.
 * Regla anti-falsos azules: un evento de trabajo de otro origen (p. ej. un subagente en segundo plano)
 * no saca de needs-input.
 */
export function nextActivity(prev: ActivityState, input: ActivityInput): ActivityResult {
  if (input.type === 'exit') {
    if (input.closedByUs || input.exitCode === 0) return unchanged(prev)
    return enter(prev, 'failed')
  }

  const origin = input.agentId ? input.agentId : MAIN_ORIGIN

  if (needsInput(input)) return enter(prev, 'needs-input', origin)

  switch (input.event) {
    case 'Stop':
      return enter(prev, 'done')
    case 'StopFailure':
      return enter(prev, 'failed')
    case 'SessionEnd':
      return input.reason === 'clear' ? enter(prev, 'idle') : unchanged(prev)
    case 'Notification':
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
