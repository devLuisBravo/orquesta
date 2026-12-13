import { describe, expect, it } from 'vitest'
import {
  HEALTH_THRESHOLDS,
  HealthAlertTracker,
  healthPointOf,
  levelWithHysteresis,
  parseHealthSnapshot,
  parseMachineHealth,
  worstLevel
} from './health'
import type { HealthReading } from './health'

const GB = 1024 ** 3

function reading(patch: { cpuTemp?: number | null; gpuTemp?: number | null; ramPercent?: number; diskFreePercent?: number } = {}): HealthReading {
  return {
    at: 1000,
    cpu: { usage: 10, temp: patch.cpuTemp ?? null, model: 'CPU', cores: 8 },
    gpus: patch.gpuTemp === undefined ? [] : [{ name: 'RTX', usage: 5, temp: patch.gpuTemp, memUsed: null, memTotal: null, sleeping: false }],
    memory: { used: ((patch.ramPercent ?? 50) / 100) * 16 * GB, total: 16 * GB },
    disks: [{ name: 'C:', label: null, free: ((patch.diskFreePercent ?? 50) / 100) * 500 * GB, total: 500 * GB }],
    net: { rxRate: 100, txRate: 50, adapter: null, latencyMs: null }
  }
}

describe('levelWithHysteresis', () => {
  const temp = HEALTH_THRESHOLDS['cpu-temp']
  const disk = HEALTH_THRESHOLDS.disk

  it('sube al llegar al umbral (por encima)', () => {
    expect(levelWithHysteresis(null, 84.9, temp)).toBeNull()
    expect(levelWithHysteresis(null, 85, temp)).toBe('warn')
    expect(levelWithHysteresis(null, 95, temp)).toBe('critical')
  })

  it('para bajar hay que pasar el umbral por su margen', () => {
    expect(levelWithHysteresis('warn', 81, temp)).toBe('warn')
    expect(levelWithHysteresis('warn', 79.9, temp)).toBeNull()
    expect(levelWithHysteresis('critical', 91, temp)).toBe('critical')
    expect(levelWithHysteresis('critical', 89, temp)).toBe('warn')
    expect(levelWithHysteresis('critical', 70, temp)).toBeNull()
  })

  it('discos: por debajo del % libre', () => {
    expect(levelWithHysteresis(null, 10, disk)).toBeNull()
    expect(levelWithHysteresis(null, 9.9, disk)).toBe('warn')
    expect(levelWithHysteresis(null, 4, disk)).toBe('critical')
    expect(levelWithHysteresis('warn', 11, disk)).toBe('warn')
    expect(levelWithHysteresis('warn', 12, disk)).toBeNull()
    expect(levelWithHysteresis('critical', 6, disk)).toBe('critical')
    expect(levelWithHysteresis('critical', 7, disk)).toBe('warn')
  })
})

describe('HealthAlertTracker', () => {
  it('la primera muestra toma su nivel tal cual (no hay con qué confirmarlo)', () => {
    const tracker = new HealthAlertTracker()
    expect(tracker.update(reading({ diskFreePercent: 8 }))).toEqual([
      { key: 'disk:C:', metric: 'disk', level: 'warn', value: 8, target: 'C:' }
    ])
  })

  it('un pico suelto no avisa: hacen falta dos muestras seguidas', () => {
    const tracker = new HealthAlertTracker()
    tracker.update(reading({ cpuTemp: 60 }))
    expect(tracker.update(reading({ cpuTemp: 90 }))).toEqual([])
    expect(tracker.update(reading({ cpuTemp: 70 }))).toEqual([])
    expect(tracker.update(reading({ cpuTemp: 88 }))).toEqual([])
    expect(tracker.update(reading({ cpuTemp: 86.4 }))).toEqual([
      { key: 'cpu-temp', metric: 'cpu-temp', level: 'warn', value: 86, target: null }
    ])
  })

  it('no parpadea en el límite y baja al pasar el margen', () => {
    const tracker = new HealthAlertTracker()
    tracker.update(reading({ ramPercent: 91 }))
    expect(tracker.update(reading({ ramPercent: 91 }))).toHaveLength(1)
    // Baila alrededor del 90 %: sigue el aviso.
    expect(tracker.update(reading({ ramPercent: 89 }))).toHaveLength(1)
    expect(tracker.update(reading({ ramPercent: 90.5 }))).toHaveLength(1)
    expect(tracker.update(reading({ ramPercent: 87.5 }))).toHaveLength(1)
    expect(tracker.update(reading({ ramPercent: 86.9 }))).toEqual([])
  })

  it('de aviso a crítico también con confirmación; la racha sube al menor nivel visto', () => {
    const tracker = new HealthAlertTracker()
    tracker.update(reading({ diskFreePercent: 3 }))
    // 3 % y luego 8 %: la racha es de aviso.
    expect(tracker.update(reading({ diskFreePercent: 8 }))).toEqual([
      { key: 'disk:C:', metric: 'disk', level: 'warn', value: 8, target: 'C:' }
    ])
    expect(tracker.update(reading({ diskFreePercent: 4 }))[0]?.level).toBe('warn')
    expect(tracker.update(reading({ diskFreePercent: 4 }))[0]?.level).toBe('critical')
    // Bajar es al momento (con su margen).
    expect(tracker.update(reading({ diskFreePercent: 8 }))[0]?.level).toBe('warn')
  })

  it('GPU con temperatura; sin ella (en reposo) no hay alerta y se olvida', () => {
    const tracker = new HealthAlertTracker()
    tracker.update(reading({ gpuTemp: 96 }))
    expect(tracker.update(reading({ gpuTemp: 96 }))).toEqual([
      { key: 'gpu-temp:RTX', metric: 'gpu-temp', level: 'critical', value: 96, target: 'RTX' }
    ])
    expect(tracker.update(reading({ gpuTemp: null }))).toEqual([])
    // Olvidada: vuelve a necesitar dos muestras.
    expect(tracker.update(reading({ gpuTemp: 96 }))).toEqual([])
  })

  it('confirmSamples = 1: al momento', () => {
    const tracker = new HealthAlertTracker(HEALTH_THRESHOLDS, 1)
    expect(tracker.update(reading({ cpuTemp: 99 }))[0]?.level).toBe('critical')
  })
})

describe('worstLevel y healthPointOf', () => {
  it('el nivel más alto', () => {
    expect(worstLevel([])).toBeNull()
    expect(
      worstLevel([
        { key: 'a', metric: 'ram', level: 'warn', value: 91, target: null },
        { key: 'b', metric: 'disk', level: 'critical', value: 3, target: 'C:' }
      ])
    ).toBe('critical')
  })

  it('el punto de la gráfica', () => {
    expect(healthPointOf(reading({ ramPercent: 25 }))).toEqual({ at: 1000, cpu: 10, ram: 25, rx: 100, tx: 50 })
  })
})

describe('parseMachineHealth', () => {
  it('acepta una muestra completa tal cual', () => {
    const health = { ...reading({ cpuTemp: 50, gpuTemp: 60 }), alerts: [] }
    expect(parseMachineHealth(JSON.parse(JSON.stringify(health)))).toEqual(health)
  })

  it('lo que no se entiende queda en null o fuera; sin `at`, nada', () => {
    expect(parseMachineHealth(null)).toBeNull()
    expect(parseMachineHealth({ cpu: {} })).toBeNull()
    expect(
      parseMachineHealth({
        at: 5,
        cpu: { usage: 'mucho', temp: Number.NaN },
        gpus: [{ name: '' }, { name: 'GPU', usage: -1, sleeping: 'sí' }],
        memory: { used: 1 },
        disks: [{ name: 'C:', free: 1, total: 2 }, { name: 'D:' }],
        net: { adapter: { name: 'Wi-Fi', kind: 'satélite' } },
        alerts: [{ key: 'ram', metric: 'ram', level: 'pánico', value: 99 }]
      })
    ).toEqual({
      at: 5,
      cpu: { usage: null, temp: null, model: null, cores: null },
      gpus: [{ name: 'GPU', usage: null, temp: null, memUsed: null, memTotal: null, sleeping: false }],
      memory: null,
      disks: [{ name: 'C:', label: null, free: 1, total: 2 }],
      net: { rxRate: null, txRate: null, adapter: { name: 'Wi-Fi', description: null, kind: null, linkBps: null }, latencyMs: null },
      alerts: []
    })
  })

  it('corriente o batería: solo si viene, y lo que no se entiende en null', () => {
    const base = { at: 5, cpu: {}, net: {}, alerts: [] }
    expect(parseMachineHealth(base)).not.toHaveProperty('power')
    expect(parseMachineHealth({ ...base, power: { ac: false, battery: 31 } })?.power).toEqual({ ac: false, battery: 31 })
    expect(parseMachineHealth({ ...base, power: { ac: 'sí', battery: 140 } })?.power).toEqual({ ac: null, battery: null })
  })

  it('parseHealthSnapshot: sin muestra todavía y con puntos', () => {
    expect(parseHealthSnapshot({ current: null, history: [{ at: 1, cpu: 5 }, { cpu: 3 }] })).toEqual({
      current: null,
      history: [{ at: 1, cpu: 5, ram: null, rx: null, tx: null }]
    })
    expect(parseHealthSnapshot('nada')).toBeNull()
  })
})
