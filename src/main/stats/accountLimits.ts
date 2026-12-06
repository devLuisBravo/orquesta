// Límites de 5 h y 7 d por cuenta: cada cuenta tiene su `RateLimitsState` (persistido), su reparto de
// 5 h entre agentes (`LimitShare`) y la hora de la última status line con límites (para el sondeo).

import type { RateLimits } from '@shared/types'
import { LimitShare } from './limitShare'
import { EMPTY_RATE_LIMITS, RateLimitsState } from './rateLimits'
import type { UsageWindows } from './usageProbe'

export interface AccountLimitsOptions {
  now?: () => number
  /** Guardar los de una cuenta (el store agrupa las escrituras). */
  onPersist?(accountId: string, limits: RateLimits): void
  persistEveryMs?: number
}

export class AccountLimits {
  private readonly states = new Map<string, RateLimitsState>()
  private readonly shares = new Map<string, LimitShare>()
  private readonly statusLineMs = new Map<string, number>()
  private readonly now: () => number

  constructor(private readonly opts: AccountLimitsOptions = {}) {
    this.now = opts.now ?? Date.now
  }

  private state(accountId: string): RateLimitsState {
    let state = this.states.get(accountId)
    if (!state) {
      const onPersist = this.opts.onPersist
      state = new RateLimitsState(this.now, {
        ...(onPersist ? { onPersist: (limits: RateLimits) => onPersist(accountId, limits) } : {}),
        ...(this.opts.persistEveryMs !== undefined ? { persistEveryMs: this.opts.persistEveryMs } : {})
      })
      this.states.set(accountId, state)
    }
    return state
  }

  /** Lo guardado de la ejecución anterior (id de cuenta → límites). */
  restore(saved: Record<string, RateLimits>): void {
    for (const [accountId, limits] of Object.entries(saved)) this.state(accountId).restore(limits)
  }

  /** Lo recibido para una cuenta. true si cambió algo visible (para avisar al renderer). */
  update(accountId: string, windows: UsageWindows): boolean {
    return this.state(accountId).update(windows)
  }

  /** Sin las ventanas vencidas; vacío si nunca llegaron. */
  get(accountId: string): RateLimits {
    return this.states.get(accountId)?.get() ?? { ...EMPTY_RATE_LIMITS }
  }

  /** null si nunca llegaron límites de esa cuenta. */
  find(accountId: string): RateLimits | null {
    const limits = this.get(accountId)
    return limits.updatedAt === null ? null : limits
  }

  /** `resetsAt` conocidos de la cuenta, también los recién vencidos (para consultar justo después del reset). */
  knownResets(accountId: string): number[] {
    const raw = this.states.get(accountId)?.raw()
    if (!raw) return []
    return [raw.fiveHour?.resetsAt, raw.sevenDay?.resetsAt].filter((r): r is number => typeof r === 'number')
  }

  /** Reparto del límite de 5 h entre los agentes de esa cuenta. */
  share(accountId: string): LimitShare {
    let share = this.shares.get(accountId)
    if (!share) {
      share = new LimitShare()
      this.shares.set(accountId, share)
    }
    return share
  }

  /** Un agente se quitó de la sesión: fuera de todos los repartos (solo está en el de su cuenta). */
  forgetAgent(agentId: string): void {
    for (const share of this.shares.values()) share.forget(agentId)
  }

  /** Llegaron límites por la status line de un agente de esa cuenta. */
  markStatusLine(accountId: string): void {
    this.statusLineMs.set(accountId, this.now())
  }

  lastStatusLineMs(accountId: string): number | null {
    return this.statusLineMs.get(accountId) ?? null
  }

  /** La cuenta se quitó. */
  forgetAccount(accountId: string): void {
    this.states.delete(accountId)
    this.shares.delete(accountId)
    this.statusLineMs.delete(accountId)
  }
}
