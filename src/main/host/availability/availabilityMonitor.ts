// Disponibilidad de esta máquina para sus visores (`machine:availability`): cuándo se lee y las acciones del perfil de
// energía. Lecturas de bajo coste y poco frecuentes:
//
// - La primera, un poco después de arrancar (`AVAILABILITY_FIRST_READ_MS`, sin estorbar el arranque); después, cada
//   `AVAILABILITY_READ_MS` mientras haya algún visor. Sin visores no se lee nada.
// - `get()` (`availability:get`) da lo último y, si es viejo o no hay, pide una lectura ya (llega por el evento).
// - El evento solo sale si algo cambió (sin contar la hora de la lectura) y siempre tras aplicar o restaurar.
// - `applyOffice`/`restore` (`power:apply`/`power:restore`, ámbito `full`): con el plan que se enseñó; después vuelve a
//   leer y lo manda.

import { AVAILABILITY_READ_MS } from '@shared/availability'
import type { MachineAvailability, PowerChange } from '@shared/availability'
import type { AvailabilitySource } from './availabilitySource'

export const AVAILABILITY_FIRST_READ_MS = 20_000

export interface AvailabilityMonitorOptions {
  source: AvailabilitySource
  emit(availability: MachineAvailability): void
  /** ¿Hay algún visor conectado? Sin ninguno no se lee. */
  hasViewers(): boolean
  now?: () => number
}

/** Lo que cuenta para decidir si cambió: todo menos la hora de la lectura. */
function fingerprint(value: MachineAvailability | null): string {
  if (!value) return 'null'
  const { at: _at, ...rest } = value
  return JSON.stringify(rest)
}

export class AvailabilityMonitor {
  private readonly now: () => number
  private timer: NodeJS.Timeout | null = null
  private running = false
  private reading: Promise<MachineAvailability | null> | null = null
  private current: MachineAvailability | null = null
  private lastReadAt = Number.NEGATIVE_INFINITY

  constructor(private readonly options: AvailabilityMonitorOptions) {
    this.now = options.now ?? Date.now
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.schedule(AVAILABILITY_FIRST_READ_MS)
  }

  stop(): void {
    this.running = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** `availability:get`: lo último. Si es viejo (o no hay), pide una lectura ya. */
  get(): MachineAvailability | null {
    if (this.running && (!this.current || this.now() - this.lastReadAt >= AVAILABILITY_READ_MS)) {
      void this.refresh(false)
    }
    return this.current
  }

  /** `power:apply`: el perfil oficina con el plan que se enseñó; da la lectura de después. */
  async applyOffice(plan: readonly PowerChange[]): Promise<MachineAvailability | null> {
    await this.options.source.applyOffice(plan)
    return this.refresh(true, true)
  }

  /** `power:restore`: vuelve a los valores guardados con el plan que se enseñó; da la lectura de después. */
  async restore(plan: readonly PowerChange[]): Promise<MachineAvailability | null> {
    await this.options.source.restore(plan)
    return this.refresh(true, true)
  }

  /**
   * Lee (o se suma a la lectura en curso) y manda el evento si cambió (`force`: siempre). `fresh`: si hay una en
   * curso, espera a que acabe y lee otra (tras cambiar algo, la de antes ya no vale).
   */
  private async refresh(force: boolean, fresh = false): Promise<MachineAvailability | null> {
    if (this.reading && fresh) await this.reading.catch(() => null)
    if (this.reading && !fresh) return this.reading
    const reading = (async () => {
      const value = await this.options.source.read().catch(() => null)
      this.lastReadAt = this.now()
      const changed = fingerprint(value) !== fingerprint(this.current)
      if (value) this.current = value
      if (value && (changed || force)) this.options.emit(value)
      return value ?? this.current
    })()
    this.reading = reading
    try {
      return await reading
    } finally {
      if (this.reading === reading) this.reading = null
    }
  }

  private schedule(wait: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tick()
    }, wait)
    this.timer.unref?.()
  }

  private async tick(): Promise<void> {
    if (!this.running) return
    if (this.options.hasViewers()) await this.refresh(false)
    if (this.running) this.schedule(AVAILABILITY_READ_MS)
  }
}
