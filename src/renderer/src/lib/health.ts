// Salud de una máquina en la interfaz (icono de la columna izquierda, tarjeta al pasar el ratón y detalle): tono,
// anillos de CPU, GPU, RAM y disco, cifras en español y la gráfica de los últimos minutos. Lo que no se pudo medir sale
// como «—».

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

export type GaugeId = 'cpu' | 'gpu' | 'ram' | 'disk'

/** Un anillo de la tarjeta y del detalle: CPU, GPU, RAM o disco. */
export interface HealthGauge {
  id: GaugeId
  label: string
  /** Relleno del anillo (0–100); null sin dato (solo la pista y «—»). */
  percent: number | null
  /** El nivel del propio valor: RAM y disco. En la CPU y la GPU lo que avisa es la temperatura (`tempTone`). */
  tone: HealthTone
  /** Debajo del anillo: la temperatura («51 °C») o «reposo» (GPU dormida); null si no se sabe. */
  temp: string | null
  tempTone: HealthTone
  /** Debajo del anillo en el detalle, donde no hay temperatura: «15,8 / 31,8 GB», «157 GB libres». */
  detail: string | null
  /** Lo que mide, para el tooltip. */
  tip: string
}

/** Los cuatro anillos: CPU, GPU (la más ocupada), RAM y disco (el más lleno, en % usado). */
export function healthGauges(health: MachineHealth): HealthGauge[] {
  const { cpu, memory, alerts } = health
  const gpu = primaryGpu(health.gpus)
  const disk = fullestDisk(health.disks)
  return [
    {
      id: 'cpu',
      label: 'CPU',
      percent: cpu.usage,
      tone: 'ok',
      temp: cpu.temp === null ? null : formatTemp(cpu.temp),
      tempTone: alertLevel(alerts, 'cpu-temp') ?? 'ok',
      detail: null,
      tip: [cpu.model, cpu.cores ? `${cpu.cores} hilos` : null].filter(Boolean).join(' · ') || 'Procesador'
    },
    {
      id: 'gpu',
      label: 'GPU',
      percent: gpu?.usage ?? null,
      tone: 'ok',
      temp: gpu ? (gpu.temp !== null ? formatTemp(gpu.temp) : gpu.sleeping ? 'reposo' : null) : null,
      tempTone: gpu ? (alertLevel(alerts, 'gpu-temp', gpu.name) ?? 'ok') : 'ok',
      detail: null,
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
      tone: alertLevel(alerts, 'ram') ?? 'ok',
      temp: null,
      tempTone: 'ok',
      detail: memory ? formatUsedOfTotal(memory.used, memory.total) : null,
      tip: memory ? `Memoria en uso: ${formatUsedOfTotal(memory.used, memory.total)}` : 'Sin datos de la memoria'
    },
    {
      id: 'disk',
      label: 'Disco',
      percent: disk ? percentOf(disk.total - disk.free, disk.total) : null,
      tone: alertLevel(alerts, 'disk') ?? 'ok',
      temp: null,
      tempTone: 'ok',
      detail: disk ? `${formatBytes(disk.free)} libres` : null,
      tip: disk
        ? `${disk.name}: ${formatBytes(disk.free)} libres de ${formatBytes(disk.total)}${
            health.disks.length > 1 ? ' (el más lleno)' : ''
          }`
        : 'Sin datos del disco'
    }
  ]
}

const TONE_WORD: Record<HealthTone, string | null> = { ok: null, warn: 'aviso', critical: 'alerta grave' }

/** Lo que lee un lector de pantalla de un anillo: «CPU: 26 %, 51 °C», «RAM: 92 %, aviso». */
export function gaugeAriaLabel(gauge: HealthGauge): string {
  const parts = [formatPercent(gauge.percent)]
  if (gauge.temp) parts.push(gauge.temp)
  if (gauge.detail) parts.push(gauge.detail)
  const level = TONE_WORD[gauge.tone] ?? TONE_WORD[gauge.tempTone]
  if (level) parts.push(level)
  return `${gauge.label}: ${parts.join(', ')}`
}

/** El adaptador de red en una línea: «Wi-Fi · 144 Mb/s · 12 ms»; null sin datos. */
export function netSummary(net: MachineHealth['net']): string | null {
  const link = net.adapter?.linkBps ?? null
  const parts = [
    net.adapter?.name ?? null,
    net.adapter?.kind && NET_KIND_LABEL[net.adapter.kind] !== net.adapter.name ? NET_KIND_LABEL[net.adapter.kind] : null,
    link ? formatLinkSpeed(link) : null,
    net.latencyMs === null ? null : `${INTEGER.format(net.latencyMs)} ms`
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** Una cifra con su unidad, por separado (la cifra grande y la unidad pequeña): «26 %» → 26 y %. */
export function splitUnit(text: string): { value: string; unit: string } {
  const space = text.lastIndexOf(' ')
  return space <= 0 ? { value: text, unit: '' } : { value: text.slice(0, space), unit: text.slice(space + 1) }
}

/** «hace 40 s», «hace 3 min». */
export function formatAgo(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 5) return 'ahora'
  if (seconds < 60) return `hace ${seconds} s`
  return `hace ${Math.round(seconds / 60)} min`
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

/**
 * Relleno bajo la línea de `sparkPath` (`d`): un polígono cerrado hasta la base por cada tramo seguido. Un punto suelto
 * no tiene área.
 */
export function sparkArea(points: readonly { at: number; value: number | null }[], options: SparkOptions): string {
  const { from, to, width, height, max, gapMs } = options
  const span = Math.max(1, to - from)
  const top = Math.max(max, Number.EPSILON)
  const parts: string[] = []
  let run: [number, number][] = []
  let lastAt: number | null = null
  const close = (): void => {
    if (run.length > 1) {
      const [x0] = run[0] as [number, number]
      const [x1] = run[run.length - 1] as [number, number]
      const line = run.map(([x, y]) => `L${round(x)} ${round(y)}`).join(' ')
      parts.push(`M${round(x0)} ${round(height)} ${line} L${round(x1)} ${round(height)} Z`)
    }
    run = []
  }
  for (const { at, value } of points) {
    if (value === null || !Number.isFinite(value) || at < from || at > to) {
      close()
      lastAt = null
      continue
    }
    if (lastAt !== null && at - lastAt > gapMs) close()
    run.push([((at - from) / span) * width, height - (Math.min(Math.max(value, 0), top) / top) * height])
    lastAt = at
  }
  close()
  return parts.join(' ')
}

/** El punto más cercano a `at` (para el cursor sobre la gráfica); null si el más cercano está a más de `maxMs`. */
export function nearestPoint<T extends { at: number }>(points: readonly T[], at: number, maxMs: number): T | null {
  let best: T | null = null
  for (const point of points) if (!best || Math.abs(point.at - at) < Math.abs(best.at - at)) best = point
  return best && Math.abs(best.at - at) <= maxMs ? best : null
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
