import { describe, expect, it, vi } from 'vitest'
import type { ProbeSample } from './parse'
import { createSystemHealth } from './systemHealth'

const SAMPLE: ProbeSample = {
  t: 1000,
  // 3231 décimas de kelvin: 50 °C.
  zones: [3231],
  net: null,
  gpuMemory: null,
  gpus: null,
  engines: null,
  engineMs: null,
  disks: null,
  power: null
}

function setup() {
  const probe = { sample: vi.fn(async () => SAMPLE), release: vi.fn() }
  const nvidiaSmi = vi.fn(async () => null)
  const statfs = vi.fn(async () => ({ free: 40, total: 100, id: 'c' }))
  const health = createSystemHealth({
    platform: 'win32',
    userDataDir: 'C:\\datos',
    spacePaths: () => [],
    probe,
    nvidiaSmi,
    latency: async () => 12,
    statfs,
    cpuTimes: () => [{ model: 'CPU', times: { user: 1, nice: 0, sys: 1, idle: 8, irq: 0 } }],
    memory: () => ({ total: 16, free: 4 }),
    env: { SystemDrive: 'C:' }
  })
  return { health, probe, nvidiaSmi, statfs }
}

describe('createSystemHealth', () => {
  it('sin nadie mirando: solo CPU, RAM y discos con Node; ni PowerShell ni nvidia-smi, y el resto sin dato', async () => {
    const { health, probe, nvidiaSmi, statfs } = setup()
    const reading = await health.read(false)
    expect(probe.sample).not.toHaveBeenCalled()
    expect(nvidiaSmi).not.toHaveBeenCalled()
    expect(statfs).toHaveBeenCalledWith('C:\\')
    expect(reading.cpu).toMatchObject({ temp: null, model: 'CPU', cores: 1 })
    expect(reading.memory).toEqual({ used: 12, total: 16 })
    expect(reading.disks).toEqual([{ name: 'C:', label: null, free: 40, total: 100 }])
    expect(reading.gpus).toEqual([])
    expect(reading.net).toEqual({ rxRate: null, txRate: null, adapter: null, latencyMs: null })
  })

  it('mirando: con el PowerShell (temperatura) y nvidia-smi sin contadores de GPU', async () => {
    const { health, probe, nvidiaSmi } = setup()
    const reading = await health.read(true)
    expect(probe.sample).toHaveBeenCalledTimes(1)
    expect(nvidiaSmi).toHaveBeenCalledTimes(1)
    expect(reading.cpu.temp).toBe(50)
    health.release()
    expect(probe.release).toHaveBeenCalledTimes(1)
  })
})
