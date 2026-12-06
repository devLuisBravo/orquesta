// «Actualizar ahora»: estados del botón a partir del progreso que manda main.
import type { UpdateCheckResult, UpdateProgress } from '@shared/types'

export type InstallPhase = 'idle' | 'starting' | UpdateProgress['phase']

export interface InstallState {
  phase: InstallPhase
  /** 0–100 mientras descarga; null si no se sabe. */
  percent: number | null
  /** Solo con `error`. */
  error: string | null
}

export const INSTALL_IDLE: InstallState = { phase: 'idle', percent: null, error: null }

export type InstallEvent =
  | { type: 'start' }
  | { type: 'progress'; progress: UpdateProgress }
  | { type: 'failed'; message: string }

export function installReducer(state: InstallState, event: InstallEvent): InstallState {
  switch (event.type) {
    case 'start':
      return isInstalling(state) ? state : { phase: 'starting', percent: null, error: null }
    case 'failed':
      return { phase: 'error', percent: null, error: event.message }
    case 'progress': {
      const { phase, percent, message } = event.progress
      if (phase === 'error') return { phase: 'error', percent: null, error: message ?? 'No se pudo actualizar.' }
      const clamped = percent === null ? null : Math.max(0, Math.min(100, Math.round(percent)))
      return { phase, percent: phase === 'downloading' ? clamped : null, error: null }
    }
  }
}

/** Hay una actualización en marcha: el botón queda deshabilitado. */
export function isInstalling(state: InstallState): boolean {
  return state.phase !== 'idle' && state.phase !== 'error'
}

/** Texto del botón principal. */
export function installLabel(state: InstallState): string {
  switch (state.phase) {
    case 'starting':
      return 'Preparando…'
    case 'downloading':
      return state.percent === null ? 'Descargando…' : `Descargando… ${state.percent} %`
    case 'installing':
      return 'Instalando…'
    case 'restarting':
      return 'Reiniciando…'
    default:
      return 'Actualizar ahora'
  }
}

/** Se ofrece «Actualizar ahora» (si no, «Descargar» como hasta ahora). */
export function canInstallUpdate(result: UpdateCheckResult | null): boolean {
  return Boolean(result?.update && result.canInstall)
}

/** Resultado de la última comprobación en una línea; null si aún no se ha comprobado. */
export function updateStatusText(result: UpdateCheckResult | null): string | null {
  if (!result) return null
  if (!result.source) return 'Esta copia no tiene configurado de dónde descargar versiones.'
  if (result.error) return result.error
  if (result.update) return `Hay una nueva: ${result.update.version}`
  return 'Tienes la última versión'
}

export function installConfirmMessage(version: string): string {
  return `Orquesta se cerrará, se actualizará a la ${version} y se volverá a abrir. Tus agentes quedarán para «Reanudar todos».`
}
