// Lectura de lo que dan el sistema y sus herramientas para la salud de la máquina (`machine:health`): la línea JSON del
// PowerShell de larga vida (`healthProbe.ps1`), el CSV de `nvidia-smi` y los tiempos de CPU de Node. Todo puro: sin
// procesos ni reloj (lo que depende del tiempo recibe las dos muestras).

import type { DiskHealth, GpuHealth, NetAdapterHealth, NetLinkKind, PowerHealth } from '@shared/health'

// ── Muestra del PowerShell ────────────────────────────────────────────────────────────────────────────────────

export interface ProbeNetRow {
  /** Instancia del contador (la descripción del adaptador en minúsculas, con `[` `]` por paréntesis). */
  instance: string
  /** Bytes acumulados. */
  rx: number
  tx: number
  /** Velocidad del enlace en bit/s (0 sin enlace). */
  linkBps: number
  /** Medio físico NDIS (`NdisPhysicalMedium`); null si no se sabe. */
  medium: number | null
  /** El nombre que le da el sistema («Wi-Fi»); null si no se sabe. */
  alias: string | null
  /** null si no se sabe. */
  virtual: boolean | null
  /** La descripción tal cual («Intel(R) Wi-Fi 6E AX210 160MHz»); null si no se sabe. */
  description: string | null
}

export interface ProbeGpuAdapter {
  /** `0x00000000_0x000114d0`, como en los contadores. */
  luid: string
  name: string
  vendorId: number
  /** Bytes de memoria dedicada. */
  dedicated: number
}

export interface ProbeGpuMemory {
  luid: string
  dedicated: number
  shared: number
}

export interface ProbeDisk {
  /** `C:\`. */
  root: string
  label: string | null
  format: string | null
  total: number
  free: number
}

export interface ProbeSample {
  /** ms de un reloj monótono del PowerShell. */
  t: number
  /** Décimas de kelvin de cada zona térmica; null sin el contador. */
  zones: number[] | null
  net: ProbeNetRow[] | null
  gpuMemory: ProbeGpuMemory[] | null
  gpus: ProbeGpuAdapter[] | null
  /** Tiempo ocupado (100 ns) de cada motor (`<luid>_phys_0_eng_<n>`) desde la anterior; null en la primera. */
  engines: Record<string, number> | null
  engineMs: number | null
  disks: ProbeDisk[] | null
  /** Corriente o batería; null si no se pudo leer. */
  power: PowerHealth | null
}

/** `pwr` del PowerShell: [estado de la línea, carga de 0 a 1, estado de la batería]. */
export function parsePowerRow(value: unknown): PowerHealth | null {
  if (!Array.isArray(value)) return null
  const line = finite(value[0])
  const charge = finite(value[1])
  const status = finite(value[2])
  // 128: sin batería; 255: no se sabe.
  const noBattery = status !== null && status !== 255 && (status & 128) !== 0
  const battery = !noBattery && charge !== null && charge >= 0 && charge <= 1 ? Math.round(charge * 100) : null
  return { ac: line === 1 ? true : line === 0 ? false : null, battery }
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/**
 * Filas de un array de arrays. ConvertTo-Json de PowerShell 5.1 deja un array de una sola fila como la propia fila: si
 * el primer elemento no es un array, es una fila suelta.
 */
function rows(value: unknown): unknown[][] | null {
  if (!Array.isArray(value)) return null
  if (value.length > 0 && !Array.isArray(value[0])) return [value]
  return value.filter((row): row is unknown[] => Array.isArray(row))
}

function parseRows<T>(value: unknown, parse: (row: unknown[]) => T | null): T[] | null {
  const list = rows(value)
  if (!list) return null
  const out: T[] = []
  for (const row of list) {
    const parsed = parse(row)
    if (parsed) out.push(parsed)
  }
  return out
}

/** Luid de la instancia de un contador de GPU (`luid_0x00000000_0x000114d0_phys_0` → `0x00000000_0x000114d0`). */
export function luidOf(instance: string): string | null {
  const match = /luid_(0x[0-9a-f]+_0x[0-9a-f]+)/i.exec(instance)
  return match?.[1]?.toLowerCase() ?? null
}

/** Una línea del PowerShell; null si no es JSON, no es una muestra o trae `error`. */
export function parseProbeLine(line: string): ProbeSample | null {
  let data: unknown
  try {
    data = JSON.parse(line.replace(/^\uFEFF/, '').trim())
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  const r = data as Record<string, unknown>
  const t = finite(r['t'])
  if (t === null || 'error' in r) return null

  const zonesRaw = Array.isArray(r['tz']) ? r['tz'] : typeof r['tz'] === 'number' ? [r['tz']] : null
  const zones = zonesRaw ? zonesRaw.map(finite).filter((z): z is number => z !== null) : null

  const engRaw = r['eng']
  let engines: Record<string, number> | null = null
  if (typeof engRaw === 'object' && engRaw !== null && !Array.isArray(engRaw)) {
    engines = {}
    for (const [key, value] of Object.entries(engRaw)) {
      const busy = finite(value)
      if (busy !== null && busy >= 0) engines[key.toLowerCase()] = busy
    }
  }

  return {
    t,
    zones,
    net: parseRows(r['net'], (row) => {
      const instance = str(row[0])
      const rx = finite(row[1])
      const tx = finite(row[2])
      if (!instance || rx === null || tx === null) return null
      const medium = finite(row[4])
      const virtual = finite(row[6])
      return {
        instance,
        rx,
        tx,
        linkBps: finite(row[3]) ?? 0,
        medium: medium !== null && medium >= 0 ? medium : null,
        alias: str(row[5]),
        virtual: virtual === 1 ? true : virtual === 0 ? false : null,
        description: str(row[7])
      }
    }),
    gpuMemory: parseRows(r['gmem'], (row) => {
      const luid = typeof row[0] === 'string' ? luidOf(row[0]) : null
      const dedicated = finite(row[1])
      if (!luid || dedicated === null) return null
      return { luid, dedicated, shared: finite(row[2]) ?? 0 }
    }),
    gpus: parseRows(r['gpus'], (row) => {
      const luid = typeof row[0] === 'string' ? luidOf(`luid_${row[0]}`) : null
      const name = str(row[1])
      if (!luid || !name) return null
      return { luid, name, vendorId: finite(row[2]) ?? 0, dedicated: finite(row[3]) ?? 0 }
    }),
    engines,
    engineMs: finite(r['engMs']),
    disks: parseRows(r['disks'], (row) => {
      const root = str(row[0])
      const total = finite(row[3])
      const free = finite(row[4])
      if (!root || total === null || free === null) return null
      return { root, label: str(row[1]), format: str(row[2]), total, free }
    }),
    power: parsePowerRow(r['pwr'])
  }
}

// ── CPU ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Tiempos de un núcleo (`os.cpus()[i].times`), en ms. */
export interface CpuTimes {
  user: number
  nice: number
  sys: number
  idle: number
  irq: number
}

/** % de uso de todos los núcleos entre dos lecturas de `os.cpus()`; null si no se puede (otro número de núcleos). */
export function cpuUsage(previous: readonly CpuTimes[], current: readonly CpuTimes[]): number | null {
  if (previous.length === 0 || previous.length !== current.length) return null
  let busy = 0
  let total = 0
  for (let i = 0; i < current.length; i++) {
    const a = previous[i]
    const b = current[i]
    if (!a || !b) return null
    const idle = b.idle - a.idle
    const work = b.user - a.user + (b.nice - a.nice) + (b.sys - a.sys) + (b.irq - a.irq)
    if (idle < 0 || work < 0) return null
    busy += work
    total += work + idle
  }
  if (total <= 0) return null
  return clampPercent((busy / total) * 100)
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}

/** Lo que se considera una temperatura de verdad (en kelvin): fuera de esto, la zona no está midiendo. */
const MIN_KELVIN = 250
const MAX_KELVIN = 400

/** °C de la zona más caliente (las zonas en décimas de kelvin); las que dan 0 o algo imposible no cuentan. */
export function cpuTempFromZones(zones: readonly number[] | null): number | null {
  if (!zones) return null
  let hottest: number | null = null
  for (const tenths of zones) {
    const kelvin = tenths / 10
    if (kelvin < MIN_KELVIN || kelvin > MAX_KELVIN) continue
    if (hottest === null || kelvin > hottest) hottest = kelvin
  }
  return hottest === null ? null : Math.round((hottest - 273.15) * 10) / 10
}

// ── GPU ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * % de uso de cada adaptador (por luid): el de su motor más ocupado, como el Administrador de tareas. `engines` trae el
 * tiempo ocupado (100 ns) de cada motor en `engineMs`.
 */
export function gpuUsageByLuid(engines: Readonly<Record<string, number>> | null, engineMs: number | null): Map<string, number> {
  const usage = new Map<string, number>()
  if (!engines || engineMs === null || engineMs <= 0) return usage
  const window100ns = engineMs * 10_000
  for (const [engine, busy] of Object.entries(engines)) {
    const luid = luidOf(`luid_${engine}`)
    if (!luid) continue
    const percent = clampPercent((busy / window100ns) * 100)
    usage.set(luid, Math.max(usage.get(luid) ?? 0, percent))
  }
  return usage
}

/** Una GPU según `nvidia-smi`. */
export interface NvidiaGpu {
  name: string
  usage: number | null
  temp: number | null
  /** Bytes. */
  memUsed: number | null
  memTotal: number | null
}

/** Lo que se le pide a `nvidia-smi` (`--format=csv,noheader,nounits`). */
export const NVIDIA_SMI_QUERY = 'name,utilization.gpu,temperature.gpu,memory.used,memory.total'

const MIB = 1024 * 1024

function smiNumber(value: string | undefined): number | null {
  if (value === undefined) return null
  const n = Number.parseFloat(value.trim())
  return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * La salida de `nvidia-smi --query-gpu=<NVIDIA_SMI_QUERY> --format=csv,noheader,nounits`: una línea por GPU, con
 * «[N/A]» o «[Not Supported]» en lo que no da. El nombre va primero y puede llevar comas: los números son los cuatro
 * últimos campos.
 */
export function parseNvidiaSmi(output: string): NvidiaGpu[] {
  const gpus: NvidiaGpu[] = []
  for (const line of output.split(/\r?\n/)) {
    const fields = line.split(',')
    if (fields.length < 5) continue
    const numbers = fields.slice(-4)
    const name = fields.slice(0, -4).join(',').trim()
    if (!name) continue
    const [usage, temp, used, total] = numbers.map(smiNumber)
    gpus.push({
      name,
      usage: usage === null || usage === undefined ? null : clampPercent(usage),
      temp: temp ?? null,
      memUsed: used === null || used === undefined ? null : used * MIB,
      memTotal: total === null || total === undefined ? null : total * MIB
    })
  }
  return gpus
}

/** Fabricantes (PCI) de los adaptadores de DirectX. */
export const NVIDIA_VENDOR_ID = 0x10de
const MICROSOFT_VENDOR_ID = 0x1414
/** Por debajo de esto, la «dedicada» es la reserva de una integrada: no se enseña como memoria de la GPU. */
const MIN_DEDICATED_BYTES = 512 * MIB
/** Una dedicada con esta memoria en uso (o algún motor trabajando) está despierta y se le puede preguntar. */
const AWAKE_DEDICATED_BYTES = 64 * MIB

/** Las GPU de verdad de una muestra: sin el «Microsoft Basic Render Driver» y solo las que están ahora (con contador). */
export function physicalGpus(sample: Pick<ProbeSample, 'gpus' | 'gpuMemory'>): ProbeGpuAdapter[] {
  const adapters = (sample.gpus ?? []).filter((gpu) => gpu.vendorId !== MICROSOFT_VENDOR_ID)
  if (!sample.gpuMemory) return adapters
  const present = new Set(sample.gpuMemory.map((m) => m.luid))
  return adapters.filter((gpu) => present.has(gpu.luid))
}

/** ¿Está despierta? Con memoria dedicada en uso o algún motor trabajando. */
function isAwake(dedicatedUsed: number | undefined, usage: number | undefined): boolean {
  return (dedicatedUsed ?? 0) >= AWAKE_DEDICATED_BYTES || (usage ?? 0) >= 1
}

/**
 * ¿Se le pregunta a `nvidia-smi`? Solo si una NVIDIA está despierta: preguntarle a una dormida (portátil con gráfica
 * híbrida) la despierta y gasta batería. Sin contadores (sin PowerShell), solo cuando alguien mira (`watching`).
 */
export function shouldAskNvidia(sample: ProbeSample | null, usage: ReadonlyMap<string, number>, watching: boolean): boolean {
  if (!sample?.gpus || !sample.gpuMemory) return watching
  const memory = new Map(sample.gpuMemory.map((m) => [m.luid, m.dedicated]))
  return physicalGpus(sample).some(
    (gpu) => gpu.vendorId === NVIDIA_VENDOR_ID && isAwake(memory.get(gpu.luid), usage.get(gpu.luid))
  )
}

/**
 * Las GPU para la interfaz: las de DirectX con su uso y su memoria de los contadores y, de las NVIDIA, lo de
 * `nvidia-smi` (por nombre, en orden). Una NVIDIA dormida va «en reposo» (sin temperatura). Sin contadores, solo las
 * de `nvidia-smi`.
 */
export function buildGpus(
  sample: ProbeSample | null,
  usage: ReadonlyMap<string, number>,
  nvidia: readonly NvidiaGpu[] | null
): GpuHealth[] {
  const fromSmi = [...(nvidia ?? [])]
  const take = (name: string): NvidiaGpu | null => {
    const i = fromSmi.findIndex((gpu) => gpu.name === name)
    return i >= 0 ? (fromSmi.splice(i, 1)[0] ?? null) : null
  }
  const memory = new Map((sample?.gpuMemory ?? []).map((m) => [m.luid, m.dedicated]))
  const gpus: GpuHealth[] = []
  for (const adapter of sample ? physicalGpus(sample) : []) {
    const nvidiaGpu = adapter.vendorId === NVIDIA_VENDOR_ID
    const dedicated = adapter.dedicated >= MIN_DEDICATED_BYTES
    const smi = nvidiaGpu ? take(adapter.name) : null
    if (smi) {
      gpus.push({ ...smi, memTotal: smi.memTotal ?? (dedicated ? adapter.dedicated : null), sleeping: false })
      continue
    }
    const used = memory.get(adapter.luid)
    const busy = usage.get(adapter.luid)
    gpus.push({
      name: adapter.name,
      usage: busy ?? (sample?.engines ? 0 : null),
      temp: null,
      memUsed: dedicated ? (used ?? null) : null,
      memTotal: dedicated ? adapter.dedicated : null,
      sleeping: nvidiaGpu && !isAwake(used, busy)
    })
  }
  // Las de `nvidia-smi` que no están en DirectX (sin contadores).
  for (const smi of fromSmi) gpus.push({ ...smi, sleeping: false })
  return gpus
}

// ── Red ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Adaptadores que no son una tarjeta de red (túneles, máquinas virtuales…), por su descripción. */
const VIRTUAL_ADAPTER =
  /tailscale|wintun|wireguard|warp|vpn|virtual|hyper-v|vethernet|loopback|isatap|teredo|6to4|ip-https|tap-|npcap|vmware|virtualbox|miniport|bluetooth|kernel debug/i

function isPhysical(row: ProbeNetRow): boolean {
  if (row.virtual === true) return false
  return !VIRTUAL_ADAPTER.test(row.instance) && !(row.alias && VIRTUAL_ADAPTER.test(row.alias))
}

/** Wi-Fi, cable o móvil, por el medio físico NDIS o, si no se sabe, por el nombre. */
export function netKind(medium: number | null, name: string): NetLinkKind | null {
  if (medium === 1 || medium === 9) return 'wifi'
  if (medium === 14) return 'ethernet'
  if (medium === 8 || medium === 12) return 'mobile'
  if (medium !== null && medium > 0) return 'other'
  if (/wi-?fi|wireless|wlan|802\.11/i.test(name)) return 'wifi'
  if (/ethernet|gbe|gigabit|\blan\b|nic\b/i.test(name)) return 'ethernet'
  return null
}

/** La descripción como la escribe Windows: los contadores cambian los paréntesis por corchetes y van en minúsculas. */
function adapterDescription(instance: string): string {
  return instance.replace(/\[/g, '(').replace(/\]/g, ')')
}

export interface NetReading {
  rxRate: number | null
  txRate: number | null
  adapter: NetAdapterHealth | null
}

/**
 * Bajada y subida (bytes/s) de los adaptadores físicos entre dos muestras, y el adaptador activo: el que tiene enlace
 * y más tráfico (o, sin tráfico, el primero con enlace). Un contador que retrocede (adaptador reiniciado) no cuenta.
 */
export function netReading(previous: ProbeSample | null, current: ProbeSample): NetReading {
  const rowsNow = (current.net ?? []).filter(isPhysical)
  const linked = rowsNow.filter((row) => row.linkBps > 0)
  const before = new Map((previous?.net ?? []).map((row) => [row.instance, row]))
  const seconds = previous ? (current.t - previous.t) / 1000 : 0
  let rx = 0
  let tx = 0
  let measured = false
  const traffic = new Map<string, number>()
  if (seconds > 0) {
    for (const row of rowsNow) {
      const old = before.get(row.instance)
      if (!old) continue
      const dRx = row.rx - old.rx
      const dTx = row.tx - old.tx
      if (dRx < 0 || dTx < 0) continue
      measured = true
      rx += dRx
      tx += dTx
      traffic.set(row.instance, dRx + dTx)
    }
  }
  let active: ProbeNetRow | null = null
  for (const row of linked) {
    if (!active || (traffic.get(row.instance) ?? 0) > (traffic.get(active.instance) ?? 0)) active = row
  }
  const adapter: NetAdapterHealth | null = active
    ? {
        name: active.alias ?? active.description ?? adapterDescription(active.instance),
        description: active.description ?? (active.alias ? adapterDescription(active.instance) : null),
        kind: netKind(active.medium, active.instance),
        linkBps: active.linkBps
      }
    : null
  return {
    rxRate: measured ? rx / seconds : null,
    txRate: measured ? tx / seconds : null,
    adapter
  }
}

// ── Discos ────────────────────────────────────────────────────────────────────────────────────────────────

/** Sistemas de archivos de un disco local de verdad. */
const LOCAL_FORMATS = new Set(['ntfs', 'refs'])

/** `C:\` → `C:`. */
export function driveName(root: string): string {
  return root.replace(/[\\/]+$/, '') || root
}

/**
 * Las unidades fijas que se enseñan: las NTFS y ReFS; las demás (exFAT, FAT32…) solo si no repiten el tamaño de una de
 * esas (las unidades virtuales de Google Drive y compañía se presentan como fijas, en FAT32 y con el tamaño de `C:`).
 * `required` (la del sistema y las de los spaces) van siempre.
 */
export function fixedDisks(disks: readonly ProbeDisk[], required: readonly string[] = []): DiskHealth[] {
  const wanted = new Set(required.map((root) => driveName(root).toUpperCase()))
  const localSizes = new Set(disks.filter((d) => LOCAL_FORMATS.has((d.format ?? '').toLowerCase())).map((d) => d.total))
  return disks
    .filter((disk) => disk.total > 0)
    .filter(
      (disk) =>
        LOCAL_FORMATS.has((disk.format ?? '').toLowerCase()) ||
        !localSizes.has(disk.total) ||
        wanted.has(driveName(disk.root).toUpperCase())
    )
    .map((disk) => ({ name: driveName(disk.root), label: disk.label, free: Math.min(disk.free, disk.total), total: disk.total }))
}
