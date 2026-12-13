// Lectura de lo que da el sistema para la disponibilidad (`@shared/availability`): la línea JSON del PowerShell
// (`availabilityProbe.ps1`), la salida de `powercfg` y el registro de arranques del anfitrión. Todo puro: sin procesos
// ni reloj (lo que depende de la hora la recibe).

import { POWER_SETTINGS } from '@shared/availability'
import type {
  ArsoState,
  BitLockerState,
  BootCause,
  BootRecord,
  PowerSettings,
  PowerSettingValue,
  PowerSource,
  StandbyDay,
  StandbyReason
} from '@shared/availability'

// ── Muestra del PowerShell ────────────────────────────────────────────────────────────────────────────────────

export type ProbeEventKind = 'b' | 'r' | 'u' | 'l' | 'o' | 's' | 'w' | 'p'

export interface ProbeEvent {
  kind: ProbeEventKind
  at: number
  /** `r`: el programa; `s`: el motivo; `p`: 1 corriente, 0 batería. */
  data: string | number | null
}

export interface AvailabilityProbe {
  rebootPending: boolean | null
  activeHours: { start: number; end: number } | null
  arso: ArsoState | null
  bitlocker: BitLockerState | null
  runKey: boolean | null
  approved: boolean | null
  source: PowerSource | null
  batteryPercent: number | null
  /** Ordenados por hora. */
  events: ProbeEvent[]
}

const EVENT_KINDS: readonly ProbeEventKind[] = ['b', 'r', 'u', 'l', 'o', 's', 'w', 'p']
const MAX_EVENTS = 10_000

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Una fila suelta o una lista de filas (ConvertTo-Json de PowerShell 5.1 desenvuelve la lista de una sola fila). */
function rows(value: unknown): unknown[][] {
  if (!Array.isArray(value)) return []
  if (value.length > 0 && !Array.isArray(value[0])) return [value]
  return value.filter((row): row is unknown[] => Array.isArray(row))
}

/** El nombre de un programa tal cual, si parece uno (`MoUsoCoreWorker.exe`); null si no. */
export function programName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  return /^[\w .()-]{1,80}$/.test(name) ? name : null
}

/** `System.Volume.BitLockerProtection`: 1 y 6 activo (6, bloqueado), 2 y 8 sin activar, 3 y 4 cambiando, 5 en pausa. */
export function bitlockerState(value: number | null): BitLockerState | null {
  switch (value) {
    case 1:
    case 6:
      return 'on'
    case 2:
    case 8:
      return 'off'
    case 3:
    case 4:
      return 'changing'
    case 5:
      return 'suspended'
    default:
      return null
  }
}

/** La salida del PowerShell; null si no es JSON o no es una lectura. */
export function parseAvailabilityProbe(text: string): AvailabilityProbe | null {
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, '').trim())
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  const r = data as Record<string, unknown>

  const reboot = Array.isArray(r['reboot']) ? r['reboot'].map(finite) : []
  const [com, wu, cbs] = reboot
  const rebootPending =
    com === 1 || wu === 1 || cbs === 1 ? true : com === 0 || wu === 0 || cbs === 0 ? false : null

  const hours = Array.isArray(r['hours']) ? r['hours'].map(finite) : null
  const isHour = (h: number | null | undefined): h is number => h !== null && h !== undefined && h >= 0 && h <= 23
  const activeHours = hours && isHour(hours[0]) && isHour(hours[1]) ? { start: hours[0], end: hours[1] } : null

  const arsoRow = Array.isArray(r['arso']) ? r['arso'].map(finite) : null
  const arso: ArsoState | null = !arsoRow
    ? null
    : arsoRow[0] === 1
      ? 'policy-off'
      : arsoRow[1] === 1
        ? 'opted-out'
        : 'on'

  const run = Array.isArray(r['run']) ? r['run'].map(finite) : null
  const runKey = run && (run[0] === 0 || run[0] === 1) ? run[0] === 1 : null
  // StartupApproved: un primer byte par, activado; impar, desactivado. Sin el valor (-1), activado (Windows no lo
  // escribe hasta que alguien lo toca).
  const approvedByte = run ? (run[1] ?? null) : null
  const approved = approvedByte === null ? null : approvedByte < 0 ? true : approvedByte % 2 === 0

  const power = Array.isArray(r['pwr']) ? r['pwr'].map(finite) : null
  const line = power?.[0] ?? null
  const charge = power?.[1] ?? null
  const status = power?.[2] ?? null
  const noBattery = status !== null && status !== 255 && (status & 128) !== 0
  const source: PowerSource | null = line === 1 ? 'ac' : line === 0 ? 'battery' : null
  const batteryPercent = !noBattery && charge !== null && charge >= 0 && charge <= 1 ? Math.round(charge * 100) : null

  const events: ProbeEvent[] = []
  for (const row of rows(r['ev']).slice(0, MAX_EVENTS)) {
    const kind = EVENT_KINDS.find((k) => k === row[0])
    const at = finite(row[1])
    if (!kind || at === null) continue
    const raw = row[2]
    const data = kind === 'r' ? programName(raw) : typeof raw === 'number' && Number.isFinite(raw) ? raw : null
    events.push({ kind, at, data })
  }
  events.sort((a, b) => a.at - b.at)

  return {
    rebootPending,
    activeHours,
    arso,
    bitlocker: bitlockerState(finite(r['bitlocker'])),
    runKey,
    approved,
    source,
    batteryPercent,
    events
  }
}

// ── Arranques ─────────────────────────────────────────────────────────────────────────────────────────────

/** Los programas de Windows Update que piden el reinicio (en minúsculas). */
const UPDATE_PROGRAMS = new Set([
  'mousocoreworker.exe',
  'trustedinstaller.exe',
  'usoclient.exe',
  'wuauclt.exe',
  'musnotification.exe',
  'musnotificationux.exe'
])
/** Los del menú Inicio, la pantalla de inicio de sesión, Configuración y `shutdown` (en minúsculas). */
const USER_PROGRAMS = new Set([
  'explorer.exe',
  'startmenuexperiencehost.exe',
  'shellexperiencehost.exe',
  'shellhost.exe',
  'winlogon.exe',
  'logonui.exe',
  'shutdown.exe',
  'systemsettings.exe',
  'systemsettingsadminflows.exe'
])

/** Por quién se reinició, por el programa que lo pidió. */
export function causeOfProgram(program: string | null): BootCause {
  if (!program) return 'unknown'
  const name = program.toLowerCase()
  if (UPDATE_PROGRAMS.has(name)) return 'update'
  if (USER_PROGRAMS.has(name)) return 'user'
  return 'other'
}

/** Un apagado inesperado se anota al arrancar otra vez (Kernel-Power 41, EventLog 6008): hasta esto después. */
const UNEXPECTED_AFTER_BOOT_MS = 10 * 60_000
/** Un cierre de sesión hasta esto antes del arranque (sin reinicio pedido) es del apagado: la sesión seguía abierta. */
const LOGOFF_BEFORE_BOOT_MS = 5 * 60_000
/** Un arranque del registro y el que apunta el anfitrión son el mismo si se separan menos de esto. */
export const SAME_BOOT_MS = 3 * 60_000

/** Lo que apunta el anfitrión al arrancar (`logs/boots.jsonl`): cuándo arrancó Windows y cuándo él. */
export interface HostStart {
  boot: number
  host: number
}

/**
 * Los arranques del registro del sistema, del más reciente al más antiguo (como mucho `max`), con su causa, si había
 * sesión abierta al apagar (ARSO solo entra si la había), cuándo se abrió sesión y cuándo arrancó el anfitrión.
 */
export function bootHistory(events: readonly ProbeEvent[], hostStarts: readonly HostStart[], max: number): BootRecord[] {
  const sorted = [...events].sort((a, b) => a.at - b.at)
  const boots = sorted.filter((e) => e.kind === 'b').map((e) => e.at)
  const records: BootRecord[] = []
  for (let i = 0; i < boots.length; i++) {
    const at = boots[i] as number
    const previous = i > 0 ? (boots[i - 1] as number) : null
    const next = i + 1 < boots.length ? (boots[i + 1] as number) : Number.POSITIVE_INFINITY
    const before = sorted.filter((e) => e.at < at && (previous === null || e.at > previous))
    const request = [...before].reverse().find((e) => e.kind === 'r') ?? null
    const unexpected = sorted.some((e) => e.kind === 'u' && e.at >= at && e.at <= at + UNEXPECTED_AFTER_BOOT_MS)
    const by = request && typeof request.data === 'string' ? request.data : null
    const cause: BootCause = unexpected ? 'unexpected' : request ? causeOfProgram(by) : 'unknown'

    let sessionOpen: boolean | null = null
    if (previous !== null) {
      const last = [...before].reverse().find((e) => e.kind === 'l' || e.kind === 'o') ?? null
      if (!last) sessionOpen = false
      else if (last.kind === 'l') sessionOpen = true
      else sessionOpen = last.at >= (request ? request.at - 60_000 : at - LOGOFF_BEFORE_BOOT_MS)
    }

    const session = sorted.find((e) => e.kind === 'l' && e.at >= at && e.at < next) ?? null
    const host = hostStarts.find((s) => Math.abs(s.boot - at) <= SAME_BOOT_MS && s.host >= at - SAME_BOOT_MS && s.host < next)
    records.push({
      at,
      cause,
      by: unexpected ? null : by,
      sessionOpen,
      sessionAt: session?.at ?? null,
      hostAt: host?.host ?? null
    })
  }
  return records.reverse().slice(0, max)
}

// ── Esperas modernas ──────────────────────────────────────────────────────────────────────────────────────

/** Motivo de entrada (Kernel-Power 506, `POWER_MONITOR_REQUEST_REASON`). */
export function standbyReason(code: number | null): StandbyReason {
  switch (code) {
    case 12: // Idle Timeout
    case 21: // System Idle
      return 'idle'
    case 15: // Lid
      return 'lid'
    case 1: // Power Button
    case 14: // Sleep Button
      return 'button'
    case 53: // Battery Pre-Critical
    case 55: // Austerity Battery Drain Budget Exceeded
    case 56: // Doze S4
      return 'battery'
    default:
      return 'other'
  }
}

/** Una salida y la siguiente entrada más cerca que esto son un despertar breve: la misma espera. */
const STANDBY_WAKE_GAP_MS = 3 * 60_000

/** `AAAA-MM-DD` del día de `ms` en la hora de esta máquina. */
export function dayKey(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Las 0:00 del día de `ms` (hora de esta máquina). */
function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Las 0:00 del día siguiente (con el cambio de hora, 23 o 25 h después). */
function nextDay(dayStart: number): number {
  const d = new Date(dayStart)
  d.setDate(d.getDate() + 1)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * Las esperas de los últimos `days` días (hoy incluido), de hoy hacia atrás. Una espera con despertares breves por
 * medio cuenta una vez (con el motivo de la primera entrada); el tiempo es solo el que estuvo en espera, repartido
 * entre los días que toca. Una entrada sin salida (o la de ahora mismo) se cierra en `now`.
 */
export function standbyDays(events: readonly ProbeEvent[], now: number, days: number): StandbyDay[] {
  const sorted = events.filter((e) => e.kind === 's' || e.kind === 'w' || e.kind === 'b').sort((a, b) => a.at - b.at)
  const spans: { from: number; to: number; first: boolean; reason: StandbyReason }[] = []
  let open: ProbeEvent | null = null
  let lastExit: number | null = null
  for (const event of sorted) {
    if (event.kind === 's') {
      if (open) continue
      const first = lastExit === null || event.at - lastExit > STANDBY_WAKE_GAP_MS
      open = event
      spans.push({ from: event.at, to: Number.NaN, first, reason: standbyReason(typeof event.data === 'number' ? event.data : null) })
    } else if (open) {
      // Una salida, o un arranque (se apagó en espera): ahí acaba.
      const span = spans[spans.length - 1]
      if (span) span.to = event.at
      open = null
      lastExit = event.kind === 'w' ? event.at : null
    } else if (event.kind === 'b') {
      lastExit = null
    }
  }
  const lastSpan = spans[spans.length - 1]
  if (open && lastSpan) lastSpan.to = Math.max(lastSpan.from, now)

  const today = startOfDay(now)
  const result: StandbyDay[] = []
  let dayStart = today
  for (let i = 0; i < days; i++) {
    result.push({ day: dayKey(dayStart), count: 0, ms: 0, reasons: {} })
    const previous = new Date(dayStart)
    previous.setDate(previous.getDate() - 1)
    previous.setHours(0, 0, 0, 0)
    dayStart = previous.getTime()
  }
  const byDay = new Map(result.map((d) => [d.day, d]))

  for (const span of spans) {
    if (!Number.isFinite(span.to) || span.to <= span.from) continue
    if (span.first) {
      const day = byDay.get(dayKey(span.from))
      if (day) {
        day.count++
        day.reasons[span.reason] = (day.reasons[span.reason] ?? 0) + 1
      }
    }
    // El tiempo, repartido entre los días que toca.
    let from = span.from
    while (from < span.to) {
      const end = Math.min(span.to, nextDay(startOfDay(from)))
      const day = byDay.get(dayKey(from))
      if (day) day.ms += end - from
      from = end
    }
  }
  return result
}

/**
 * Desde cuándo va con batería: el último cambio a batería (Kernel-Power 105) si es de este arranque; si no hay ninguno
 * de este arranque y va con batería, desde que arrancó. null con corriente o si no se sabe.
 */
export function onBatterySince(events: readonly ProbeEvent[], source: PowerSource | null, lastBootAt: number | null): number | null {
  if (source !== 'battery') return null
  const change = [...events].reverse().find((e) => e.kind === 'p') ?? null
  if (change && change.data === 0 && (lastBootAt === null || change.at >= lastBootAt)) return change.at
  return lastBootAt
}

// ── powercfg ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Valor con corriente y con batería de `powercfg /qh <plan> <subgrupo> <ajuste>`. La salida va en el idioma del sistema,
 * pero los índices son hexadecimales y siempre en el mismo orden: los dos últimos son el de corriente alterna (AC) y el
 * de corriente continua (DC). Los de antes (mínimo, máximo, incremento) también van en hexadecimal; las opciones de un
 * ajuste de lista, en decimal sin `0x`.
 */
export function parsePowercfgSetting(output: string): PowerSettingValue {
  const values = [...output.matchAll(/0x([0-9a-f]{8})\b/gi)].map((m) => parseInt(m[1] as string, 16))
  if (values.length < 2) return { ac: null, dc: null }
  return { ac: values[values.length - 2] ?? null, dc: values[values.length - 1] ?? null }
}

/** GUID del plan activo en la salida de `powercfg /getactivescheme`; null si no está. */
export function parseActiveScheme(output: string): string | null {
  const match = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i.exec(output)
  return match?.[1]?.toLowerCase() ?? null
}

/** Todos los ajustes del perfil sin leer (cuando `powercfg` no está). */
export function emptyPowerSettings(): PowerSettings {
  const out = {} as PowerSettings
  for (const { id } of POWER_SETTINGS) out[id] = { ac: null, dc: null }
  return out
}

// ── Registro de arranques del anfitrión ───────────────────────────────────────────────────────────────────────

/** Las líneas de `logs/boots.jsonl` que se entienden (lo demás se ignora). */
export function parseHostStarts(text: string): HostStart[] {
  const out: HostStart[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line) as Record<string, unknown>
      const boot = finite(value?.['boot'])
      const host = finite(value?.['host'])
      if (boot !== null && host !== null) out.push({ boot, host })
    } catch {
      // Una línea rota (p. ej. cortada al apagar): fuera.
    }
  }
  return out
}
