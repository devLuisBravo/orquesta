import type { SubagentStatus, SubagentSummary } from '@shared/types'

/**
 * Subagentes que se enseñan: solo los que están en marcha, del más antiguo al más reciente (como llegan
 * de main). Los terminados o interrumpidos no aportan y Claude Code tampoco los muestra en su chat.
 */
export function activeSubagents(list: readonly SubagentSummary[]): SubagentSummary[] {
  return list.filter((s) => s.status === 'running')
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

export const SUBAGENT_STYLE: Record<SubagentStatus, { dot: string; label: string }> = {
  running: { dot: 'bg-status-working', label: 'en marcha' },
  done: { dot: 'bg-status-done', label: 'terminado' },
  interrupted: { dot: 'bg-status-idle', label: 'interrumpido' }
}

/** "14:05:32" */
export function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}
