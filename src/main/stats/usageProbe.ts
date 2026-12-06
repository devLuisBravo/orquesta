// Límites de la cuenta (5 h y 7 d) sin agentes vivos: `claude -p /usage --output-format json` es un
// comando local (sin modelo, sin coste). Se interpreta el texto de `result` y nada más: la salida cruda
// trae datos de la sesión (`credential_expires_at`, ...) y nunca se registra ni se guarda.

import { execFile } from 'node:child_process'
import type { RateLimitWindow, RateLimits } from '@shared/types'
import { buildExecCommand } from '../agents/buildArgs'
import type { Env } from '../env/shellEnv'

export const USAGE_TIMEOUT_MS = 20_000
/** Cada cuánto se consulta mientras la status line no traiga límites. */
export const USAGE_INTERVAL_MS = 5 * 60_000
/** Margen tras un `resetsAt` conocido antes de volver a consultar. */
export const RESET_GRACE_MS = 30_000
const MIN_DELAY_MS = 5_000

/**
 * Argumentos. `--setting-sources project` deja fuera los settings del usuario (y sus hooks); el cwd es
 * una carpeta vacía de la app, así que tampoco hay settings de proyecto. `/usage` sigue respondiendo.
 */
export const USAGE_ARGS = ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--setting-sources', 'project']

export type UsageWindows = Omit<RateLimits, 'updatedAt'>

// ---------------------------------------------------------------------------------------------------
// Hora de pared en una zona IANA → epoch, con Intl (sin librerías).

interface Wall {
  year: number
  month: number // 1-12
  day: number
  hour: number
  minute: number
}

function zoneFormatter(timeZone: string): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric'
    })
  } catch {
    return null
  }
}

function wallAt(fmt: Intl.DateTimeFormat, epochMs: number): Wall {
  const parts: Record<string, number> = {}
  for (const p of fmt.formatToParts(new Date(epochMs))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value)
  }
  return {
    year: parts['year'] ?? 1970,
    month: parts['month'] ?? 1,
    day: parts['day'] ?? 1,
    hour: (parts['hour'] ?? 0) % 24,
    minute: parts['minute'] ?? 0
  }
}

const wallUtc = (w: Wall): number => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute)

/** Desfase de la zona (ms) en ese instante. */
function offsetAt(fmt: Intl.DateTimeFormat, epochMs: number): number {
  const truncated = Math.floor(epochMs / 60_000) * 60_000
  return wallUtc(wallAt(fmt, truncated)) - truncated
}

function wallToEpoch(w: Wall, fmt: Intl.DateTimeFormat | null): number {
  if (!fmt) return new Date(w.year, w.month - 1, w.day, w.hour, w.minute).getTime()
  const guess = wallUtc(w)
  const first = guess - offsetAt(fmt, guess)
  const second = guess - offsetAt(fmt, first)
  return second
}

function nowWall(fmt: Intl.DateTimeFormat | null, nowMs: number): Wall {
  if (fmt) return wallAt(fmt, nowMs)
  const d = new Date(nowMs)
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes() }
}

// ---------------------------------------------------------------------------------------------------
// Texto de `/usage`.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

const RESET_RE =
  /^(?:([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\s*,?\s*(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?\s*(?:\(([^()]+)\))?\s*$/i

/** «Dec 4, 12:40am (Europe/Madrid)», «11am», «Dec 4 at 15:00»… → epoch en segundos, o null si no se entiende. */
export function parseResetTime(text: string, nowMs: number): number | null {
  const m = RESET_RE.exec(text.trim())
  if (!m) return null
  const [, monthName, dayText, yearText, hourText, minuteText, ampm, zone] = m
  let hour = Number(hourText)
  const minute = minuteText ? Number(minuteText) : 0
  if (minute > 59) return null
  if (ampm) {
    if (hour < 1 || hour > 12) return null
    const pm = ampm.toLowerCase().startsWith('p')
    hour = (hour % 12) + (pm ? 12 : 0)
  } else if (hour > 23) {
    return null
  }

  let fmt: Intl.DateTimeFormat | null = null
  if (zone) {
    fmt = zoneFormatter(zone.trim())
    if (!fmt) return null
  }
  const today = nowWall(fmt, nowMs)

  const candidates: Wall[] = []
  if (monthName) {
    const month = MONTHS.indexOf(monthName.slice(0, 3).toLowerCase()) + 1
    const day = Number(dayText)
    if (month === 0 || day < 1 || day > 31) return null
    const years = yearText ? [Number(yearText)] : [today.year, today.year + 1]
    for (const year of years) candidates.push({ year, month, day, hour, minute })
  } else {
    // Sin fecha: hoy o mañana (el día siguiente se calcula en UTC para no depender de la zona local).
    for (const add of [0, 1]) {
      const d = new Date(Date.UTC(today.year, today.month - 1, today.day + add))
      candidates.push({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour, minute })
    }
  }

  const epochs = candidates.map((w) => wallToEpoch(w, fmt)).filter((e) => Number.isFinite(e))
  if (epochs.length === 0) return null
  // La más cercana en el futuro; con un año explícito, se acepta tal cual.
  const future = epochs.filter((e) => e > nowMs).sort((a, b) => a - b)
  const chosen = future[0] ?? (yearText ? epochs[0] : undefined)
  return chosen === undefined ? null : Math.floor(chosen / 1000)
}

const LINE_RE = /^\s*(Current session|Current week \(all models\))\s*:\s*(\d+(?:\.\d+)?)\s*%\s*used\b(.*)$/gim

function parseWindow(percentText: string, rest: string, nowMs: number): RateLimitWindow | null {
  const used = Number(percentText)
  if (!Number.isFinite(used)) return null
  const reset = /\bresets?\s+(.+)$/i.exec(rest)
  if (!reset?.[1]) return null
  const resetsAt = parseResetTime(reset[1], nowMs)
  if (resetsAt === null) return null
  return { usedPercentage: Math.min(100, Math.max(0, used)), resetsAt }
}

/**
 * «Current session» → 5 h, «Current week (all models)» → 7 d. Línea ausente o ilegible → esa ventana null.
 * Si no se reconoce ninguna, null (no se toca lo que hay).
 */
export function parseUsageText(text: string, nowMs: number): UsageWindows | null {
  let fiveHour: RateLimitWindow | null = null
  let sevenDay: RateLimitWindow | null = null
  for (const m of text.matchAll(LINE_RE)) {
    const [, label, percent, rest] = m
    if (!label || !percent) continue
    const window = parseWindow(percent, rest ?? '', nowMs)
    if (label.toLowerCase().startsWith('current session')) fiveHour = fiveHour ?? window
    else sevenDay = sevenDay ?? window
  }
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null
}

/** La salida JSON de `claude -p /usage`: solo se mira `result` (texto). */
export function parseUsageOutput(stdout: string, nowMs: number): UsageWindows | null {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  let obj: unknown
  try {
    obj = JSON.parse(stdout.slice(start, end + 1))
  } catch {
    return null
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return null
  const o = obj as Record<string, unknown>
  if (o['is_error'] === true || typeof o['result'] !== 'string') return null
  return parseUsageText(o['result'], nowMs)
}

// ---------------------------------------------------------------------------------------------------
// Ejecución.

export type UsageCaptureFn = (
  file: string,
  args: string[],
  options: { env: Env; cwd: string; timeout: number; verbatim: boolean }
) => Promise<string>

export const execUsageCapture: UsageCaptureFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        env: options.env,
        cwd: options.cwd,
        timeout: options.timeout,
        encoding: 'utf8',
        windowsHide: true,
        windowsVerbatimArguments: options.verbatim,
        maxBuffer: 1024 * 1024
      },
      (error, stdout) => {
        // Sin mensaje con la salida: nunca se registra.
        if (error && (typeof error.code !== 'number' || error.killed || !stdout)) {
          reject(new Error('claude /usage falló'))
          return
        }
        resolve(stdout)
      }
    )
  })

export async function probeUsage(
  claudePath: string,
  env: Env,
  cwd: string,
  options: { platform?: NodeJS.Platform; capture?: UsageCaptureFn; now?: () => number } = {}
): Promise<UsageWindows | null> {
  const platform = options.platform ?? process.platform
  const capture = options.capture ?? execUsageCapture
  const now = options.now ?? Date.now
  const cmd = buildExecCommand(claudePath, USAGE_ARGS, platform, env['ComSpec'] ?? env['COMSPEC'])
  try {
    const stdout = await capture(cmd.file, cmd.args, { env, cwd, timeout: USAGE_TIMEOUT_MS, verbatim: cmd.verbatim })
    return parseUsageOutput(stdout, now())
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------------
// Cadencia.

export interface UsagePollerDeps {
  /** Cuentas que se consultan (las que tienen sesión), en orden. */
  accounts(): string[]
  /** Consulta `/usage` con el entorno de esa cuenta; null si no hay `claude`, falla o no se entiende. */
  probe(accountId: string): Promise<UsageWindows | null>
  apply(accountId: string, windows: UsageWindows): void
  /** Última vez (ms) que la status line de un agente de esa cuenta trajo `rate_limits`, o null. */
  lastStatusLineMs(accountId: string): number | null
  /** Los `resetsAt` conocidos de esa cuenta (epoch en segundos), también los recién vencidos. */
  knownResets(accountId: string): number[]
  now?: () => number
}

/**
 * Por cuenta: consulta al arrancar y luego cada 5 min mientras la status line de esa cuenta no haya traído
 * límites en los últimos 5 min; además, poco después de cada `resetsAt` conocido de la cuenta (aunque su
 * status line sea reciente). Las cuentas se consultan de una en una, nunca dos consultas a la vez; los
 * fallos se ignoran (se conserva lo último).
 */
export class UsagePoller {
  private timer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private rerun = false
  private stopped = true
  /** Última consulta (ms) de cada cuenta. */
  private readonly lastProbe = new Map<string, number>()
  private readonly now: () => number

  constructor(private readonly deps: UsagePollerDeps) {
    this.now = deps.now ?? Date.now
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    void this.run(true)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** Repasa ya las cuentas: las que nunca se han consultado (p. ej. recién iniciada su sesión) se consultan. */
  kick(): void {
    if (this.stopped) return
    if (this.running) {
      this.rerun = true
      return
    }
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    void this.run(false)
  }

  /** La cuenta se quitó o cerró sesión: si vuelve, se consulta como nueva. */
  forget(accountId: string): void {
    this.lastProbe.delete(accountId)
  }

  /** Delay hasta la próxima comprobación: el intervalo o, si llega antes, un reset conocido (+ margen) de alguna cuenta. */
  nextDelay(): number {
    const nowMs = this.now()
    let delay = USAGE_INTERVAL_MS
    for (const accountId of this.deps.accounts()) {
      for (const resetsAt of this.deps.knownResets(accountId)) {
        const due = resetsAt * 1000 + RESET_GRACE_MS - nowMs
        if (due > 0 && due < delay) delay = due
      }
    }
    return Math.max(MIN_DELAY_MS, delay)
  }

  private schedule(): void {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.run(false)
    }, this.nextDelay())
    this.timer.unref?.()
  }

  private statusLineFresh(accountId: string): boolean {
    const last = this.deps.lastStatusLineMs(accountId)
    return last !== null && this.now() - last < USAGE_INTERVAL_MS
  }

  /** ¿Toca consultar esta cuenta ahora? */
  private isDue(accountId: string, force: boolean): boolean {
    if (force) return true
    const last = this.lastProbe.get(accountId)
    if (last === undefined) return true
    const nowMs = this.now()
    // Un reset conocido pasó (con margen) desde la última consulta: se consulta aunque la status line sea reciente.
    for (const resetsAt of this.deps.knownResets(accountId)) {
      const due = resetsAt * 1000 + RESET_GRACE_MS
      if (due <= nowMs && due > last) return true
    }
    if (this.statusLineFresh(accountId)) return false
    // Margen: un repaso adelantado (por el reset de otra cuenta) no vuelve a consultar las demás.
    return nowMs - last >= USAGE_INTERVAL_MS - MIN_DELAY_MS
  }

  private async run(force: boolean): Promise<void> {
    if (this.running || this.stopped) return
    this.running = true
    try {
      for (const accountId of this.deps.accounts()) {
        if (this.stopped) break
        if (!this.isDue(accountId, force)) continue
        this.lastProbe.set(accountId, this.now())
        try {
          const windows = await this.deps.probe(accountId)
          if (windows && !this.stopped) this.deps.apply(accountId, windows)
        } catch {
          // Silencioso: se conserva lo último.
        }
      }
    } catch {
      // `accounts()` falló: se reintenta en el siguiente repaso.
    } finally {
      this.running = false
      if (this.rerun && !this.stopped) {
        this.rerun = false
        void this.run(false)
      } else {
        this.schedule()
      }
    }
  }
}
