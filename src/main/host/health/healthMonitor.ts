// Salud de esta máquina para sus visores: cuándo se mide, las alertas (con su histéresis, `@shared/health`), la gráfica
// de los últimos minutos y el evento `machine:health`.
//
// - Despacio (`HEALTH_SLOW_MS`) siempre que haya algún visor, para poder avisar, y solo con lo barato (CPU, RAM y
//   discos con Node: `systemHealth.ts`); deprisa (`HEALTH_FAST_MS`) y con todo (PowerShell y `nvidia-smi`) mientras
//   alguno mire esta máquina (`watch()`, que la interfaz renueva mientras la tarjeta o el detalle están abiertos: es un
//   alquiler que vence solo, así un visor que se va no deja el muestreo rápido puesto).
// - El PowerShell se suelta `HEALTH_PROBE_RELEASE_MS` después de dejar de mirar (si se vuelve a mirar antes, no hay que
//   arrancarlo otra vez: unos 2 s de CPU). Sin visores no se mide nada.
// - `snapshot()` (`health:get`) da lo último y, si es viejo, pide una muestra ya (llega por el evento).

import { HEALTH_HISTORY_MS, HEALTH_WATCH_LEASE_MS, HealthAlertTracker, healthPointOf } from '@shared/health'
import type { HealthPoint, HealthSnapshot, MachineHealth } from '@shared/health'
import type { HealthSource } from './systemHealth'

export const HEALTH_SLOW_MS = 30_000
export const HEALTH_FAST_MS = 2_500
/** Tras la última muestra con alguien mirando, cuándo se suelta el PowerShell (en la siguiente vuelta lenta). */
export const HEALTH_PROBE_RELEASE_MS = 60_000
/** Tope de puntos de la gráfica (a `HEALTH_FAST_MS`, 10 min son 240). */
const MAX_POINTS = 600

export interface HealthMonitorOptions {
  source: HealthSource
  emit(health: MachineHealth): void
  /** ¿Hay algún visor conectado? Sin ninguno no se mide. */
  hasViewers(): boolean
  now?: () => number
}

export class HealthMonitor {
  private readonly tracker = new HealthAlertTracker()
  private readonly now: () => number
  private timer: NodeJS.Timeout | null = null
  private running = false
  private sampling = false
  private current: MachineHealth | null = null
  private history: HealthPoint[] = []
  private lastSampleAt = Number.NEGATIVE_INFINITY
  private watchUntil = 0
  /** Última muestra con alguien mirando (con el PowerShell abierto); null si está suelto. */
  private probeUsedAt: number | null = null

  constructor(private readonly options: HealthMonitorOptions) {
    this.now = options.now ?? Date.now
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.schedule(HEALTH_SLOW_MS)
  }

  /** Para el muestreo y suelta el PowerShell. */
  stop(): void {
    this.running = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.options.source.release()
  }

  /** `health:get`: lo último y la gráfica. Si lo último es viejo (o no hay), pide una muestra ya. */
  snapshot(): HealthSnapshot {
    if (!this.current || this.now() - this.lastSampleAt >= HEALTH_SLOW_MS) this.kick()
    return { current: this.current, history: [...this.history] }
  }

  /** `health:watch`: muestras rápidas durante `HEALTH_WATCH_LEASE_MS` (se renueva llamando otra vez). */
  watch(): void {
    const wasWatching = this.watching()
    this.watchUntil = this.now() + HEALTH_WATCH_LEASE_MS
    if (!wasWatching) this.kick()
  }

  private watching(): boolean {
    return this.now() < this.watchUntil
  }

  /** La siguiente muestra cuanto antes (sin bajar de `HEALTH_FAST_MS` entre dos). */
  private kick(): void {
    if (!this.running || this.sampling) return
    const wait = Math.max(0, this.lastSampleAt + HEALTH_FAST_MS - this.now())
    this.schedule(wait)
  }

  private schedule(delay: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.tick(), delay)
    this.timer.unref()
  }

  private async tick(): Promise<void> {
    this.timer = null
    if (!this.running) return
    if (this.probeUsedAt !== null && !this.watching() && this.now() - this.probeUsedAt >= HEALTH_PROBE_RELEASE_MS) {
      this.probeUsedAt = null
      this.options.source.release()
    }
    if (!this.options.hasViewers()) {
      this.schedule(HEALTH_SLOW_MS)
      return
    }
    this.sampling = true
    try {
      await this.sample()
    } finally {
      this.sampling = false
    }
    if (this.running && !this.timer) this.schedule(this.watching() ? HEALTH_FAST_MS : HEALTH_SLOW_MS)
  }

  private async sample(): Promise<void> {
    const watching = this.watching()
    const reading = await this.options.source.read(watching)
    if (watching) this.probeUsedAt = this.now()
    if (!this.running) return
    const health: MachineHealth = { ...reading, alerts: this.tracker.update(reading) }
    this.current = health
    this.lastSampleAt = this.now()
    const cutoff = health.at - HEALTH_HISTORY_MS
    this.history = [...this.history.filter((p) => p.at >= cutoff), healthPointOf(health)].slice(-MAX_POINTS)
    try {
      this.options.emit(health)
    } catch (error) {
      console.error('[health] No se pudo repartir la muestra:', error)
    }
  }
}
