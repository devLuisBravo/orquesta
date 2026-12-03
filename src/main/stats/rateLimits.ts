// Límites de la cuenta (5 h y 7 d) que trae la status line. Se guarda lo último que llegue y se
// persiste en `orquesta.json` para mostrarlo al arrancar.

import type { RateLimitWindow, RateLimits } from '@shared/types'

export const EMPTY_RATE_LIMITS: RateLimits = { fiveHour: null, sevenDay: null, updatedAt: null }

const sameWindow = (a: RateLimitWindow | null, b: RateLimitWindow | null): boolean =>
  a === b || (a !== null && b !== null && a.usedPercentage === b.usedPercentage && a.resetsAt === b.resetsAt)

/** Descarta una ventana cuyo `resets_at` ya ha pasado. */
function live(window: RateLimitWindow | null, nowMs: number): RateLimitWindow | null {
  return window && window.resetsAt * 1000 > nowMs ? { ...window } : null
}

export interface RateLimitsOptions {
  /** Guardar (el store agrupa las escrituras). Se llama al cambiar algo visible o cada `persistEveryMs`. */
  onPersist?(limits: RateLimits): void
  /** Sin cambios visibles, cada cuánto se guarda `updatedAt` como mucho (por defecto 60 s). */
  persistEveryMs?: number
}

const DEFAULT_PERSIST_EVERY_MS = 60_000

export class RateLimitsState {
  private value: RateLimits = { ...EMPTY_RATE_LIMITS }
  private lastPersistMs = Number.NEGATIVE_INFINITY

  constructor(
    private readonly now: () => number = Date.now,
    private readonly options: RateLimitsOptions = {}
  ) {}

  /** Lo guardado de la ejecución anterior (con su `updatedAt` real). Las ventanas vencidas las quita `get()`. */
  restore(saved: RateLimits | null): void {
    if (!saved) return
    this.value = {
      fiveHour: saved.fiveHour ? { ...saved.fiveHour } : null,
      sevenDay: saved.sevenDay ? { ...saved.sevenDay } : null,
      updatedAt: saved.updatedAt
    }
  }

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
    const changed =
      before.updatedAt === null || !sameWindow(before.fiveHour, after.fiveHour) || !sameWindow(before.sevenDay, after.sevenDay)
    const persistEveryMs = this.options.persistEveryMs ?? DEFAULT_PERSIST_EVERY_MS
    if (this.options.onPersist && (changed || nowMs - this.lastPersistMs >= persistEveryMs)) {
      this.lastPersistMs = nowMs
      this.options.onPersist(this.raw())
    }
    return changed
  }

  /** Lo último recibido tal cual (también las ventanas vencidas), para guardarlo. */
  raw(): RateLimits {
    return {
      fiveHour: this.value.fiveHour ? { ...this.value.fiveHour } : null,
      sevenDay: this.value.sevenDay ? { ...this.value.sevenDay } : null,
      updatedAt: this.value.updatedAt
    }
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
