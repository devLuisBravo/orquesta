// Límites de 5 h y 7 d en la barra superior: siempre a la vista, atenuados si son viejos.
import type { RateLimitWindow } from '@shared/types'
import { formatCountdown } from './countdown'

/** Pasado este tiempo sin actualizarse, la cifra se atenúa. */
export const STALE_LIMITS_MS = 30 * 60_000

export interface LimitView {
  /** null: sin datos o la ventana ya se reinició. */
  percent: number | null
  /** «3 h 37 min»; null sin datos. */
  countdown: string | null
  stale: boolean
  /** «hace 2 h»; null si no hay fecha. */
  updatedAgo: string | null
}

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
