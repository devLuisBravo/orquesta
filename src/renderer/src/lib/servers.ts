import type { DevServerStatus } from '@shared/types'

export interface ServerStatusStyle {
  dot: string
  text: string
  label: string
  pulse: boolean
}

/** stopped = gris, starting = azul, up = verde, stopping = atenuado, error = rojo. */
export const SERVER_STYLE: Record<DevServerStatus, ServerStatusStyle> = {
  stopped: { dot: 'bg-status-idle', text: 'text-muted', label: 'parado', pulse: false },
  starting: { dot: 'bg-status-working', text: 'text-status-working', label: 'arrancando', pulse: true },
  up: { dot: 'bg-status-done', text: 'text-status-done', label: 'en marcha', pulse: false },
  stopping: { dot: 'bg-status-closing', text: 'text-dim', label: 'parando…', pulse: false },
  error: { dot: 'bg-status-error', text: 'text-status-error', label: 'error', pulse: false }
}

/** El proceso existe (hay salida que ver y algo que parar). */
export function isServerActive(status: DevServerStatus): boolean {
  return status === 'starting' || status === 'up' || status === 'stopping'
}

export type ProjectServerState = 'error' | 'starting' | 'up'

/**
 * Punto de servidores de un proyecto: rojo si alguno falló, azul si alguno arranca y verde si alguno
 * está levantado. null si no hay servidores o están parados.
 */
export function projectServerState(statuses: Iterable<DevServerStatus>): ProjectServerState | null {
  let hasUp = false
  let hasStarting = false
  for (const status of statuses) {
    if (status === 'error') return 'error'
    if (status === 'starting') hasStarting = true
    if (status === 'up') hasUp = true
  }
  if (hasStarting) return 'starting'
  return hasUp ? 'up' : null
}
