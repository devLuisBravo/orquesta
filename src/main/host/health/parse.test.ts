import { describe, expect, it } from 'vitest'
import {
  buildGpus,
  cpuTempFromZones,
  cpuUsage,
  fixedDisks,
  gpuUsageByLuid,
  netKind,
  netReading,
  parseNvidiaSmi,
  parseProbeLine,
  shouldAskNvidia
} from './parse'
import type { ProbeSample } from './parse'

const MIB = 1024 * 1024

// Muestras reales de un Surface con Intel Iris Xe y RTX 4050 (la NVIDIA, dormida).
const LINE_1 =
  '{"net":[["intel[r] wi-fi 6e ax210 160mhz",1841546105,125794714,144400000,9,"Wi-Fi",0],["surface ethernet adapter _2",0,0,0,-1,"",-1],["surface ethernet adapter",0,0,0,-1,"",-1]],' +
  '"tz":[3151,3077,3188,3030,3077,3075,3058,3079,3074,0],"t":18000,' +
  '"disks":[["C:\\\\","Local Disk","NTFS",1021771247616,169928994816],["G:\\\\","Google Drive","FAT32",1021771247616,161432543232]],' +
  '"gmem":[["luid_0x00000000_0x00015110_phys_0",0,8192],["luid_0x00000000_0x00015162_phys_0",0,262144],["luid_0x00000000_0x000114d0_phys_0",0,1455095808],["luid_0x00000000_0x000182e1_phys_0",0,8192]],' +
  '"gpus":[["0x00000000_0x000114d0","Intel(R) Iris(R) Xe Graphics",32902,134217728],["0x00000000_0x00015110","Microsoft Basic Render Driver",5140,0],["0x00000000_0x00015162","NVIDIA GeForce RTX 4050 Laptop GPU",4318,6210715648]]}'
const LINE_2 =
  '{"net":[["intel[r] wi-fi 6e ax210 160mhz",1848281653,125970357,144400000,9,"Wi-Fi",0],["surface ethernet adapter _2",0,0,0,-1,"",-1],["surface ethernet adapter",0,0,0,-1,"",-1]],' +
  '"tz":[3152,3077,3189,3030,3077,3075,3058,3079,3074,0],' +
  '"eng":{"0x00000000_0x000114d0_phys_0_eng_4":127634,"0x00000000_0x000114d0_phys_0_eng_3":422878,"0x00000000_0x000114d0_phys_0_eng_0":713249},"engMs":1027,"t":19027,' +
  '"disks":[["C:\\\\","Local Disk","NTFS",1021771247616,169928986624]],' +
  '"gmem":[["luid_0x00000000_0x00015110_phys_0",0,8192],["luid_0x00000000_0x00015162_phys_0",0,262144],["luid_0x00000000_0x000114d0_phys_0",0,1425018880],["luid_0x00000000_0x000182e1_phys_0",0,8192]],' +
  '"gpus":[["0x00000000_0x000114d0","Intel(R) Iris(R) Xe Graphics",32902,134217728],["0x00000000_0x00015110","Microsoft Basic Render Driver",5140,0],["0x00000000_0x00015162","NVIDIA GeForce RTX 4050 Laptop GPU",4318,6210715648]]}'

function sample(line: string): ProbeSample {
  const parsed = parseProbeLine(line)
  if (!parsed) throw new Error('muestra no válida')
  return parsed
}

describe('parseProbeLine', () => {
  it('lee una muestra real', () => {
    const s = sample(LINE_2)
    expect(s.t).toBe(19027)
    expect(s.zones).toHaveLength(10)
    expect(s.net?.[0]).toEqual({
      instance: 'intel[r] wi-fi 6e ax210 160mhz',
      rx: 1848281653,
      tx: 125970357,
      linkBps: 144400000,
      medium: 9,
      alias: 'Wi-Fi',
      virtual: false,
      description: null
    })
    expect(s.net?.[1]).toMatchObject({ medium: null, alias: null, virtual: null })
    // Con la descripción de verdad (octavo campo).
    const withDescription = sample('{"t":1,"net":[["intel[r] ethernet",1,2,1000000000,14,"Ethernet",0,"Intel(R) Ethernet"]]}')
    expect(withDescription.net?.[0]?.description).toBe('Intel(R) Ethernet')
    expect(netReading(null, withDescription).adapter).toEqual({
      name: 'Ethernet',
      description: 'Intel(R) Ethernet',
      kind: 'ethernet',
      linkBps: 1e9
    })
    expect(s.gpuMemory?.[2]).toEqual({ luid: '0x00000000_0x000114d0', dedicated: 0, shared: 1425018880 })
    expect(s.gpus?.[2]).toEqual({
      luid: '0x00000000_0x00015162',
      name: 'NVIDIA GeForce RTX 4050 Laptop GPU',
      vendorId: 0x10de,
      dedicated: 6210715648
    })
    expect(s.engines).toEqual({
      '0x00000000_0x000114d0_phys_0_eng_4': 127634,
      '0x00000000_0x000114d0_phys_0_eng_3': 422878,
      '0x00000000_0x000114d0_phys_0_eng_0': 713249
    })
    expect(s.engineMs).toBe(1027)
    expect(s.disks).toEqual([{ root: 'C:\\', label: 'Local Disk', format: 'NTFS', total: 1021771247616, free: 169928986624 }])
  })

  it('la primera muestra no trae motores; una fila suelta (PowerShell 5.1 la desenvuelve) también vale', () => {
    expect(sample(LINE_1).engines).toBeNull()
    const single = sample('{"t":1,"disks":["C:\\\\","","NTFS",100,40],"tz":3000}')
    expect(single.disks).toEqual([{ root: 'C:\\', label: null, format: 'NTFS', total: 100, free: 40 }])
    expect(single.zones).toEqual([3000])
    expect(single.net).toBeNull()
  })

  it('corriente o batería (`pwr`): sin batería no hay carga; sin el campo, null', () => {
    expect(sample('{"t":1,"pwr":[0,0.31,2]}').power).toEqual({ ac: false, battery: 31 })
    expect(sample('{"t":1,"pwr":[1,1,128]}').power).toEqual({ ac: true, battery: null })
    expect(sample('{"t":1,"pwr":[255,2.5,255]}').power).toEqual({ ac: null, battery: null })
    expect(sample('{"t":1}').power).toBeNull()
  })

  it('lo que no es una muestra: null', () => {
    expect(parseProbeLine('')).toBeNull()
    expect(parseProbeLine('Get-Sample : algo')).toBeNull()
    expect(parseProbeLine('{"error":"Acceso denegado","t":3}')).toBeNull()
    expect(parseProbeLine('[1,2]')).toBeNull()
    // Con BOM delante.
    expect(parseProbeLine('\uFEFF{"t":5}')?.t).toBe(5)
  })
})

describe('CPU', () => {
  it('uso entre dos lecturas de os.cpus()', () => {
    const a = [
      { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 },
      { user: 0, nice: 0, sys: 0, idle: 1000, irq: 0 }
    ]
    const b = [
      { user: 300, nice: 0, sys: 100, idle: 1600, irq: 50 },
      { user: 100, nice: 0, sys: 0, idle: 1900, irq: 0 }
    ]
    // Ocupado: 300 de 1050 y 100 de 1000.
    expect(cpuUsage(a, b)).toBeCloseTo((400 / 2050) * 100)
    expect(cpuUsage([], b)).toBeNull()
    expect(cpuUsage(a, b.slice(0, 1))).toBeNull()
    expect(cpuUsage(b, a)).toBeNull()
  })

  it('temperatura: la zona más caliente, en °C, sin las que dan 0', () => {
    expect(cpuTempFromZones(sample(LINE_2).zones)).toBe(45.8)
    expect(cpuTempFromZones([0, 0])).toBeNull()
    expect(cpuTempFromZones([3592, 99999])).toBe(86.1)
    expect(cpuTempFromZones(null)).toBeNull()
  })
})

describe('GPU', () => {
  it('uso por adaptador: el motor más ocupado en la ventana', () => {
    const s = sample(LINE_2)
    const usage = gpuUsageByLuid(s.engines, s.engineMs)
    // 713249 × 100 ns en 1027 ms ≈ 6,9 %.
    expect(usage.get('0x00000000_0x000114d0')).toBeCloseTo(6.94, 1)
    expect(usage.has('0x00000000_0x00015162')).toBe(false)
    expect(gpuUsageByLuid(null, 1000).size).toBe(0)
    expect(gpuUsageByLuid({ '0x0_0x1_phys_0_eng_0': 5e9 }, 100).get('0x0_0x1')).toBe(100)
  })

  it('nvidia-smi: CSV sin unidades, con [N/A] y nombres con comas', () => {
    expect(parseNvidiaSmi('NVIDIA GeForce RTX 4050 Laptop GPU, 0, 49, 0, 6141\r\n')).toEqual([
      { name: 'NVIDIA GeForce RTX 4050 Laptop GPU', usage: 0, temp: 49, memUsed: 0, memTotal: 6141 * MIB }
    ])
    expect(parseNvidiaSmi('Tesla T4, rev 2, 37, [N/A], 512, [Not Supported]\nbasura\n')).toEqual([
      { name: 'Tesla T4, rev 2', usage: 37, temp: null, memUsed: 512 * MIB, memTotal: null }
    ])
    expect(parseNvidiaSmi('')).toEqual([])
  })

  it('a una NVIDIA dormida no se le pregunta; despierta, sí; sin contadores, solo si alguien mira', () => {
    const s = sample(LINE_2)
    const usage = gpuUsageByLuid(s.engines, s.engineMs)
    expect(shouldAskNvidia(s, usage, true)).toBe(false)
    const busy = { ...s, gpuMemory: (s.gpuMemory ?? []).map((m) => (m.luid.endsWith('15162') ? { ...m, dedicated: 300 * MIB } : m)) }
    expect(shouldAskNvidia(busy, usage, false)).toBe(true)
    expect(shouldAskNvidia(s, new Map([['0x00000000_0x00015162', 12]]), false)).toBe(true)
    expect(shouldAskNvidia(null, new Map(), false)).toBe(false)
    expect(shouldAskNvidia(null, new Map(), true)).toBe(true)
  })

  it('las GPU: sin el Basic Render Driver, la integrada sin memoria y la NVIDIA en reposo', () => {
    const s = sample(LINE_2)
    const usage = gpuUsageByLuid(s.engines, s.engineMs)
    const gpus = buildGpus(s, usage, null)
    expect(gpus.map((g) => g.name)).toEqual(['Intel(R) Iris(R) Xe Graphics', 'NVIDIA GeForce RTX 4050 Laptop GPU'])
    expect(gpus[0]).toMatchObject({ temp: null, memUsed: null, memTotal: null, sleeping: false })
    expect(gpus[0]?.usage).toBeCloseTo(6.94, 1)
    expect(gpus[1]).toEqual({
      name: 'NVIDIA GeForce RTX 4050 Laptop GPU',
      usage: 0,
      temp: null,
      memUsed: 0,
      memTotal: 6210715648,
      sleeping: true
    })
  })

  it('con nvidia-smi, la NVIDIA lleva su temperatura y su memoria', () => {
    const s = sample(LINE_2)
    const smi = parseNvidiaSmi('NVIDIA GeForce RTX 4050 Laptop GPU, 35, 71, 1200, 6141')
    const gpus = buildGpus(s, new Map(), smi)
    expect(gpus[1]).toEqual({
      name: 'NVIDIA GeForce RTX 4050 Laptop GPU',
      usage: 35,
      temp: 71,
      memUsed: 1200 * MIB,
      memTotal: 6141 * MIB,
      sleeping: false
    })
    // Sin PowerShell: solo lo de nvidia-smi.
    expect(buildGpus(null, new Map(), smi)).toEqual([{ ...smi[0], sleeping: false }])
    // La primera muestra (sin motores): el uso de la integrada aún no se sabe.
    expect(buildGpus(sample(LINE_1), new Map(), null)[0]?.usage).toBeNull()
  })
})

describe('red', () => {
  it('bajada y subida entre dos muestras, y el adaptador activo', () => {
    const reading = netReading(sample(LINE_1), sample(LINE_2))
    // 6 735 548 bytes en 1,027 s.
    expect(reading.rxRate).toBeCloseTo(6735548 / 1.027, 0)
    expect(reading.txRate).toBeCloseTo(175643 / 1.027, 0)
    expect(reading.adapter).toEqual({
      name: 'Wi-Fi',
      description: 'intel(r) wi-fi 6e ax210 160mhz',
      kind: 'wifi',
      linkBps: 144400000
    })
  })

  it('la primera muestra no tiene velocidades; un contador que retrocede no cuenta', () => {
    expect(netReading(null, sample(LINE_2))).toMatchObject({ rxRate: null, txRate: null })
    expect(netReading(sample(LINE_2), sample(LINE_1)).rxRate).toBeNull()
  })

  it('fuera los túneles y las virtuales; sin enlace, sin adaptador', () => {
    const base = sample(LINE_1)
    const withTunnel: ProbeSample = {
      ...base,
      net: [
        {
          instance: 'tailscale tunnel',
          rx: 9e12,
          tx: 9e12,
          linkBps: 1e11,
          medium: 0,
          alias: 'Tailscale',
          virtual: null,
          description: null
        }
      ]
    }
    expect(netReading(null, withTunnel).adapter).toBeNull()
    const vbox: ProbeSample = {
      ...base,
      net: [
        { instance: 'eth', rx: 1, tx: 1, linkBps: 1e9, medium: 14, alias: 'Ethernet 2', virtual: true, description: null }
      ]
    }
    expect(netReading(null, vbox).adapter).toBeNull()
  })

  it('tipo de enlace por el medio NDIS o por el nombre', () => {
    expect(netKind(9, '')).toBe('wifi')
    expect(netKind(14, '')).toBe('ethernet')
    expect(netKind(8, '')).toBe('mobile')
    expect(netKind(10, '')).toBe('other')
    expect(netKind(null, 'realtek pcie gbe family controller')).toBe('ethernet')
    expect(netKind(null, 'killer wireless-ac 1550')).toBe('wifi')
    expect(netKind(null, 'algo raro')).toBeNull()
  })
})

describe('discos', () => {
  it('las NTFS; fuera las virtuales con el tamaño de otra, salvo las de un space', () => {
    const disks = sample(LINE_1).disks ?? []
    expect(fixedDisks(disks)).toEqual([{ name: 'C:', label: 'Local Disk', free: 169928994816, total: 1021771247616 }])
    expect(fixedDisks(disks, ['g:\\']).map((d) => d.name)).toEqual(['C:', 'G:'])
    // Un exFAT de otro tamaño (un disco externo) sí.
    expect(
      fixedDisks([...disks, { root: 'E:\\', label: null, format: 'exFAT', total: 2e12, free: 1e12 }]).map((d) => d.name)
    ).toEqual(['C:', 'E:'])
  })
})
