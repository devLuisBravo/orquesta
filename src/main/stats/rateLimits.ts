// Límites de la cuenta (5 h y 7 d) que trae la status line. Se guarda lo último que llegue.

import type { RateLimitWindow, RateLimits } from '@shared/types'

export const EMPTY_RATE_LIMITS: RateLimits = { fiveHour: null, sevenDay: null, updatedAt: null }

const sameWindow = (a: RateLimitWindow | null, b: RateLimitWindow | null): boolean =>
  a === b || (a !== null && b !== null && a.usedPercentage === b.usedPercentage && a.resetsAt === b.resetsAt)

/** Descarta una ventana cuyo `resets_at` ya ha pasado. */
function live(window: RateLimitWindow | null, nowMs: number): RateLimitWindow | null {
  return window && window.resetsAt * 1000 > nowMs ? { ...window } : null
}

export class RateLimitsState {
  private value: RateLimits = { ...EMPTY_RATE_LIMITS }

  constructor(private readonly now: () => number = Date.now) {}

  /** Guarda lo recibido. Devuelve true si cambió algo visible (para emitir `EVENT.rateLimits`). */
  update(next: Omit<RateLimits, 'updatedAt'>): boolean {
    const nowMs = this.now()
    const before = this.get()
    this.value = {
      fiveHour: next.fiveHour ? { ...next.fiveHour } : null,
      sevenDay: next.sevenDay ? { ...next.sevenDay } : null,
      updatedAt: new Date(nowMs).toISOString()
    }
    const after = this.get()
    return before.updatedAt === null || !sameWindow(before.fiveHour, after.fiveHour) || !sameWindow(before.sevenDay, after.sevenDay)
  }

  /** Lo último recibido, sin las ventanas vencidas. */
  get(): RateLimits {
    const nowMs = this.now()
    return {
      fiveHour: live(this.value.fiveHour, nowMs),
      sevenDay: live(this.value.sevenDay, nowMs),
      updatedAt: this.value.updatedAt
    }
  }
}
