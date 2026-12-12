import { describe, expect, it } from 'vitest'
import type { MachineHealth } from '@shared/health'
import {
  alertText,
  appendHealthPoint,
  cardRows,
  formatBytes,
  formatLinkSpeed,
  formatRate,
  formatTemp,
  formatUsedOfTotal,
  fullestDisk,
  healthTone,
  netScale,
  primaryGpu,
  sparkPath
} from './health'

const GB = 1024 ** 3

function health(overrides: Partial<MachineHealth> = {}): MachineHealth {
  return {
    at: 1000,
    cpu: { usage: 23.4, temp: 46.2, model: 'Intel Core i7', cores: 16 },
    gpus: [
      { name: 'Intel Iris Xe', usage: 7, temp: null, memUsed: null, memTotal: null, sleeping: false },
      { name: 'RTX 4050', usage: 0, temp: null, memUsed: 0, memTotal: 6 * GB, sleeping: true }
    ],
    memory: { used: 7.9 * GB, total: 15.7 * GB },
    disks: [
      { name: 'C:', label: null, free: 170 * GB, total: 951 * GB },
      { name: 'D:', label: 'Datos', free: 10 * GB, total: 100 * GB }
    ],
    net: {
      rxRate: 1.2 * 1024 ** 2,
      txRate: 30 * 1024,
      adapter: { name: 'Wi-Fi', description: 'Intel AX210', kind: 'wifi', linkBps: 144.4e6 },
      latencyMs: 12
    },
    alerts: [],
    ...overrides
  }
}

describe('cifras', () => {
  it('bytes en unidades de 1024', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(512 * 1024 ** 2)).toBe('512 MB')
    expect(formatBytes(15.7 * GB)).toBe('15,7 GB')
    expect(formatBytes(951 * GB)).toBe('951 GB')
    expect(formatBytes(1.8 * 1024 * GB)).toBe('1,8 TB')
    expect(formatBytes(null)).toBe('—')
  })

  it('usado de total, con la unidad del total', () => {
    expect(formatUsedOfTotal(7.9 * GB, 15.7 * GB)).toBe('7,9 / 15,7 GB')
    expect(formatUsedOfTotal(512 * 1024 ** 2, 16 * GB)).toBe('0,5 / 16 GB')
    expect(formatUsedOfTotal(1, 0)).toBe('—')
  })

  it('velocidades, enlace y temperatura', () => {
    expect(formatRate(0)).toBe('0 B/s')
    expect(formatRate(12 * 1024)).toBe('12 KB/s')
    expect(formatRate(1.25 * 1024 ** 2)).toBe('1,3 MB/s')
    expect(formatRate(null)).toBe('—')
    expect(formatLinkSpeed(144.4e6)).toBe('144 Mb/s')
    expect(formatLinkSpeed(1e9)).toBe('1 Gb/s')
    expect(formatLinkSpeed(2.5e9)).toBe('2,5 Gb/s')
    expect(formatLinkSpeed(0)).toBe('—')
    expect(formatTemp(45.8)).toBe('46 °C')
  })
})

describe('qué se enseña', () => {
  it('tono: el de la peor alerta', () => {
    expect(healthTone(health())).toBe('ok')
    expect(
      healthTone(
        health({
          alerts: [
            { key: 'ram', metric: 'ram', level: 'warn', value: 91, target: null },
            { key: 'disk:D:', metric: 'disk', level: 'critical', value: 4, target: 'D:' }
          ]
        })
      )
    ).toBe('critical')
  })

  it('la GPU más ocupada y el disco más lleno', () => {
    expect(primaryGpu(health().gpus)?.name).toBe('Intel Iris Xe')
    const idle = health().gpus.map((g) => ({ ...g, usage: 0 }))
    // A igualdad, la que no está en reposo.
    expect(primaryGpu(idle)?.name).toBe('Intel Iris Xe')
    expect(primaryGpu([])).toBeNull()
    expect(fullestDisk(health().disks)?.name).toBe('D:')
    expect(fullestDisk([])).toBeNull()
  })

  it('las cinco filas de la tarjeta', () => {
    const rows = cardRows(
      health({ alerts: [{ key: 'disk:D:', metric: 'disk', level: 'warn', value: 10, target: 'D:' }] })
    )
    expect(rows.map((r) => r.label)).toEqual(['CPU', 'GPU', 'RAM', 'Disco', 'Red'])
    expect(rows[0]).toMatchObject({ value: '23 %', extra: '46 °C', tone: 'ok', tip: 'Intel Core i7 · 16 hilos' })
    expect(rows[1]).toMatchObject({ value: '7 %', extra: null, tip: 'Intel Iris Xe (la más ocupada de 2)' })
    expect(rows[2]?.value).toBe('7,9 / 15,7 GB')
    expect(rows[2]?.percent).toBeCloseTo(50.3, 1)
    expect(rows[3]).toMatchObject({ value: '10 GB libres', extra: 'D:', percent: 90, tone: 'warn' })
    expect(rows[4]).toMatchObject({ value: '↓ 1,2 MB/s  ↑ 30 KB/s', extra: '12 ms', tip: 'Wi-Fi · Wi-Fi · 144 Mb/s' })
    expect(rows[4]?.percent).toBeCloseTo(((1.2 * 1024 ** 2 + 30 * 1024) * 8 * 100) / 144.4e6, 3)
  })

  it('lo que no se pudo medir sale como «—» (p. ej. una máquina sin PowerShell)', () => {
    const rows = cardRows(
      health({
        cpu: { usage: null, temp: null, model: null, cores: null },
        gpus: [],
        memory: null,
        disks: [],
        net: { rxRate: null, txRate: null, adapter: null, latencyMs: null }
      })
    )
    expect(rows.map((r) => r.value)).toEqual(['—', '—', '—', '—', '—'])
    expect(rows.every((r) => r.percent === null && r.extra === null)).toBe(true)
  })

  it('una GPU dormida dice «reposo»', () => {
    const rows = cardRows(health({ gpus: [health().gpus[1] as MachineHealth['gpus'][number]] }))
    expect(rows[1]).toMatchObject({ value: '0 %', extra: 'reposo', tip: 'RTX 4050' })
  })

  it('texto de una alerta', () => {
    expect(alertText({ key: 'disk:C:', metric: 'disk', level: 'warn', value: 8, target: 'C:' })).toBe(
      'Espacio libre (C:): 8 %'
    )
    expect(alertText({ key: 'cpu-temp', metric: 'cpu-temp', level: 'critical', value: 96, target: null })).toBe(
      'Temperatura de la CPU: 96 °C'
    )
  })
})

describe('gráfica', () => {
  it('añade el punto y quita lo de hace más de 10 minutos', () => {
    const point = (at: number) => ({ at, cpu: 1, ram: 2, rx: 3, tx: 4 })
    const history = [point(0), point(60_000), point(500_000)]
    expect(appendHealthPoint(history, point(650_000)).map((p) => p.at)).toEqual([60_000, 500_000, 650_000])
    // Uno repetido (la misma muestra por `get` y por el evento) no se duplica.
    expect(appendHealthPoint(history, point(500_000)).map((p) => p.at)).toEqual([0, 60_000, 500_000])
  })

  it('trazo con huecos', () => {
    const options = { from: 0, to: 100, width: 100, height: 10, max: 100, gapMs: 30 }
    expect(
      sparkPath(
        [
          { at: 0, value: 0 },
          { at: 20, value: 50 },
          { at: 40, value: null },
          { at: 60, value: 100 },
          { at: 100, value: 200 }
        ],
        options
      )
    ).toBe('M0 10 L20 5 M60 0 M100 0')
    expect(sparkPath([], options)).toBe('')
  })

  it('escala de la red: el máximo visto, con un mínimo', () => {
    expect(netScale([])).toBe(64 * 1024)
    expect(netScale([{ at: 0, cpu: null, ram: null, rx: 5e6, tx: 1e3 }])).toBe(5e6)
  })
})
