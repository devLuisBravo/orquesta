// Métricas de la tarjeta de un agente: barra de contexto y parte del límite de 5 h.

export type MeterLevel = 'normal' | 'warn'

/** Barras de la tarjeta (contexto y sesión 5 h): neutras por debajo del 80 % y ámbar desde el 80 %. */
export function meterLevel(percent: number): MeterLevel {
  return percent >= 80 ? 'warn' : 'normal'
}

/** Relleno de la barra (liso, sin degradado). */
export const METER_BAR_CLASS: Record<MeterLevel, string> = {
  normal: 'bg-muted',
  warn: 'bg-warn'
}

/** Cifra junto a la barra. */
export const METER_TEXT_CLASS: Record<MeterLevel, string> = {
  normal: 'text-muted',
  warn: 'text-warn'
}

/** 0–100 para el ancho de la barra. */
export function clampPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 0
  return Math.min(100, Math.max(0, percent))
}

export const CONTEXT_TOOLTIP =
  'Contexto usado'

export const LIMIT_SHARE_TOOLTIP =
  'Parte del límite de 5 h que ha gastado (estimación)'

export const LIMIT_SHARE_EMPTY_TOOLTIP = 'Aún sin datos'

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
