// Salud de cada máquina (CPU, GPU, RAM, discos y red): lo que mide su anfitrión (`src/main/host/health/`) y manda a
// todos sus visores (`machine:health`), los umbrales de las alertas y su histéresis. Sin dependencias en ejecución:
// lo usan el anfitrión, el main del visor (notificaciones) y el renderer.
//
// Compatibilidad: un anfitrión anterior no manda nada de esto (ni el evento ni `health:get`); la interfaz oculta el
// indicador. Lo que llega de otra máquina se lee con `parseMachineHealth`: lo que no se entiende queda en null.

/** CPU: uso medio de todos los núcleos desde la muestra anterior y la zona térmica más caliente. */
export interface CpuHealth {
  /** 0–100; null hasta tener dos muestras. */
  usage: number | null
  /** °C; null si no se puede leer (otras plataformas, máquinas virtuales). */
  temp: number | null
  model: string | null
  cores: number | null
}

export interface GpuHealth {
  name: string
  /** 0–100 (el motor más ocupado); null si no se sabe. */
  usage: number | null
  /** °C; solo con `nvidia-smi` (y la GPU despierta). */
  temp: number | null
  /** Bytes de memoria dedicada en uso y en total (null en una integrada o si no se sabe). */
  memUsed: number | null
  memTotal: number | null
  /** La dedicada está en reposo: no se le pregunta (despertarla gasta batería), así que va sin temperatura. */
  sleeping: boolean
}

/** Bytes. */
export interface MemoryHealth {
  used: number
  total: number
}

export interface DiskHealth {
  /** `C:` en Windows; el punto de montaje en otros sistemas. */
  name: string
  label: string | null
  /** Bytes. */
  free: number
  total: number
}

export const NET_LINK_KINDS = ['wifi', 'ethernet', 'mobile', 'other'] as const
export type NetLinkKind = (typeof NET_LINK_KINDS)[number]

export interface NetAdapterHealth {
  /** El nombre que le da el sistema («Wi-Fi»); si no se sabe, la descripción. */
  name: string
  /** El modelo del adaptador. */
  description: string | null
  kind: NetLinkKind | null
  /** Velocidad del enlace en bit/s. */
  linkBps: number | null
}

export interface NetHealth {
  /** Bytes/s desde la muestra anterior, de todos los adaptadores físicos. */
  rxRate: number | null
  txRate: number | null
  /** El adaptador con enlace y más tráfico. */
  adapter: NetAdapterHealth | null
  /** ms de conexión TCP a 1.1.1.1:443: solo mientras alguien mira la máquina y como mucho una vez por minuto. */
  latencyMs: number | null
}

/** Corriente o batería (para el aviso de «va con batería» de la disponibilidad, `@shared/availability`). */
export interface PowerHealth {
  /** true con corriente, false con batería; null si no se sabe. */
  ac: boolean | null
  /** 0–100; null sin batería o si no se sabe. */
  battery: number | null
}

export const HEALTH_LEVELS = ['warn', 'critical'] as const
export type HealthLevel = (typeof HEALTH_LEVELS)[number]

export const HEALTH_METRICS = ['cpu-temp', 'gpu-temp', 'ram', 'disk'] as const
export type HealthMetric = (typeof HEALTH_METRICS)[number]

export interface HealthAlert {
  /** Única en la máquina: `cpu-temp`, `ram`, `gpu-temp:<nombre>`, `disk:<nombre>`. */
  key: string
  metric: HealthMetric
  level: HealthLevel
  /** Lo medido: °C, % de RAM en uso o % libre del disco. */
  value: number
  /** La GPU o el disco de la alerta; null en la CPU y la RAM. */
  target: string | null
}

export interface MachineHealth {
  /** Cuándo se midió (epoch ms del anfitrión). */
  at: number
  cpu: CpuHealth
  gpus: GpuHealth[]
  memory: MemoryHealth | null
  disks: DiskHealth[]
  net: NetHealth
  /** Corriente o batería. Aditivo: un anfitrión anterior no lo manda; null si no se sabe. */
  power?: PowerHealth | null
  /** Las alertas activas, ya con su histéresis (las calcula el anfitrión). */
  alerts: HealthAlert[]
}

/** Una muestra sin las alertas: lo que da el sistema. */
export type HealthReading = Omit<MachineHealth, 'alerts'>

/** Un punto de la gráfica de los últimos minutos. */
export interface HealthPoint {
  at: number
  /** % de CPU. */
  cpu: number | null
  /** % de RAM en uso. */
  ram: number | null
  /** Bytes/s. */
  rx: number | null
  tx: number | null
}

/** `health:get`: la última muestra y la gráfica de los últimos `HEALTH_HISTORY_MS`. */
export interface HealthSnapshot {
  current: MachineHealth | null
  history: HealthPoint[]
}

/** Lo que se ve en la gráfica (y lo que guarda el anfitrión). */
export const HEALTH_HISTORY_MS = 10 * 60_000

/**
 * `health:watch` pone las muestras rápidas durante `HEALTH_WATCH_LEASE_MS`; la interfaz lo renueva cada
 * `HEALTH_WATCH_RENEW_MS` mientras la tarjeta o el detalle de la máquina están abiertos. Vence solo: un visor que se
 * cierra no deja el muestreo rápido puesto.
 */
export const HEALTH_WATCH_LEASE_MS = 10_000
export const HEALTH_WATCH_RENEW_MS = 4_000

// ── Umbrales ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Un umbral con dos niveles. `above`: alerta con el valor igual o por encima; `below`: por debajo. Para volver a bajar
 * de nivel hace falta pasar el umbral por `hysteresis` (así no parpadea con un valor que baila en el límite).
 */
export interface HealthThreshold {
  direction: 'above' | 'below'
  warn: number
  critical: number
  hysteresis: number
}

/** Los umbrales (más adelante, configurables). */
export const HEALTH_THRESHOLDS: Readonly<Record<HealthMetric, HealthThreshold>> = {
  /** °C. */
  'cpu-temp': { direction: 'above', warn: 85, critical: 95, hysteresis: 5 },
  'gpu-temp': { direction: 'above', warn: 85, critical: 95, hysteresis: 5 },
  /** % de RAM en uso. */
  ram: { direction: 'above', warn: 90, critical: 95, hysteresis: 3 },
  /** % libre de cada disco. */
  disk: { direction: 'below', warn: 10, critical: 5, hysteresis: 2 }
}

/** Muestras seguidas en el nuevo nivel para subir a él: un pico suelto no avisa. Bajar es al momento. */
export const HEALTH_ALERT_CONFIRM_SAMPLES = 2

const RANK: Record<HealthLevel | 'ok', number> = { ok: 0, warn: 1, critical: 2 }

export function levelRank(level: HealthLevel | null): number {
  return RANK[level ?? 'ok']
}

/** El nivel que toca a `value` viniendo de `current`, con la histéresis para bajar. */
export function levelWithHysteresis(
  current: HealthLevel | null,
  value: number,
  threshold: HealthThreshold
): HealthLevel | null {
  const { direction, hysteresis } = threshold
  const reaches = (limit: number): boolean => (direction === 'above' ? value >= limit : value < limit)
  const clears = (limit: number): boolean =>
    direction === 'above' ? value < limit - hysteresis : value >= limit + hysteresis
  if (reaches(threshold.critical)) return 'critical'
  if (current === 'critical' && !clears(threshold.critical)) return 'critical'
  if (reaches(threshold.warn)) return 'warn'
  if (current !== null && !clears(threshold.warn)) return 'warn'
  return null
}

interface TrackedAlert {
  level: HealthLevel | null
  /** Muestras seguidas por encima del nivel actual y el menor nivel visto en ellas. */
  pending: { level: HealthLevel; count: number } | null
}

/** Lo que se vigila de una muestra: clave, métrica, valor y a qué se refiere. */
function watchedValues(reading: HealthReading): { key: string; metric: HealthMetric; value: number; target: string | null }[] {
  const values: { key: string; metric: HealthMetric; value: number; target: string | null }[] = []
  if (reading.cpu.temp !== null) values.push({ key: 'cpu-temp', metric: 'cpu-temp', value: reading.cpu.temp, target: null })
  const names = new Map<string, number>()
  for (const gpu of reading.gpus) {
    // Dos GPU iguales: la segunda lleva su número.
    const seen = (names.get(gpu.name) ?? 0) + 1
    names.set(gpu.name, seen)
    const name = seen > 1 ? `${gpu.name} (${seen})` : gpu.name
    if (gpu.temp !== null) values.push({ key: `gpu-temp:${name}`, metric: 'gpu-temp', value: gpu.temp, target: name })
  }
  const memory = reading.memory
  if (memory && memory.total > 0) {
    values.push({ key: 'ram', metric: 'ram', value: (memory.used / memory.total) * 100, target: null })
  }
  for (const disk of reading.disks) {
    if (disk.total > 0) {
      values.push({ key: `disk:${disk.name}`, metric: 'disk', value: (disk.free / disk.total) * 100, target: disk.name })
    }
  }
  return values
}

/**
 * Alertas de una máquina con su histéresis: para subir de nivel hacen falta `confirmSamples` muestras seguidas;
 * para bajar, pasar el umbral por su margen. Lo que deja de medirse (un disco que ya no está) se olvida.
 *
 * La primera muestra toma su nivel tal cual (no hay con qué confirmarlo): al arrancar el anfitrión con un disco ya casi
 * lleno, la alerta está desde la primera muestra y el visor la adopta sin notificar un «cruce». Lo que aparece después
 * (una GPU que despierta, un disco nuevo) sí necesita la confirmación.
 */
export class HealthAlertTracker {
  private readonly tracked = new Map<string, TrackedAlert>()
  private first = true

  constructor(
    private readonly thresholds: Readonly<Record<HealthMetric, HealthThreshold>> = HEALTH_THRESHOLDS,
    private readonly confirmSamples = HEALTH_ALERT_CONFIRM_SAMPLES
  ) {}

  /** Las alertas activas tras esta muestra. */
  update(reading: HealthReading): HealthAlert[] {
    const alerts: HealthAlert[] = []
    const seen = new Set<string>()
    for (const { key, metric, value, target } of watchedValues(reading)) {
      seen.add(key)
      const state = this.tracked.get(key) ?? { level: null, pending: null }
      const next = levelWithHysteresis(state.level, value, this.thresholds[metric])
      if (!this.first && levelRank(next) > levelRank(state.level)) {
        // `next` no es null aquí: está por encima del nivel actual.
        const wanted = next as HealthLevel
        const pendingLevel =
          state.pending && levelRank(state.pending.level) < levelRank(wanted) ? state.pending.level : wanted
        const count = (state.pending?.count ?? 0) + 1
        if (count >= this.confirmSamples) {
          state.level = pendingLevel
          state.pending = null
        } else {
          state.pending = { level: pendingLevel, count }
        }
      } else {
        state.level = next
        state.pending = null
      }
      this.tracked.set(key, state)
      if (state.level) alerts.push({ key, metric, level: state.level, value: Math.round(value), target })
    }
    for (const key of [...this.tracked.keys()]) if (!seen.has(key)) this.tracked.delete(key)
    this.first = false
    return alerts
  }
}

/** El nivel más alto de las alertas; null si no hay ninguna. */
export function worstLevel(alerts: readonly HealthAlert[]): HealthLevel | null {
  let worst: HealthLevel | null = null
  for (const alert of alerts) if (levelRank(alert.level) > levelRank(worst)) worst = alert.level
  return worst
}

/** El punto de la gráfica de una muestra. */
export function healthPointOf(health: HealthReading): HealthPoint {
  const memory = health.memory
  return {
    at: health.at,
    cpu: health.cpu.usage,
    ram: memory && memory.total > 0 ? (memory.used / memory.total) * 100 : null,
    rx: health.net.rxRate,
    tx: health.net.txRate
  }
}

// ── Lectura de lo que llega de otra máquina ──────────────────────────────────────────────────────────────

/** Límites de lo que se acepta de un anfitrión (lo demás se descarta). */
const MAX_ITEMS = 32
const MAX_TEXT = 200
const MAX_HISTORY = 2000

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function nonNegative(value: unknown): number | null {
  const n = num(value)
  return n !== null && n >= 0 ? n : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, MAX_TEXT) : null
}

function list<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return []
  const out: T[] = []
  for (const item of value.slice(0, MAX_ITEMS)) {
    const parsed = parse(item)
    if (parsed !== null) out.push(parsed)
  }
  return out
}

function oneOf<T extends string>(value: unknown, options: readonly T[]): T | null {
  return typeof value === 'string' && (options as readonly string[]).includes(value) ? (value as T) : null
}

function parseGpu(value: unknown): GpuHealth | null {
  const r = record(value)
  const name = text(r?.['name'])
  if (!r || !name) return null
  return {
    name,
    usage: nonNegative(r['usage']),
    temp: num(r['temp']),
    memUsed: nonNegative(r['memUsed']),
    memTotal: nonNegative(r['memTotal']),
    sleeping: r['sleeping'] === true
  }
}

function parseDisk(value: unknown): DiskHealth | null {
  const r = record(value)
  const name = text(r?.['name'])
  const free = nonNegative(r?.['free'])
  const total = nonNegative(r?.['total'])
  if (!r || !name || free === null || total === null) return null
  return { name, label: text(r['label']), free, total }
}

function parseAlert(value: unknown): HealthAlert | null {
  const r = record(value)
  const key = text(r?.['key'])
  const metric = oneOf(r?.['metric'], HEALTH_METRICS)
  const level = oneOf(r?.['level'], HEALTH_LEVELS)
  const alertValue = num(r?.['value'])
  if (!r || !key || !metric || !level || alertValue === null) return null
  return { key, metric, level, value: alertValue, target: text(r['target']) }
}

function parseAdapter(value: unknown): NetAdapterHealth | null {
  const r = record(value)
  const name = text(r?.['name'])
  if (!r || !name) return null
  return {
    name,
    description: text(r['description']),
    kind: oneOf(r['kind'], NET_LINK_KINDS),
    linkBps: nonNegative(r['linkBps'])
  }
}

function parsePower(value: unknown): PowerHealth | null {
  const r = record(value)
  if (!r) return null
  const ac = typeof r['ac'] === 'boolean' ? r['ac'] : null
  const battery = nonNegative(r['battery'])
  return { ac, battery: battery !== null && battery <= 100 ? battery : null }
}

/** Una muestra de `machine:health` (o de `health:get`); null si no se entiende. */
export function parseMachineHealth(value: unknown): MachineHealth | null {
  const r = record(value)
  const at = num(r?.['at'])
  if (!r || at === null) return null
  const cpu = record(r['cpu'])
  const memory = record(r['memory'])
  const net = record(r['net'])
  const used = nonNegative(memory?.['used'])
  const total = nonNegative(memory?.['total'])
  const power = parsePower(r['power'])
  return {
    at,
    cpu: {
      usage: nonNegative(cpu?.['usage']),
      temp: num(cpu?.['temp']),
      model: text(cpu?.['model']),
      cores: nonNegative(cpu?.['cores'])
    },
    gpus: list(r['gpus'], parseGpu),
    memory: used !== null && total !== null ? { used, total } : null,
    disks: list(r['disks'], parseDisk),
    net: {
      rxRate: nonNegative(net?.['rxRate']),
      txRate: nonNegative(net?.['txRate']),
      adapter: parseAdapter(net?.['adapter']),
      latencyMs: nonNegative(net?.['latencyMs'])
    },
    // Solo si viene (un anfitrión anterior no lo manda).
    ...(power ? { power } : {}),
    alerts: list(r['alerts'], parseAlert)
  }
}

function parsePoint(value: unknown): HealthPoint | null {
  const r = record(value)
  const at = num(r?.['at'])
  if (!r || at === null) return null
  return { at, cpu: nonNegative(r['cpu']), ram: nonNegative(r['ram']), rx: nonNegative(r['rx']), tx: nonNegative(r['tx']) }
}

/** La respuesta de `health:get`; null si no se entiende. */
export function parseHealthSnapshot(value: unknown): HealthSnapshot | null {
  const r = record(value)
  if (!r) return null
  const history = Array.isArray(r['history']) ? r['history'].slice(-MAX_HISTORY) : []
  return {
    current: r['current'] === null ? null : parseMachineHealth(r['current']),
    history: history.map(parsePoint).filter((p): p is HealthPoint => p !== null)
  }
}
