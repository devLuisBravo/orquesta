import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVAILABILITY_READ_MS } from '@shared/availability'
import type { MachineAvailability, PowerChange } from '@shared/availability'
import { AVAILABILITY_FIRST_READ_MS, AvailabilityMonitor } from './availabilityMonitor'
import type { AvailabilitySource } from './availabilitySource'

function availability(at: number, rebootPending: boolean | null = false): MachineAvailability {
  return {
    at,
    rebootPending,
    activeHours: null,
    boots: [],
    standby: [],
    power: { settings: null, source: 'ac', batteryPercent: null, onBatterySince: null, backup: null, backupAt: null },
    arso: 'on',
    bitlocker: null,
    tailscale: null,
    autostart: { enabled: true, runKey: true, approved: true }
  }
}

function setup(options: { viewers?: boolean } = {}) {
  let reboot: boolean | null = false
  const source = {
    read: vi.fn(async () => availability(Date.now(), reboot)),
    applyOffice: vi.fn(async (_plan: readonly PowerChange[]) => undefined),
    restore: vi.fn(async (_plan: readonly PowerChange[]) => undefined)
  } satisfies AvailabilitySource
  const emitted: MachineAvailability[] = []
  let viewers = options.viewers ?? true
  const monitor = new AvailabilityMonitor({ source, emit: (v) => emitted.push(v), hasViewers: () => viewers })
  return {
    source,
    emitted,
    monitor,
    setReboot: (v: boolean | null) => (reboot = v),
    setViewers: (v: boolean) => (viewers = v)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 13, 10, 0))
})
afterEach(() => vi.useRealTimers())

describe('AvailabilityMonitor', () => {
  it('primera lectura al rato de arrancar y después cada 15 min con visores; el evento solo si cambia', async () => {
    const t = setup()
    t.monitor.start()
    await vi.advanceTimersByTimeAsync(AVAILABILITY_FIRST_READ_MS - 1)
    expect(t.source.read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.source.read).toHaveBeenCalledTimes(1)
    expect(t.emitted).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(AVAILABILITY_READ_MS)
    expect(t.source.read).toHaveBeenCalledTimes(2)
    // Igual salvo la hora: sin evento.
    expect(t.emitted).toHaveLength(1)

    t.setReboot(true)
    await vi.advanceTimersByTimeAsync(AVAILABILITY_READ_MS)
    expect(t.emitted.map((e) => e.rebootPending)).toEqual([false, true])
    t.monitor.stop()
  })

  it('sin visores no lee; get() pide una lectura si es vieja o no hay', async () => {
    const t = setup({ viewers: false })
    t.monitor.start()
    await vi.advanceTimersByTimeAsync(AVAILABILITY_FIRST_READ_MS + AVAILABILITY_READ_MS)
    expect(t.source.read).not.toHaveBeenCalled()
    expect(t.monitor.get()).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.source.read).toHaveBeenCalledTimes(1)
    expect(t.monitor.get()?.rebootPending).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    // Recién leída: no vuelve a leer.
    expect(t.source.read).toHaveBeenCalledTimes(1)
    t.monitor.stop()
  })

  it('parado, get() no lee', () => {
    const t = setup()
    expect(t.monitor.get()).toBeNull()
    expect(t.source.read).not.toHaveBeenCalled()
  })

  it('aplicar y restaurar: con el plan, y después lee y manda siempre', async () => {
    const t = setup()
    t.monitor.start()
    const plan: PowerChange[] = [{ id: 'display', from: 1800, to: 0 }]
    const after = await t.monitor.applyOffice(plan)
    expect(t.source.applyOffice).toHaveBeenCalledWith(plan)
    expect(after?.at).toBe(Date.now())
    expect(t.emitted).toHaveLength(1)
    await t.monitor.restore(plan)
    expect(t.source.restore).toHaveBeenCalledWith(plan)
    // Aunque no cambie nada, sale el evento (los demás visores lo ven al momento).
    expect(t.emitted).toHaveLength(2)
    t.monitor.stop()
  })

  it('si aplicar falla, el error llega y no se lee', async () => {
    const t = setup()
    t.source.applyOffice.mockRejectedValueOnce(new Error('No se pudo.'))
    await expect(t.monitor.applyOffice([])).rejects.toThrow('No se pudo.')
    expect(t.source.read).not.toHaveBeenCalled()
  })
})
