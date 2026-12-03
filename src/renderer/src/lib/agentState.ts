import type { AgentRuntimeState } from '@shared/types'

/**
 * Estado que se pinta: combina el del proceso y la actividad de los hooks.
 * Un proceso cerrado o cerrándose va apagado; uno en error, rojo. Si está vivo, manda la actividad.
 */
export type VisibleState = 'idle' | 'working' | 'needs-input' | 'done' | 'failed' | 'closing' | 'closed'

export interface VisibleStateStyle {
  /** Fondo del punto. */
  dot: string
  /** Color del texto de la etiqueta. */
  text: string
  label: string
  /** Pulso suave (solo trabajando); se desactiva con `prefers-reduced-motion`. */
  pulse: boolean
}

export const STATE_STYLE: Record<VisibleState, VisibleStateStyle> = {
  idle: { dot: 'bg-status-idle', text: 'text-muted', label: 'en espera', pulse: false },
  working: { dot: 'bg-status-working', text: 'text-status-working', label: 'trabajando', pulse: true },
  'needs-input': {
    dot: 'bg-status-needs-input',
    text: 'text-status-needs-input',
    label: 'te necesita',
    pulse: false
  },
  done: { dot: 'bg-status-done', text: 'text-status-done', label: 'terminado', pulse: false },
  failed: { dot: 'bg-status-error', text: 'text-status-error', label: 'error', pulse: false },
  closing: { dot: 'bg-status-closing', text: 'text-muted', label: 'cerrando…', pulse: false },
  closed: { dot: 'bg-status-closed', text: 'text-dim', label: 'cerrado', pulse: false }
}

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

/** Urgencia para el punto del proyecto: naranja > rojo > azul > verde > gris > apagado. */
const URGENCY: Record<VisibleState, number> = {
  'needs-input': 5,
  failed: 4,
  working: 3,
  done: 2,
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

/** Etiqueta completa: "trabajando · 4m" cuando trabaja; si no, la etiqueta del estado. */
export function stateLabel(
  state: VisibleState,
  runtime: Pick<AgentRuntimeState, 'activitySince'>,
  now: number
): string {
  const { label } = STATE_STYLE[state]
  if (state !== 'working') return label
  const elapsed = formatElapsed(runtime.activitySince, now)
  return elapsed ? `${label} · ${elapsed}` : label
}

/** Agentes que te necesitan (para la insignia): vivos y en naranja. */
export function needsInputCount(runtimes: Iterable<RuntimeLike>): number {
  let count = 0
  for (const r of runtimes) if (r.status === 'running' && r.activity === 'needs-input') count++
  return count
}
