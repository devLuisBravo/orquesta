import type { SubagentStatus, SubagentSummary } from '@shared/types'

/** Terminados que se ven sin desplegar "ver N más". */
export const VISIBLE_FINISHED = 5

export interface VisibleSubagents {
  rows: SubagentSummary[]
  /** Terminados ocultos (para "ver N más"). */
  hiddenCount: number
}

/**
 * Filas que se ven: los que están en marcha (del más antiguo al más reciente) y después los terminados,
 * del más reciente al más antiguo; de estos, solo los 5 últimos salvo que se pidan todos.
 * La lista de main viene del más antiguo al más reciente.
 */
export function visibleSubagents(list: readonly SubagentSummary[], showAll: boolean): VisibleSubagents {
  const running = list.filter((s) => s.status === 'running')
  const finished = list.filter((s) => s.status !== 'running').reverse()
  const shown = showAll ? finished : finished.slice(0, VISIBLE_FINISHED)
  return { rows: [...running, ...shown], hiddenCount: finished.length - shown.length }
}

/** "8s", "4m 05s", "1h 05m". */
export function formatDuration(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

/** El transcurrido si va en marcha; la duración si terminó. null si las fechas no se pueden leer. */
export function subagentTime(
  subagent: Pick<SubagentSummary, 'status' | 'startedAt' | 'endedAt'>,
  now: number
): string | null {
  const start = Date.parse(subagent.startedAt)
  if (Number.isNaN(start)) return null
  if (subagent.status === 'running' || subagent.endedAt === null) return formatDuration(now - start)
  const end = Date.parse(subagent.endedAt)
  if (Number.isNaN(end)) return null
  return formatDuration(end - start)
}

/** Tiempo del subagente en marcha que más lleva (el que empezó antes); null si no hay ninguno. */
export function longestRunningTime(list: readonly SubagentSummary[], now: number): string | null {
  let oldest: SubagentSummary | null = null
  for (const s of list) {
    if (s.status !== 'running' || Number.isNaN(Date.parse(s.startedAt))) continue
    if (!oldest || Date.parse(s.startedAt) < Date.parse(oldest.startedAt)) oldest = s
  }
  return oldest ? subagentTime(oldest, now) : null
}

export const SUBAGENT_STYLE: Record<SubagentStatus, { dot: string; label: string; pulse: boolean }> = {
  running: { dot: 'bg-status-working', label: 'en marcha', pulse: true },
  done: { dot: 'bg-status-done', label: 'terminado', pulse: false },
  interrupted: { dot: 'bg-status-idle', label: 'interrumpido', pulse: false }
}

/** "14:05:32" */
export function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}
