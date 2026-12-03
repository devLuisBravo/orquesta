import type {
  AgentStatus,
  EffortLevel,
  PermissionMode,
  WorktreeBaseModeSource
} from '@shared/types'

/** Última parte de una ruta (acepta `/` y `\`). */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

export function isAlive(status: AgentStatus): boolean {
  return status === 'running' || status === 'closing'
}

/**
 * Tokens de estado. Las clases salen de los colores `--color-status-*` de styles.css;
 * en la Fase 2 se añaden trabajando (azul), te necesita (naranja) y terminado (verde).
 */
export const STATUS_STYLE: Record<AgentStatus, { dot: string; text: string; label: string }> = {
  running: { dot: 'bg-status-idle', text: 'text-fg', label: 'en espera' },
  closing: { dot: 'bg-status-closing', text: 'text-muted', label: 'cerrando…' },
  closed: { dot: 'bg-status-closed', text: 'text-dim', label: 'cerrado' },
  error: { dot: 'bg-status-error', text: 'text-status-error', label: 'error' }
}

export const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: 'Bajo',
  medium: 'Medio',
  high: 'Alto',
  xhigh: 'Muy alto',
  max: 'Máximo'
}

export const PERMISSION_LABELS: Record<PermissionMode, string> = {
  default: 'Manual (pregunta antes de actuar)',
  acceptEdits: 'Aceptar ediciones',
  plan: 'Modo plan (solo planifica)',
  auto: 'Automático',
  dontAsk: 'No preguntar'
}

export const BASE_SOURCE_LABELS: Record<WorktreeBaseModeSource, string> = {
  'settings.local': '.claude/settings.local.json',
  settings: '.claude/settings.json',
  user: '~/.claude/settings.json',
  default: 'valor por defecto'
}
