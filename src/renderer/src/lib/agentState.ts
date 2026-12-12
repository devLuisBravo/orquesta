import type { AgentRuntimeState, AgentWaiting } from '@shared/types'
import { agentKey } from './machineKey'

/**
 * Estado que se pinta: combina el del proceso y la actividad de los hooks.
 * Un proceso cerrado o cerrándose va apagado; uno en error, rojo. Si está vivo, manda la actividad.
 */
export type VisibleState =
  | 'idle'
  | 'working'
  | 'waiting'
  | 'needs-input'
  | 'done'
  /** Terminado y ya visto por el usuario: gris, menos urgente que trabajando. */
  | 'seen'
  | 'failed'
  | 'closing'
  | 'closed'

/**
 * Tono de un estado: el color del punto y de la palabra (clases `tone-*` de `styles.css`). Cerrándose y cerrado
 * comparten el apagado.
 */
export type StateTone = 'needs' | 'error' | 'done' | 'work' | 'wait' | 'seen' | 'idle' | 'closed'

export interface VisibleStateStyle {
  /** La palabra del estado, con mayúscula: la misma en tarjetas, cabeceras de panel, vista Agentes y minimodal. */
  label: string
  tone: StateTone
  /** Clases del punto: fondo (relleno) o borde (aro: «esperando», hueco azul; cerrado, gris). */
  dot: string
  /** Color del texto de la etiqueta. */
  text: string
  /**
   * Color del contorno (variable CSS) de tarjetas, paneles y minimodal: solo lo que te quiere decir algo (te
   * necesita, error y listo). null: borde neutro.
   */
  outline: string | null
}

/**
 * Vocabulario único de los estados: punto + palabra. Te necesita (naranja), Error (rojo), Listo (verde: terminó
 * y aún no lo has mirado), Trabajando (azul), Visto (gris: terminó y ya lo miraste). Los que no son ninguno de
 * esos conservan su nombre: Esperando (azul hueco: volverá a trabajar solo), En espera (gris: nuevo o tras
 * `/clear`), Cerrando… y Cerrado (aro gris, como los dormidos).
 */
export const STATE_STYLE: Record<VisibleState, VisibleStateStyle> = {
  'needs-input': {
    label: 'Te necesita',
    tone: 'needs',
    dot: 'bg-status-needs-input',
    text: 'text-status-needs-input',
    outline: 'var(--color-status-needs-input)'
  },
  failed: {
    label: 'Error',
    tone: 'error',
    dot: 'bg-status-error',
    text: 'text-status-error',
    outline: 'var(--color-status-error)'
  },
  done: { label: 'Listo', tone: 'done', dot: 'bg-status-done', text: 'text-status-done', outline: 'var(--color-status-done)' },
  working: { label: 'Trabajando', tone: 'work', dot: 'bg-status-working', text: 'text-status-working', outline: null },
  // Hueco: terminó su turno pero volverá a trabajar solo (tareas en segundo plano, programadas o /goal).
  waiting: {
    label: 'Esperando',
    tone: 'wait',
    dot: 'border-[1.5px] border-status-working',
    text: 'text-status-working',
    outline: null
  },
  seen: { label: 'Visto', tone: 'seen', dot: 'bg-status-idle', text: 'text-muted', outline: null },
  idle: { label: 'En espera', tone: 'idle', dot: 'bg-status-idle', text: 'text-muted', outline: null },
  closing: { label: 'Cerrando…', tone: 'closed', dot: 'bg-status-closing', text: 'text-dim', outline: null },
  closed: { label: 'Cerrado', tone: 'closed', dot: 'border-[1.5px] border-status-idle', text: 'text-dim', outline: null }
}

/** Dormido (en la lista de dormidos): aro gris, como un cerrado. */
export const DORMANT_STYLE = { label: 'Dormido', dot: 'border-[1.5px] border-status-idle' } as const

type RuntimeLike = Pick<AgentRuntimeState, 'status' | 'activity'>

export function visibleState(runtime: RuntimeLike): VisibleState {
  switch (runtime.status) {
    case 'closed':
      return 'closed'
    case 'closing':
      return 'closing'
    case 'error':
      return 'failed'
    case 'running':
      return runtime.activity
  }
}

/**
 * Terminados ya vistos: clave del agente (`agentKey`) → `activitySince` del `done` que se vio. Cada terminado nuevo trae
 * otro `activitySince` y vuelve a estar sin ver. Solo en memoria.
 */
export type SeenDone = Readonly<Record<string, string>>

interface AgentLike {
  machineId: string
  record: { id: string }
  runtime: RuntimeLike & Pick<AgentRuntimeState, 'activitySince'>
}

/** Como `visibleState`, pero un terminado que el usuario ya vio pasa a `seen`. */
export function displayState(agent: AgentLike, seenDone: SeenDone): VisibleState {
  return seenState(agent.runtime, seenDone[agentKey(agent)])
}

/** `displayState` con el `activitySince` visto de ese agente (para leer del store solo lo suyo). */
export function seenState(
  runtime: RuntimeLike & Pick<AgentRuntimeState, 'activitySince'>,
  seenSince: string | undefined
): VisibleState {
  const state = visibleState(runtime)
  return state === 'done' && seenSince === runtime.activitySince ? 'seen' : state
}

/** Marca como visto el terminado actual del agente; el mismo objeto si no cambia nada. */
export function markSeen(seenDone: SeenDone, agent: AgentLike | undefined): SeenDone {
  if (!agent || visibleState(agent.runtime) !== 'done') return seenDone
  const id = agentKey(agent)
  const since = agent.runtime.activitySince
  return seenDone[id] === since ? seenDone : { ...seenDone, [id]: since }
}

interface FocusSnapshot {
  /** Clave del agente del panel con foco. */
  activeAgentId: string | null
  agents: readonly AgentLike[]
}

/**
 * Tras un cambio: el agente del panel con foco cuenta como visto si acaba de recibir el foco, o si acaba
 * de terminar con la ventana enfocada. Si termina en segundo plano o en otro panel, queda sin ver.
 */
export function seenAfterChange(
  seenDone: SeenDone,
  prev: FocusSnapshot,
  next: FocusSnapshot,
  windowFocused: boolean
): SeenDone {
  const id = next.activeAgentId
  if (!id || (id === prev.activeAgentId && next.agents === prev.agents)) return seenDone
  const agent = next.agents.find((a) => agentKey(a) === id)
  if (!agent || visibleState(agent.runtime) !== 'done') return seenDone
  if (id === prev.activeAgentId) {
    if (!windowFocused) return seenDone
    const before = prev.agents.find((a) => agentKey(a) === id)
    const justDone =
      !before || visibleState(before.runtime) !== 'done' || before.runtime.activitySince !== agent.runtime.activitySince
    if (!justDone) return seenDone
  }
  return markSeen(seenDone, agent)
}

/**
 * Urgencia para el punto del proyecto: naranja > rojo > verde (sin ver) > azul > azul hueco > gris (visto) >
 * gris (en espera) > apagado.
 */
const URGENCY: Record<VisibleState, number> = {
  'needs-input': 7,
  failed: 6,
  done: 5,
  working: 4,
  waiting: 3,
  seen: 2,
  idle: 1,
  closing: 0,
  closed: 0
}

/** El estado más urgente de un grupo; null si no hay ninguno encendido (todos cerrados o vacío). */
export function mostUrgentState(states: Iterable<VisibleState>): VisibleState | null {
  let best: VisibleState | null = null
  for (const state of states) {
    if (URGENCY[state] === 0) continue
    if (best === null || URGENCY[state] > URGENCY[best]) best = state
  }
  return best
}

/** "4m", "1h 05m", "<1m". `since` es ISO; si no se puede leer, null. */
export function formatElapsed(since: string, now: number): string | null {
  const start = Date.parse(since)
  if (Number.isNaN(start)) return null
  const minutes = Math.floor(Math.max(0, now - start) / 60_000)
  if (minutes < 1) return '<1m'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
}

const TASK_NOUNS: Record<string, [singular: string, plural: string]> = {
  subagent: ['subagente', 'subagentes'],
  shell: ['comando', 'comandos'],
  monitor: ['monitor', 'monitores'],
  workflow: ['flujo', 'flujos'],
  teammate: ['compañero', 'compañeros']
}

function countOf(n: number, [singular, plural]: [string, string]): string {
  return `${n} ${n === 1 ? singular : plural}`
}

/**
 * Qué espera un agente en `waiting`, corto: «2 subagentes», «1 comando», «3 tareas» (tipos mezclados o
 * desconocidos), «programado», «objetivo»; varias cosas, separadas por comas. null si no hay nada.
 */
export function waitingDetail(waiting: AgentWaiting | null | undefined): string | null {
  if (!waiting) return null
  const parts: string[] = []
  const { tasks } = waiting
  if (tasks.length > 0) {
    const types = new Set(tasks.map((t) => t.type))
    const noun = types.size === 1 ? TASK_NOUNS[tasks[0].type] : undefined
    parts.push(countOf(tasks.length, noun ?? ['tarea', 'tareas']))
  }
  if (waiting.crons > 0) parts.push('programado')
  if (waiting.goal) parts.push('objetivo')
  return parts.length > 0 ? parts.join(', ') : null
}

type WorkRuntime = Pick<AgentRuntimeState, 'workStartedAt' | 'workEndedAt'>

/**
 * Duración del encargo: lo que lleva si sigue en curso; lo que tardó si terminó. null sin encargo o con
 * fechas ilegibles.
 */
export function workTime(runtime: Partial<WorkRuntime>, now: number): string | null {
  const { workStartedAt, workEndedAt } = runtime
  if (!workStartedAt) return null
  if (!workEndedAt) return formatElapsed(workStartedAt, now)
  const end = Date.parse(workEndedAt)
  return Number.isNaN(end) ? null : formatElapsed(workStartedAt, end)
}

const WORK_STATES: ReadonlySet<VisibleState> = new Set(['working', 'waiting'])
const ENDED_STATES: ReadonlySet<VisibleState> = new Set(['done', 'seen', 'failed'])

/**
 * Tiempo que acompaña al estado: en `needs-input`, lo que lleva esperándote (para priorizar); trabajando
 * o esperando, lo que lleva el encargo; terminado, visto o con error, lo que tardó. null en el resto.
 */
export function stateElapsed(
  state: VisibleState,
  runtime: Pick<AgentRuntimeState, 'activitySince'> & Partial<WorkRuntime>,
  now: number
): string | null {
  if (state === 'needs-input') return formatElapsed(runtime.activitySince, now)
  if (WORK_STATES.has(state)) return workTime(runtime, now)
  // Terminado sin fin registrado (p. ej. error al lanzar): sin tiempo, para que no siga corriendo.
  if (ENDED_STATES.has(state)) return runtime.workEndedAt ? workTime(runtime, now) : null
  return null
}

/**
 * Etiqueta completa: «Trabajando · 12m», «Esperando · 2 subagentes · 12m», «Listo · 12m», «Te necesita · 3m»; sin
 * tiempo, la palabra del estado (y lo que espera, si espera).
 */
export function stateLabel(
  state: VisibleState,
  runtime: Pick<AgentRuntimeState, 'activitySince'> & Partial<WorkRuntime & Pick<AgentRuntimeState, 'waiting'>>,
  now: number
): string {
  const parts = [STATE_STYLE[state].label]
  if (state === 'waiting') {
    const detail = waitingDetail(runtime.waiting)
    if (detail) parts.push(detail)
  }
  const elapsed = stateElapsed(state, runtime, now)
  if (elapsed) parts.push(elapsed)
  return parts.join(' · ')
}
