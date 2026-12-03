// Parte estimada del límite de 5 h que gasta cada agente. Sin estado de Electron: clase pura.
// Cada subida del % de 5 h se reparte entre los agentes cuyo coste estimado (`cost.total_cost_usd`
// de la status line) subió desde la última subida, en proporción a ese coste.

import type { RateLimitWindow } from '@shared/types'

/**
 * Margen para considerar que dos `resets_at` son la misma ventana. Una ventana nueva empieza cuando
 * la anterior ya ha vencido, así que su `resets_at` es horas mayor; un segundo de diferencia es ruido.
 */
const SAME_WINDOW_TOLERANCE_S = 60

export class LimitShare {
  /** Último `total_cost_usd` visto por agente. */
  private readonly lastCost = new Map<string, number>()
  /** Coste aún sin atribuir por agente. */
  private readonly pending = new Map<string, number>()
  /** Puntos del % de 5 h atribuidos por agente en la ventana actual (sin redondear). */
  private readonly shares = new Map<string, number>()
  private window: { resetsAt: number; maxSeen: number } | null = null

  /** Coste acumulado de la sesión del agente. Si baja (sesión nueva tras `/clear`), cuenta el valor nuevo. */
  observeCost(agentId: string, costUsd: number | null | undefined): void {
    if (typeof costUsd !== 'number' || !Number.isFinite(costUsd) || costUsd < 0) return
    const prev = this.lastCost.get(agentId) ?? 0
    const delta = costUsd < prev ? costUsd : costUsd - prev
    this.lastCost.set(agentId, costUsd)
    if (delta > 0) this.pending.set(agentId, (this.pending.get(agentId) ?? 0) + delta)
  }

  /** Lectura de la ventana de 5 h. Devuelve los agentes cuya parte visible (redondeada) cambió. */
  observeFiveHour(window: RateLimitWindow | null | undefined): string[] {
    if (!window) return []
    const used = window.usedPercentage
    const before = this.snapshot()

    if (!this.window) {
      // Primera lectura: solo la base. Lo gastado antes ya está dentro de `used`.
      this.window = { resetsAt: window.resetsAt, maxSeen: used }
      this.pending.clear()
      return []
    }

    const diff = window.resetsAt - this.window.resetsAt
    if (diff < -SAME_WINDOW_TOLERANCE_S) return [] // lectura vieja de otra sesión
    if (diff > SAME_WINDOW_TOLERANCE_S) {
      // Ventana nueva: todo a 0 y se reparte lo usado en ella.
      for (const id of this.shares.keys()) this.shares.set(id, 0)
      this.distribute(used)
      this.window = { resetsAt: window.resetsAt, maxSeen: used }
      return this.changedSince(before)
    }

    const delta = used - this.window.maxSeen
    if (delta <= 0) return [] // los pending siguen acumulando
    // Si nadie tiene coste pendiente, la subida es de fuera de Orquesta y no se atribuye.
    this.distribute(delta)
    this.window.maxSeen = used
    return this.changedSince(before)
  }

  /** Parte redondeada a 0,1; null si el agente aún no tiene ninguna. */
  share(agentId: string): number | null {
    const v = this.shares.get(agentId)
    return v === undefined ? null : Math.round(v * 10) / 10
  }

  forget(agentId: string): void {
    this.lastCost.delete(agentId)
    this.pending.delete(agentId)
    this.shares.delete(agentId)
  }

  /** Reparte `points` entre los pending en proporción y los vacía. */
  private distribute(points: number): void {
    let total = 0
    for (const v of this.pending.values()) total += v
    if (total > 0 && points > 0) {
      for (const [id, v] of this.pending) {
        if (v <= 0) continue
        this.shares.set(id, (this.shares.get(id) ?? 0) + (points * v) / total)
      }
    }
    this.pending.clear()
  }

  private snapshot(): Map<string, number | null> {
    const out = new Map<string, number | null>()
    for (const id of this.shares.keys()) out.set(id, this.share(id))
    return out
  }

  private changedSince(before: Map<string, number | null>): string[] {
    const changed: string[] = []
    for (const id of this.shares.keys()) {
      if ((before.get(id) ?? null) !== this.share(id)) changed.push(id)
    }
    return changed
  }
}
