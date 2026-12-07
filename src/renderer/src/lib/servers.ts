import type { DevServerStatus } from '@shared/types'

export interface ServerStatusStyle {
  dot: string
  text: string
  label: string
}

/** stopped = gris, starting = azul, up = verde, stopping = atenuado, error = rojo. */
export const SERVER_STYLE: Record<DevServerStatus, ServerStatusStyle> = {
  stopped: { dot: 'bg-status-idle', text: 'text-muted', label: 'parado' },
  starting: { dot: 'bg-status-working', text: 'text-status-working', label: 'arrancando' },
  up: { dot: 'bg-status-done', text: 'text-status-done', label: 'en marcha' },
  stopping: { dot: 'bg-status-closing', text: 'text-dim', label: 'parando…' },
  error: { dot: 'bg-status-error', text: 'text-status-error', label: 'error' }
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

/**
 * Aviso cuando el servidor de otra máquina no responde desde aquí (`server:view` → `unreachable`): casi siempre es que
 * solo escucha en el localhost de esa máquina.
 */
export function serverUnreachableText(machineName: string, url: string): string {
  return (
    `No se puede abrir ${url} desde este equipo: el servidor escucha solo en localhost de «${machineName}». ` +
    'Arráncalo con --host 0.0.0.0 (o la opción equivalente de tu herramienta) para verlo desde otras máquinas.'
  )
}
