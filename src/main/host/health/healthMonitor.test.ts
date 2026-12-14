import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HEALTH_WATCH_LEASE_MS } from '@shared/health'
import type { HealthReading, MachineHealth } from '@shared/health'
import { HEALTH_FAST_MS, HEALTH_PROBE_RELEASE_MS, HEALTH_SLOW_MS, HealthMonitor } from './healthMonitor'
import type { HealthSource } from './systemHealth'

function fakeSource(temp: () => number | null = () => 50): HealthSource & { reads: boolean[]; released: number } {
  const source = {
    reads: [] as boolean[],
    released: 0,
    read: async (watching: boolean): Promise<HealthReading> => {
      source.reads.push(watching)
      return {
        at: Date.now(),
        cpu: { usage: 12, temp: temp(), model: 'CPU', cores: 8 },
        gpus: [],
        memory: { used: 4, total: 16 },
        disks: [],
        net: { rxRate: 10, txRate: 5, adapter: null, latencyMs: null }
      }
    },
    release: () => {
      source.released++
    }
  }
  return source
}

describe('HealthMonitor', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function create(source: HealthSource, viewers = true): { monitor: HealthMonitor; emitted: MachineHealth[]; setViewers(v: boolean): void } {
    const emitted: MachineHealth[] = []
    let hasViewers = viewers
    const monitor = new HealthMonitor({ source, emit: (h) => emitted.push(h), hasViewers: () => hasViewers })
    return { monitor, emitted, setViewers: (v) => (hasViewers = v) }
  }

  it('despacio con visores: una muestra cada 30 s, con su punto en la gráfica', async () => {
    const source = fakeSource()
    const { monitor, emitted } = create(source)
    monitor.start()
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS - 1)
    expect(emitted).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(emitted).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS)
    expect(emitted).toHaveLength(2)
    expect(source.reads).toEqual([false, false])
    const snapshot = monitor.snapshot()
    expect(snapshot.current?.cpu.usage).toBe(12)
    expect(snapshot.history).toHaveLength(2)
    expect(snapshot.history[0]).toMatchObject({ cpu: 12, ram: 25, rx: 10, tx: 5 })
    monitor.stop()
  })

  it('snapshot sin muestra todavía: pide una ya', async () => {
    const { monitor, emitted } = create(fakeSource())
    monitor.start()
    expect(monitor.snapshot()).toEqual({ current: null, history: [] })
    await vi.advanceTimersByTimeAsync(0)
    expect(emitted).toHaveLength(1)
    monitor.stop()
  })

  it('watch: deprisa mientras dura el alquiler y luego vuelve a despacio; renovarlo lo alarga', async () => {
    const source = fakeSource()
    const { monitor, emitted } = create(source)
    monitor.start()
    monitor.watch()
    await vi.advanceTimersByTimeAsync(0)
    expect(emitted).toHaveLength(1)
    expect(source.reads).toEqual([true])
    await vi.advanceTimersByTimeAsync(HEALTH_FAST_MS * 3)
    expect(emitted).toHaveLength(4)
    // Sin renovar: al vencer (a los 10 s), la muestra ya no es «mirando» y la siguiente es a los 30 s.
    await vi.advanceTimersByTimeAsync(HEALTH_WATCH_LEASE_MS - HEALTH_FAST_MS * 3)
    expect(emitted).toHaveLength(5)
    expect(source.reads.at(-1)).toBe(false)
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS - 1)
    expect(emitted).toHaveLength(5)
    await vi.advanceTimersByTimeAsync(1)
    expect(emitted).toHaveLength(6)
    monitor.stop()
  })

  it('renovar el alquiler mantiene las muestras rápidas', async () => {
    const source = fakeSource()
    const { monitor, emitted } = create(source)
    monitor.start()
    for (let i = 0; i < 8; i++) {
      monitor.watch()
      await vi.advanceTimersByTimeAsync(HEALTH_FAST_MS)
    }
    expect(emitted.length).toBeGreaterThanOrEqual(8)
    expect(source.reads.every(Boolean)).toBe(true)
    monitor.stop()
  })

  it('sin visores no mide; al volver uno, sí (sin el PowerShell, que nadie abrió)', async () => {
    const source = fakeSource()
    const { monitor, emitted, setViewers } = create(source, false)
    monitor.start()
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS * 5)
    expect(emitted).toHaveLength(0)
    expect(source.released).toBe(0)
    setViewers(true)
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS)
    expect(emitted).toHaveLength(1)
    expect(source.reads).toEqual([false])
    monitor.stop()
  })

  it('el PowerShell se suelta un minuto después de dejar de mirar, no antes; mirar otra vez antes lo conserva', async () => {
    const source = fakeSource()
    const { monitor } = create(source)
    monitor.start()
    monitor.watch()
    await vi.advanceTimersByTimeAsync(HEALTH_FAST_MS)
    // Se deja de mirar (el alquiler vence) y se vuelve a mirar a los 40 s: sigue abierto.
    await vi.advanceTimersByTimeAsync(40_000)
    expect(source.released).toBe(0)
    monitor.watch()
    await vi.advanceTimersByTimeAsync(HEALTH_FAST_MS)
    const lastWatched = Date.now()
    // Ahora nadie mira: las vueltas lentas solo leen lo barato y, pasado el margen, lo sueltan una vez.
    await vi.advanceTimersByTimeAsync(HEALTH_PROBE_RELEASE_MS - 1 - (Date.now() - lastWatched))
    expect(source.released).toBe(0)
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS * 2)
    expect(source.released).toBe(1)
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS * 4)
    expect(source.released).toBe(1)
    expect(source.reads.at(-1)).toBe(false)
    monitor.stop()
  })

  it('las alertas van en la muestra, con su confirmación', async () => {
    let temp = 60
    const { monitor, emitted } = create(fakeSource(() => temp))
    monitor.start()
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS)
    temp = 90
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS)
    expect(emitted[1]?.alerts).toEqual([])
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS)
    expect(emitted[2]?.alerts).toEqual([{ key: 'cpu-temp', metric: 'cpu-temp', level: 'warn', value: 90, target: null }])
    temp = 60
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS)
    expect(emitted[3]?.alerts).toEqual([])
    monitor.stop()
  })

  it('stop: no mide más y suelta el PowerShell', async () => {
    const source = fakeSource()
    const { monitor, emitted } = create(source)
    monitor.start()
    monitor.stop()
    await vi.advanceTimersByTimeAsync(HEALTH_SLOW_MS * 3)
    expect(emitted).toHaveLength(0)
    expect(source.released).toBe(1)
  })
})
