// Registro de seguridad del anfitrión: `<userData>/logs/audit.log`, un objeto JSON por línea con su fecha (`at`, ISO
// en UTC). Recoge el emparejamiento, los rechazos de la escucha remota y los cambios de la energía del sistema (el perfil
// «oficina»):
// - código creado o anulado (por el usuario, por otro nuevo, por fallos o caducado);
// - intento de emparejar fallido (origen y motivo; nunca el código);
// - emparejado (dispositivo y origen) y revocado;
// - conexión rechazada por token (origen; nunca el token);
// - perfil de energía aplicado o restaurado (qué cambió y qué dispositivo lo pidió).
//
// - Sin secretos: cada evento tiene su lista cerrada de campos y solo esos se escriben, aunque quien llama pase un
//   objeto con más (p. ej. el mensaje `pair` entero). Los textos se recortan y pierden los caracteres de control.
// - Sin bloquear: stream de append. Al pasar de 1 MB se rota a `audit.1.log` (solo un respaldo, como `host.log`);
//   lo que llega mientras tanto espera en memoria.
// - Sin inundarlo: los intentos fallidos y los rechazos van a lo sumo 10 por minuto por origen. Los que sobran se
//   cuentan y la siguiente línea de ese origen lo dice (`suppressed`). Así nadie puede vaciar el historial a
//   base de rotaciones.
// - Si el archivo falla (disco lleno, permisos), se deja de escribir en él sin tirar el anfitrión.
//
// De `hostLog.ts` se reutilizan la carpeta (`logs/`) y `rotateLog`; el stream se abre y se cierra aquí porque
// `HostLog` escribe texto con nivel y rota solo al arrancar.

import { createWriteStream, promises as fs } from 'node:fs'
import type { WriteStream } from 'node:fs'
import { join } from 'node:path'
import type { ClientKind } from '@shared/protocol'
import type { RemoteScope, TailscaleIdentity } from './devices'
import { HOST_LOG_DIR, rotateLog } from './hostLog'
import type { PairFailReason } from './pairing'

export const AUDIT_LOG_FILE = 'audit.log'
export const AUDIT_LOG_BACKUP_FILE = 'audit.1.log'
export const AUDIT_LOG_MAX_BYTES = 1024 * 1024
/** Líneas por minuto y origen de los eventos que puede provocar cualquiera de la red. */
export const AUDIT_NOISY_PER_MINUTE = 10
/** Líneas que esperan en memoria mientras se rota (lo que pase de aquí se pierde). */
const MAX_PENDING_LINES = 1000
/** Orígenes recordados para el límite de líneas. */
const MAX_THROTTLED_KEYS = 1024
const MAX_TEXT_LENGTH = 200
const MINUTE_MS = 60_000
/** Tope para vaciar el log al cerrar (un stream atascado no puede impedir la salida). */
const CLOSE_TIMEOUT_MS = 2000

/** Por qué se anuló un código sin usarse. */
export type PairCodeCancelReason = 'user' | 'replaced' | 'exhausted' | 'expired'

export type AuditEvent =
  | { event: 'pair-code-created'; expiresAt: string }
  | { event: 'pair-code-cancelled'; reason: PairCodeCancelReason }
  | { event: 'pair-failed'; origin: string; reason: PairFailReason }
  | {
      event: 'paired'
      deviceId: string
      deviceName: string
      kind: ClientKind
      scope: RemoteScope
      origin: string | null
      /** Ya estaba emparejado con ese id: se sustituyó su token. */
      replaced: boolean
      tailscale: TailscaleIdentity | null
    }
  | { event: 'device-revoked'; deviceId: string; deviceName: string }
  | { event: 'auth-rejected'; origin: string }
  | {
      /** Perfil de energía «oficina» aplicado o restaurado (`availability/powerActions.ts`), desde cualquier visor. */
      event: 'power-profile'
      action: 'apply' | 'restore'
      /** Por ajuste, «antes→después» (con corriente): `{ display: '1800→0' }`. */
      changes: Record<string, string>
      /** El dispositivo emparejado que lo pidió; null, el visor de esta máquina. */
      deviceId: string | null
    }

export type AuditEventName = AuditEvent['event']

/** Quien anota eventos de seguridad (el registro real o uno falso en los tests). */
export interface AuditSink {
  record(event: AuditEvent): void
}

/** Campos que se escriben de cada evento: ningún otro sale al archivo. */
const FIELDS: { [E in AuditEvent as E['event']]: ReadonlyArray<Exclude<keyof E, 'event'>> } = {
  'pair-code-created': ['expiresAt'],
  'pair-code-cancelled': ['reason'],
  'pair-failed': ['origin', 'reason'],
  paired: ['deviceId', 'deviceName', 'kind', 'scope', 'origin', 'replaced', 'tailscale'],
  'device-revoked': ['deviceId', 'deviceName'],
  'auth-rejected': ['origin'],
  'power-profile': ['action', 'changes', 'deviceId']
}

/** Eventos que puede provocar cualquiera desde la red: con límite de líneas por origen. */
const NOISY: ReadonlySet<AuditEventName> = new Set<AuditEventName>(['pair-failed', 'auth-rejected'])

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g

function cleanText(text: string): string {
  return text.replace(CONTROL_CHARS, ' ').slice(0, MAX_TEXT_LENGTH)
}

/** Valores escalares tal cual (texto limpio y recortado); objetos, un nivel de campos escalares. */
function cleanValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return cleanText(value)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (depth === 0 && typeof value === 'object' && !Array.isArray(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = cleanValue(inner, depth + 1)
      if (cleaned !== undefined) out[cleanText(key)] = cleaned
    }
    return out
  }
  return undefined
}

/** La línea de un evento: fecha, nombre y solo sus campos permitidos. */
export function formatAuditLine(at: Date, event: AuditEvent, extra: { suppressed?: number } = {}): string {
  const line: Record<string, unknown> = { at: at.toISOString(), event: event.event }
  const source = event as unknown as Record<string, unknown>
  for (const field of FIELDS[event.event] as readonly string[]) {
    const value = cleanValue(source[field])
    if (value !== undefined) line[field] = value
  }
  if (extra.suppressed) line['suppressed'] = extra.suppressed
  return `${JSON.stringify(line)}\n`
}

export interface AuditLogPaths {
  dir: string
  file: string
  backup: string
}

export function auditLogPaths(userDataDir: string): AuditLogPaths {
  const dir = join(userDataDir, HOST_LOG_DIR)
  return { dir, file: join(dir, AUDIT_LOG_FILE), backup: join(dir, AUDIT_LOG_BACKUP_FILE) }
}

export interface AuditLogOptions {
  maxBytes?: number
  /** Reloj (ms desde 1970). */
  now?: () => number
}

interface Throttle {
  windowStart: number
  count: number
  suppressed: number
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await fs.stat(file)).size
  } catch {
    return 0
  }
}

/** Vacía y cierra un stream; resuelve como mucho a los `CLOSE_TIMEOUT_MS`. */
function endStream(stream: WriteStream | null): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!stream || stream.destroyed || stream.closed) return resolve()
    const timer = setTimeout(resolve, CLOSE_TIMEOUT_MS)
    stream.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
    stream.end()
  })
}

export class AuditLog implements AuditSink {
  private stream: WriteStream | null = null
  private size = 0
  private readonly pending: string[] = []
  private rotating: Promise<void> | null = null
  private broken = false
  private closed = false
  private closing: Promise<void> | null = null
  private readonly throttles = new Map<string, Throttle>()
  private readonly maxBytes: number
  private readonly now: () => number

  private constructor(
    readonly paths: AuditLogPaths,
    options: AuditLogOptions
  ) {
    this.maxBytes = options.maxBytes ?? AUDIT_LOG_MAX_BYTES
    this.now = options.now ?? Date.now
  }

  /** Crea `logs/`, rota si hace falta y abre `audit.log` para añadir. */
  static async open(userDataDir: string, options: AuditLogOptions = {}): Promise<AuditLog> {
    const log = new AuditLog(auditLogPaths(userDataDir), options)
    await fs.mkdir(log.paths.dir, { recursive: true })
    await rotateLog(log.paths.file, log.paths.backup, log.maxBytes)
    log.size = await fileSize(log.paths.file)
    log.stream = log.openStream()
    return log
  }

  /** Anota un evento (sin esperar al disco). */
  record(event: AuditEvent): void {
    if (this.closed || this.broken) return
    const now = this.now()
    let suppressed = 0
    if (NOISY.has(event.event)) {
      const origin = (event as { origin?: unknown }).origin
      const throttle = this.throttle(`${event.event}|${typeof origin === 'string' ? origin : ''}`, now)
      if (throttle.count >= AUDIT_NOISY_PER_MINUTE) {
        throttle.suppressed++
        return
      }
      throttle.count++
      suppressed = throttle.suppressed
      throttle.suppressed = 0
    }
    const line = formatAuditLine(new Date(now), event, { suppressed })
    if (this.stream && !this.rotating) this.writeLine(line)
    else if (this.pending.length < MAX_PENDING_LINES) this.pending.push(line)
  }

  /** Vacía lo pendiente y cierra el archivo. Idempotente. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      while (this.rotating) await this.rotating
      this.closed = true
      const stream = this.stream
      this.stream = null
      await endStream(stream)
    })()
    return this.closing
  }

  private openStream(): WriteStream {
    const stream = createWriteStream(this.paths.file, { flags: 'a', encoding: 'utf8', mode: 0o600 })
    stream.on('error', (error) => {
      this.broken = true
      console.error(`[audit] No se puede escribir en ${this.paths.file}: ${error.message}`)
    })
    return stream
  }

  private writeLine(line: string): void {
    if (!this.stream || this.broken) return
    this.stream.write(line)
    this.size += Buffer.byteLength(line, 'utf8')
    if (this.size > this.maxBytes) this.rotate()
  }

  /** Cierra el archivo, lo pasa a `audit.1.log` y abre uno nuevo; lo que llega mientras, espera. */
  private rotate(): void {
    const old = this.stream
    this.stream = null
    this.rotating = (async () => {
      await endStream(old)
      await rotateLog(this.paths.file, this.paths.backup, this.maxBytes)
      this.size = await fileSize(this.paths.file)
      if (!this.broken) this.stream = this.openStream()
    })()
      .catch((error: unknown) => {
        this.broken = true
        console.error('[audit] No se pudo rotar el registro de seguridad:', error instanceof Error ? error.message : error)
      })
      .finally(() => {
        this.rotating = null
        this.drain()
      })
  }

  private drain(): void {
    while (this.pending.length > 0 && this.stream && !this.rotating && !this.broken) {
      this.writeLine(this.pending.shift() as string)
    }
  }

  /** Ventana de un minuto de un origen; de paso, olvida las ventanas viejas. */
  private throttle(key: string, now: number): Throttle {
    let throttle = this.throttles.get(key)
    if (throttle && now - throttle.windowStart >= MINUTE_MS) {
      throttle.windowStart = now
      throttle.count = 0
    }
    if (!throttle) {
      if (this.throttles.size >= MAX_THROTTLED_KEYS) {
        for (const [other, state] of this.throttles) {
          if (now - state.windowStart >= MINUTE_MS && state.suppressed === 0) this.throttles.delete(other)
        }
        // Siguen todos activos: fuera el más antiguo.
        if (this.throttles.size >= MAX_THROTTLED_KEYS) {
          const oldest = this.throttles.keys().next().value
          if (oldest !== undefined) this.throttles.delete(oldest)
        }
      }
      throttle = { windowStart: now, count: 0, suppressed: 0 }
      this.throttles.set(key, throttle)
    }
    return throttle
  }
}
