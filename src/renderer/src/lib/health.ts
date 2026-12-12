// Salud de una máquina en la interfaz (icono de la columna izquierda, tarjeta al pasar el ratón y detalle): tono,
// filas de la tarjeta, cifras en español y la gráfica de los últimos minutos. Lo que no se pudo medir sale como «—».

import { HEALTH_HISTORY_MS, worstLevel } from '@shared/health'
import type {
  DiskHealth,
  GpuHealth,
  HealthAlert,
  HealthLevel,
  HealthMetric,
  HealthPoint,
  MachineHealth,
  NetLinkKind
} from '@shared/health'

export const NO_VALUE = '—'

export type HealthTone = 'ok' | HealthLevel

/** Tono del icono: el de la peor alerta. */
export function healthTone(health: MachineHealth): HealthTone {
  return worstLevel(health.alerts) ?? 'ok'
}

export const HEALTH_TONE_TEXT: Record<HealthTone, string> = {
  ok: 'text-dim',
  warn: 'text-warn',
  critical: 'text-danger'
}

export const HEALTH_TONE_BAR: Record<HealthTone, string> = {
  ok: 'bg-muted',
  warn: 'bg-warn',
  critical: 'bg-danger'
}

export const HEALTH_TONE_LABEL: Record<HealthTone, string> = {
  ok: 'todo bien',
  warn: 'con avisos',
  critical: 'con alertas graves'
}

// ── Cifras ────────────────────────────────────────────────────────────────────────────────────────────────

const LOCALE = 'es-ES'
const ONE_DECIMAL = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 })
const INTEGER = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 })

/** Un decimal por debajo de 100 y ninguno por encima: «7,9», «15,7», «476». */
function compact(value: number): string {
  return value < 100 ? ONE_DECIMAL.format(value) : INTEGER.format(value)
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const

/** Bytes en unidades de 1024, como el Explorador de Windows: «512 MB», «15,7 GB», «1,8 TB». */
export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return NO_VALUE
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024
    unit++
  }
  return `${unit === 0 ? INTEGER.format(value) : compact(value)} ${BYTE_UNITS[unit]}`
}

/** «usado / total» con la unidad del total: «7,9 / 15,7 GB». */
export function formatUsedOfTotal(used: number | null, total: number | null): string {
  if (used === null || total === null || total <= 0) return NO_VALUE
  const [, unit] = formatBytes(total).split(' ')
  const power = BYTE_UNITS.indexOf(unit as (typeof BYTE_UNITS)[number])
  const scale = 1024 ** Math.max(0, power)
  return `${compact(used / scale)} / ${compact(total / scale)} ${unit}`
}

/** Bytes por segundo: «0 B/s», «12 KB/s», «1,2 MB/s». */
export function formatRate(bytesPerSecond: number | null): string {
  if (bytesPerSecond === null || !Number.isFinite(bytesPerSecond) || bytesPerSecond < 0) return NO_VALUE
  if (bytesPerSecond < 1024) return `${INTEGER.format(bytesPerSecond)} B/s`
  if (bytesPerSecond < 1024 ** 2) return `${INTEGER.format(bytesPerSecond / 1024)} KB/s`
  return `${compact(bytesPerSecond / 1024 ** 2)} MB/s`
}

/** Velocidad del enlace (bit/s, en unidades de 1000): «144 Mb/s», «1 Gb/s», «2,5 Gb/s». */
export function formatLinkSpeed(bitsPerSecond: number | null): string {
  if (bitsPerSecond === null || !Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0) return NO_VALUE
  if (bitsPerSecond >= 1e9) return `${ONE_DECIMAL.format(bitsPerSecond / 1e9)} Gb/s`
  if (bitsPerSecond >= 1e6) return `${INTEGER.format(bitsPerSecond / 1e6)} Mb/s`
  return `${INTEGER.format(bitsPerSecond / 1e3)} kb/s`
}

export function formatPercent(percent: number | null): string {
  return percent === null || !Number.isFinite(percent) ? NO_VALUE : `${INTEGER.format(percent)} %`
}

export function formatTemp(celsius: number | null): string {
  return celsius === null || !Number.isFinite(celsius) ? NO_VALUE : `${INTEGER.format(celsius)} °C`
}

export const NET_KIND_LABEL: Record<NetLinkKind, string> = {
  wifi: 'Wi-Fi',
  ethernet: 'Ethernet',
  mobile: 'Móvil',
  other: 'Otra'
}

// ── Qué se enseña ─────────────────────────────────────────────────────────────────────────────────────────

/** % de 0 a 100 (null si no hay dato). */
export function percentOf(part: number | null, total: number | null): number | null {
  if (part === null || total === null || !Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return null
  return Math.min(100, Math.max(0, (part / total) * 100))
}

/**
 * La GPU de la tarjeta: la más ocupada; a igualdad, la que no está en reposo y tiene memoria propia (la dedicada).
 * null sin ninguna.
 */
export function primaryGpu(gpus: readonly GpuHealth[]): GpuHealth | null {
  let best: GpuHealth | null = null
  const score = (gpu: GpuHealth): number => (gpu.usage ?? 0) * 4 + (gpu.sleeping ? 0 : 2) + (gpu.memTotal ? 1 : 0)
  for (const gpu of gpus) if (!best || score(gpu) > score(best)) best = gpu
  return best
}

/** El disco con menos espacio libre (en %); null sin ninguno. */
export function fullestDisk(disks: readonly DiskHealth[]): DiskHealth | null {
  let worst: DiskHealth | null = null
  for (const disk of disks) {
    if (disk.total <= 0) continue
    if (!worst || disk.free / disk.total < worst.free / worst.total) worst = disk
  }
  return worst
}

/** El nivel de alerta de una métrica (y, si se da, de esa GPU o disco); null sin alerta. */
export function alertLevel(alerts: readonly HealthAlert[], metric: HealthMetric, target?: string | null): HealthLevel | null {
  return worstLevel(alerts.filter((a) => a.metric === metric && (target === undefined || a.target === target)))
}

export type HealthRowId = 'cpu' | 'gpu' | 'ram' | 'disk' | 'net'

export interface HealthRow {
  id: HealthRowId
  label: string
  /** Relleno de la barra (0–100); null sin dato (barra vacía). */
  percent: number | null
  value: string
  /** Temperatura o lo que acompaña al valor; null si nada. */
  extra: string | null
  tone: HealthTone
  /** Detalle para el tooltip de la fila. */
  tip: string
}

/** Las cinco filas de la tarjeta: CPU, GPU, RAM, Disco y Red. */
export function cardRows(health: MachineHealth): HealthRow[] {
  const { cpu, memory, net, alerts } = health
  const gpu = primaryGpu(health.gpus)
  const disk = fullestDisk(health.disks)
  const cpuTone = alertLevel(alerts, 'cpu-temp') ?? 'ok'
  const gpuTone = gpu ? (alertLevel(alerts, 'gpu-temp') ?? 'ok') : 'ok'
  const ramTone = alertLevel(alerts, 'ram') ?? 'ok'
  const diskTone = alertLevel(alerts, 'disk') ?? 'ok'
  const link = net.adapter?.linkBps ?? null
  const traffic = net.rxRate !== null && net.txRate !== null ? net.rxRate + net.txRate : null
  return [
    {
      id: 'cpu',
      label: 'CPU',
      percent: cpu.usage,
      value: formatPercent(cpu.usage),
      extra: cpu.temp === null ? null : formatTemp(cpu.temp),
      tone: cpuTone,
      tip: [cpu.model, cpu.cores ? `${cpu.cores} hilos` : null].filter(Boolean).join(' · ') || 'Procesador'
    },
    {
      id: 'gpu',
      label: 'GPU',
      percent: gpu?.usage ?? null,
      value: gpu ? formatPercent(gpu.usage) : NO_VALUE,
      extra: gpu ? (gpu.temp !== null ? formatTemp(gpu.temp) : gpu.sleeping ? 'reposo' : null) : null,
      tone: gpuTone,
      tip: gpu
        ? health.gpus.length > 1
          ? `${gpu.name} (la más ocupada de ${health.gpus.length})`
          : gpu.name
        : 'Sin datos de la gráfica'
    },
    {
      id: 'ram',
      label: 'RAM',
      percent: memory ? percentOf(memory.used, memory.total) : null,
      value: memory ? formatUsedOfTotal(memory.used, memory.total) : NO_VALUE,
      extra: null,
      tone: ramTone,
      tip: 'Memoria en uso'
    },
    {
      id: 'disk',
      label: 'Disco',
      percent: disk ? percentOf(disk.total - disk.free, disk.total) : null,
      value: disk ? `${formatBytes(disk.free)} libres` : NO_VALUE,
      extra: disk && health.disks.length > 1 ? disk.name : null,
      tone: diskTone,
      tip: disk
        ? `${disk.name}: ${formatBytes(disk.free)} libres de ${formatBytes(disk.total)}${
            health.disks.length > 1 ? ' (el más lleno)' : ''
          }`
        : 'Sin datos del disco'
    },
    {
      id: 'net',
      label: 'Red',
      // Lo que se usa del enlace (bajada y subida juntas).
      percent: traffic !== null && link ? Math.min(100, ((traffic * 8) / link) * 100) : null,
      value: traffic === null ? NO_VALUE : `↓ ${formatRate(net.rxRate)}  ↑ ${formatRate(net.txRate)}`,
      extra: net.latencyMs === null ? null : `${INTEGER.format(net.latencyMs)} ms`,
      tone: 'ok',
      tip: net.adapter
        ? [net.adapter.name, net.adapter.kind ? NET_KIND_LABEL[net.adapter.kind] : null, link ? formatLinkSpeed(link) : null]
            .filter(Boolean)
            .join(' · ')
        : 'Sin datos de la red'
    }
  ]
}

const METRIC_LABEL: Record<HealthMetric, string> = {
  'cpu-temp': 'Temperatura de la CPU',
  'gpu-temp': 'Temperatura de la GPU',
  ram: 'Memoria en uso',
  disk: 'Espacio libre'
}

/** Una alerta en una línea: «Espacio libre (C:): 8 %», «Temperatura de la CPU: 88 °C». */
export function alertText(alert: HealthAlert): string {
  const value = alert.metric === 'disk' || alert.metric === 'ram' ? formatPercent(alert.value) : formatTemp(alert.value)
  return `${METRIC_LABEL[alert.metric]}${alert.target ? ` (${alert.target})` : ''}: ${value}`
}

// ── Gráfica ───────────────────────────────────────────────────────────────────────────────────────────────

/** Añade un punto a la gráfica y quita los de hace más de `HEALTH_HISTORY_MS` (o los que van detrás). */
export function appendHealthPoint(history: readonly HealthPoint[], point: HealthPoint, windowMs = HEALTH_HISTORY_MS): HealthPoint[] {
  const cutoff = point.at - windowMs
  return [...history.filter((p) => p.at >= cutoff && p.at < point.at), point]
}

export interface SparkOptions {
  /** Ventana de tiempo (ms del reloj de los puntos). */
  from: number
  to: number
  width: number
  height: number
  /** Valor de arriba del todo. */
  max: number
  /** Dos puntos más separados que esto no se unen (hueco: sin muestras en ese rato). */
  gapMs: number
}

/** Trazo SVG (`d`) de una serie: una línea por tramo seguido; los valores null y los huecos cortan la línea. */
export function sparkPath(points: readonly { at: number; value: number | null }[], options: SparkOptions): string {
  const { from, to, width, height, max, gapMs } = options
  const span = Math.max(1, to - from)
  const top = Math.max(max, Number.EPSILON)
  const parts: string[] = []
  let lastAt: number | null = null
  for (const { at, value } of points) {
    if (value === null || !Number.isFinite(value) || at < from || at > to) {
      lastAt = null
      continue
    }
    const x = ((at - from) / span) * width
    const y = height - (Math.min(Math.max(value, 0), top) / top) * height
    const command = lastAt === null || at - lastAt > gapMs ? 'M' : 'L'
    parts.push(`${command}${round(x)} ${round(y)}`)
    lastAt = at
  }
  return parts.join(' ')
}

function round(n: number): string {
  return String(Math.round(n * 10) / 10)
}

/** Tope de la gráfica de la red: el máximo visto (bajada o subida), con un mínimo para que el reposo no llene. */
export function netScale(history: readonly HealthPoint[], floor = 64 * 1024): number {
  let max = floor
  for (const point of history) max = Math.max(max, point.rx ?? 0, point.tx ?? 0)
  return max
}
