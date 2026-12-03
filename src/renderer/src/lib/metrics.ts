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
  'Contexto: cuánto de la ventana de contexto de este agente está ocupado. Cerca del 100 % Claude compacta la conversación'

export const LIMIT_SHARE_TOOLTIP =
  'Sesión 5 h: parte del límite de 5 horas de tu cuenta que ha gastado este agente (estimación).\n' +
  'Se calcula repartiendo cada subida del % de 5 h entre los agentes que estaban trabajando; ' +
  'el uso de fuera de Orquesta en ese momento también cuenta'

export const LIMIT_SHARE_EMPTY_TOOLTIP = 'Aún no se ha movido el % de 5 h desde que empezó este agente'

/** Creado una vez: `toLocaleString` con locale crea un formateador en cada llamada. */
const ONE_DECIMAL = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 })

/** "~4 %"; con un decimal por debajo de 1 ("~0,4 %"). null si no hay dato. */
export function formatLimitShare(percent: number | null): string | null {
  if (percent === null || !Number.isFinite(percent)) return null
  const value = Math.max(0, percent)
  const text =
    value < 1 ? ONE_DECIMAL.format(value) : String(Math.round(value))
  return `~${text} %`
}
