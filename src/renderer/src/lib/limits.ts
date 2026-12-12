// Límites de 5 h y 7 d de la cuenta (bloque «Cuentas», abajo a la izquierda): porcentaje, cuenta atrás,
// color según la carga y el texto del tooltip. Atenuados si los datos son viejos.
import type { RateLimitWindow } from '@shared/types'
import { formatCountdown } from './countdown'

/** Pasado este tiempo sin actualizarse, la cifra se atenúa. */
export const STALE_LIMITS_MS = 30 * 60_000

/** Desde este uso, la barra avisa (color de aviso). */
export const LIMIT_WARM_PERCENT = 75
/** Desde este uso, la barra alarma (color de peligro). */
export const LIMIT_HOT_PERCENT = 90

export interface LimitView {
  /** null: sin datos o la ventana ya se reinició. */
  percent: number | null
  /** «3 h 37 min»; null sin datos. */
  countdown: string | null
  stale: boolean
  /** «hace 2 h»; null si no hay fecha. */
  updatedAgo: string | null
}

/** Carga de una ventana: normal, aviso (≥ 75 %) o peligro (≥ 90 %). Sin datos, normal. */
export type LimitLoad = 'ok' | 'warm' | 'hot'

/** «hace 5 min», «hace 2 h», «hace 3 d». */
export function formatAgo(iso: string, now: number): string | null {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return null
  const minutes = Math.floor(Math.max(0, now - t) / 60_000)
  if (minutes < 1) return 'hace un momento'
  if (minutes < 60) return `hace ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `hace ${hours} h`
  return `hace ${Math.floor(hours / 24)} d`
}

export function limitView(limit: RateLimitWindow | null, updatedAt: string | null, now: number): LimitView {
  const updated = updatedAt === null ? NaN : Date.parse(updatedAt)
  const stale = !Number.isNaN(updated) && now - updated > STALE_LIMITS_MS
  const updatedAgo = updatedAt === null ? null : formatAgo(updatedAt, now)
  const countdown = limit ? formatCountdown(limit.resetsAt, now) : null
  if (!limit || countdown === null) return { percent: null, countdown: null, stale, updatedAgo }
  const percent = Math.round(Math.min(100, Math.max(0, limit.usedPercentage)))
  return { percent, countdown, stale, updatedAgo }
}

export function limitLoad(percent: number | null): LimitLoad {
  if (percent === null) return 'ok'
  if (percent >= LIMIT_HOT_PERCENT) return 'hot'
  if (percent >= LIMIT_WARM_PERCENT) return 'warm'
  return 'ok'
}

/**
 * Por qué no hay límites: sin `claude`, sin sesión o un plan que no los tiene (API key, Team/Enterprise…).
 * `claudeFound` null y `loggedIn` undefined: aún no se sabe.
 */
export function noLimitsTooltip(claudeFound: boolean | null, loggedIn: boolean | null | undefined): string {
  if (claudeFound === false) return 'No se encontró Claude Code: sin él no se pueden consultar los límites'
  if (loggedIn === false) return 'Sin sesión en esta cuenta: inicia sesión en Ajustes → Cuentas de IA para ver sus límites'
  if (claudeFound === null || loggedIn === undefined) return 'Consultando los límites…'
  return 'Tu cuenta no informa de límites de 5 h y 7 d (solo las suscripciones Pro, Max y Ultra los tienen) o aún no se han podido consultar'
}

/**
 * Tooltip de una ventana: «Límite de 5 horas: 32 % usado · se reinicia en 3 h 37 min», con una nota si los
 * datos son viejos. Sin cifra, `noData` (el motivo de `noLimitsTooltip`).
 */
export function limitTooltip(longLabel: string, view: LimitView, noData: string): string {
  if (view.percent === null) return noData
  const reset = view.countdown ? ` · se reinicia en ${view.countdown}` : ''
  const stale =
    view.stale && view.updatedAgo
      ? `\nActualizado ${view.updatedAgo}; se refresca cada 5 min o cuando responda un agente.`
      : ''
  return `${longLabel}: ${view.percent} % usado${reset}${stale}`
}
