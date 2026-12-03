// Métricas de la tarjeta de un agente: barra de contexto y parte del límite de 5 h.

export type ContextLevel = 'normal' | 'warn' | 'danger'

/** Neutra por debajo de 70, ámbar de 70 a 85 y roja desde 85. */
export function contextLevel(percent: number): ContextLevel {
  if (percent >= 85) return 'danger'
  if (percent >= 70) return 'warn'
  return 'normal'
}

export const CONTEXT_BAR_CLASS: Record<ContextLevel, string> = {
  normal: 'bg-muted',
  warn: 'bg-warn',
  danger: 'bg-danger'
}

/** 0–100 para el ancho de la barra. */
export function clampPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 0
  return Math.min(100, Math.max(0, percent))
}

export const CONTEXT_TOOLTIP =
  'Uso de la ventana de contexto. Cerca del 100 % Claude compacta la conversación'

export const LIMIT_SHARE_TOOLTIP =
  'Estimación: parte del límite de 5 h que ha gastado este agente en la ventana actual. Se calcula repartiendo cada subida del % de 5 h entre los agentes que estaban trabajando; el uso de fuera de Orquesta en ese momento también cuenta'

/** "~4 % de 5h"; con un decimal por debajo de 1 ("~0,4 % de 5h"). null si no hay dato. */
export function formatLimitShare(percent: number | null): string | null {
  if (percent === null || !Number.isFinite(percent)) return null
  const value = Math.max(0, percent)
  const text =
    value < 1 ? value.toLocaleString('es-ES', { maximumFractionDigits: 1 }) : String(Math.round(value))
  return `~${text} % de 5h`
}
