// Dispositivos emparejados con este anfitrión: `<userData>/devices.json` = `{ version: 1, devices: [...] }`, cada uno
// `{ id, name, kind, scope, tokenHash, createdAt, lastSeenAt, tailscale: { node, login } | null }`.
//
// - Token: 256 bits aleatorios en base64url. Se devuelve una sola vez, al emparejar; en el archivo y en memoria
//   solo queda su sha256 (hex). Nunca va a logs ni a errores.
// - `authenticate(token)`: compara el hash con el de todos los dispositivos en tiempo constante, sin cortar al
//   encontrarlo. No toca el disco: `lastSeenAt` se actualiza aparte con `touch(id)` (como mucho una escritura por
//   minuto y dispositivo, diferida; `flush()` al cerrar).
// - Ámbitos: escritorio = `full`; `respond`/`view` quedan para la web móvil. Un dispositivo remoto nunca tiene
//   `local`: se rechaza al emparejar y, si aparece en el archivo, ese dispositivo se descarta.
// - Revocar: lo borra y avisa a los oyentes (`onRevoked`) para que el servidor corte sus conexiones vivas.
// - Re-emparejar (un `deviceId` que ya existe) conserva el id y sustituye el token: el viejo deja de valer al
//   momento y se avisa a los oyentes como `replaced` (sus conexiones vivas se cortan). El id es la identidad
//   estable del visor (`client.json`), así no se duplica la misma máquina en la lista y lo que se refiera a ella
//   por id (revocar, el registro de seguridad) sigue valiendo. `createdAt` pasa a ser la fecha del emparejamiento
//   nuevo: es cuándo se emitió la credencial vigente, y un emparejamiento nuevo no se esconde tras la fecha antigua.
// - Archivo: escritura atómica con modo 0600, una a la vez, y con las claves desconocidas (del archivo y de cada
//   dispositivo) conservadas. Si no se entiende (JSON roto, otra `version`, forma inesperada), se anota, se guarda
//   una copia `devices.json.bad` y se sigue sin dispositivos (nadie entra; el anfitrión no se cae). Si solo falla
//   algún dispositivo, se descarta ese, también con la copia `.bad`.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { ClientKind } from '@shared/protocol'
import { writeFileAtomic } from '../store/appStore'
import type { AuditSink } from './audit'
import { normalizeOrigin } from './pairing'

export const DEVICES_FILE = 'devices.json'
export const DEVICES_BAD_SUFFIX = '.bad'
export const DEVICES_VERSION = 1
/** Ámbitos que puede tener un dispositivo remoto (nunca `local`). */
export const REMOTE_SCOPES = ['full', 'respond', 'view'] as const
export type RemoteScope = (typeof REMOTE_SCOPES)[number]
export const DEVICE_TOKEN_BYTES = 32
/** Como mucho una escritura de `lastSeenAt` por dispositivo en este tiempo. */
export const LAST_SEEN_WRITE_INTERVAL_MS = 60_000
const SAVE_DELAY_MS = 2000
export const DEVICE_NAME_MAX = 100
const TAILSCALE_FIELD_MAX = 200
/** El `deviceId` del visor (un UUID en la práctica). */
const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const TOKEN_HASH_PATTERN = /^[0-9a-f]{64}$/
/** Un token mide 43 caracteres; algo mucho más largo no se molesta en hashearlo. */
const MAX_TOKEN_LENGTH = 256
const DEFAULT_DEVICE_NAME = 'Dispositivo sin nombre'

/** Nodo y usuario de Tailscale del dispositivo (de `tailscale whois <ip>` al emparejar). */
export interface TailscaleIdentity {
  node: string
  login: string
}

/** Un dispositivo emparejado, sin su hash: lo que puede ver la interfaz. */
export interface PairedDevice {
  id: string
  name: string
  kind: ClientKind
  scope: RemoteScope
  /** ISO: cuándo se emitió su token vigente. */
  createdAt: string
  /** ISO: última conexión aceptada (al emparejar, la misma que `createdAt`). */
  lastSeenAt: string
  tailscale: TailscaleIdentity | null
}

export interface PairRequest {
  /** El `deviceId` del visor (mensaje `pair`). */
  deviceId: string
  /** El `deviceName` del visor: se limpia y se recorta. */
  name: string
  kind: ClientKind
  /** Por defecto, el de su tipo (`defaultScopeFor`). Nunca `local`. */
  scope?: RemoteScope
  tailscale?: TailscaleIdentity | null
  /** IP de quien se empareja, para el registro de seguridad. */
  origin?: string
}

export interface PairResult {
  device: PairedDevice
  /** Se entrega una sola vez: no se guarda en ningún sitio. */
  token: string
  /** Ya estaba emparejado con ese id: se sustituyó su token. */
  replaced: boolean
}

export interface DeviceAuth {
  device: PairedDevice
  scope: RemoteScope
}

/** `revoked`: se quitó; `replaced`: se volvió a emparejar y su token anterior ya no vale. */
export type DeviceRevokeReason = 'revoked' | 'replaced'

export type DeviceRevokedListener = (device: PairedDevice, reason: DeviceRevokeReason) => void

export interface DeviceRegistryOptions {
  /** Reloj (ms desde 1970). */
  now?: () => number
  audit?: AuditSink
  /** Solo tests. */
  lastSeenIntervalMs?: number
  /** Solo tests: espera antes de escribir un `lastSeenAt`. */
  saveDelayMs?: number
}

export function isRemoteScope(value: unknown): value is RemoteScope {
  return typeof value === 'string' && (REMOTE_SCOPES as readonly string[]).includes(value)
}

/** Escritorio = `full`. La web móvil, de entrada, solo mirar (al añadirla se elegirá `respond` o `view`). */
export function defaultScopeFor(kind: ClientKind): RemoteScope {
  return kind === 'desktop' ? 'full' : 'view'
}

/** sha256 (hex) de un token: lo único que se guarda de él. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** Token nuevo de 256 bits en base64url (43 caracteres). */
export function generateDeviceToken(): string {
  return randomBytes(DEVICE_TOKEN_BYTES).toString('base64url')
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g

function cleanName(name: unknown): string {
  const text = typeof name === 'string' ? name.replace(CONTROL_CHARS, ' ').trim().slice(0, DEVICE_NAME_MAX).trim() : ''
  return text || DEFAULT_DEVICE_NAME
}

function cleanTailscale(value: TailscaleIdentity | null | undefined): TailscaleIdentity | null {
  if (!value) return null
  const clean = (text: unknown): string =>
    typeof text === 'string' ? text.replace(CONTROL_CHARS, '').trim().slice(0, TAILSCALE_FIELD_MAX) : ''
  return { node: clean(value.node), login: clean(value.login) }
}

const iso = (ms: number): string => new Date(ms).toISOString()

const TailscaleSchema = z.object({ node: z.string(), login: z.string() })

/** Lo de seguridad (id, tipo, ámbito, hash) tiene que estar bien; lo descriptivo, si falla, se rellena. */
const DeviceSchema = z.looseObject({
  id: z.string().regex(DEVICE_ID_PATTERN),
  kind: z.enum(['desktop', 'web']),
  scope: z.enum(REMOTE_SCOPES),
  tokenHash: z.string().regex(TOKEN_HASH_PATTERN),
  name: z.string().catch(DEFAULT_DEVICE_NAME),
  createdAt: z.string().catch(''),
  lastSeenAt: z.string().catch(''),
  tailscale: TailscaleSchema.nullable().catch(null)
})

const DevicesFileSchema = z.looseObject({
  version: z.literal(DEVICES_VERSION),
  devices: z.array(z.unknown())
})

interface Entry {
  /** El objeto tal como estaba en el archivo (claves desconocidas incluidas). */
  raw: Record<string, unknown>
  device: PairedDevice
  tokenHash: string
  hash: Buffer
}

const errorCode = (error: unknown): string =>
  (error as NodeJS.ErrnoException | undefined)?.code ?? (error instanceof Error ? error.message : String(error))

export class DeviceRegistry {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<DeviceRevokedListener>()
  /** Cuándo se pidió la última escritura por `touch` de cada dispositivo. */
  private readonly seenWrittenAt = new Map<string, number>()
  /** Claves desconocidas del nivel superior del archivo. */
  private fileExtra: Record<string, unknown> = {}
  private queue: Promise<void> = Promise.resolve()
  private saveTimer: NodeJS.Timeout | null = null
  private dirty = false
  private closed = false
  private readonly now: () => number
  private readonly audit: AuditSink | undefined
  private readonly lastSeenIntervalMs: number
  private readonly saveDelayMs: number

  private constructor(
    readonly file: string,
    options: DeviceRegistryOptions
  ) {
    this.now = options.now ?? Date.now
    this.audit = options.audit
    this.lastSeenIntervalMs = options.lastSeenIntervalMs ?? LAST_SEEN_WRITE_INTERVAL_MS
    this.saveDelayMs = options.saveDelayMs ?? SAVE_DELAY_MS
  }

  /** Lee `devices.json` (si no existe, sin dispositivos). Nunca falla por el contenido del archivo. */
  static async load(userDataDir: string, options: DeviceRegistryOptions = {}): Promise<DeviceRegistry> {
    const registry = new DeviceRegistry(join(userDataDir, DEVICES_FILE), options)
    await registry.read()
    return registry
  }

  /** Los dispositivos emparejados, en el orden en que se emparejaron. */
  list(): PairedDevice[] {
    return [...this.entries.values()].map((entry) => copyDevice(entry.device))
  }

  get(id: string): PairedDevice | null {
    const entry = this.entries.get(id)
    return entry ? copyDevice(entry.device) : null
  }

  /**
   * Empareja (o vuelve a emparejar) un dispositivo y devuelve su token, que no se vuelve a ver. Se llama solo tras
   * un `Pairing.attempt` correcto. Si `deviceId` ya existe, su token anterior deja de valer y se avisa a los
   * oyentes de `onRevoked` (`replaced`) antes de devolver: el servidor corta sus conexiones antes de registrar la
   * nueva. Si no se puede guardar, se deshace y lanza.
   */
  async pair(request: PairRequest): Promise<PairResult> {
    if (this.closed) throw new Error('El registro de dispositivos está cerrado.')
    const id = request.deviceId
    if (typeof id !== 'string' || !DEVICE_ID_PATTERN.test(id)) throw new Error('Identificador de dispositivo no válido.')
    const kind = request.kind
    if (kind !== 'desktop' && kind !== 'web') throw new Error('Tipo de dispositivo no válido.')
    const scope: unknown = request.scope ?? defaultScopeFor(kind)
    if (!isRemoteScope(scope)) throw new Error('Un dispositivo remoto no puede tener ese ámbito.')

    const token = generateDeviceToken()
    const tokenHash = hashToken(token)
    const now = this.now()
    const at = iso(now)
    const previous = this.entries.get(id)
    const entry: Entry = {
      raw: previous?.raw ?? {},
      device: { id, name: cleanName(request.name), kind, scope, createdAt: at, lastSeenAt: at, tailscale: cleanTailscale(request.tailscale) },
      tokenHash,
      hash: Buffer.from(tokenHash, 'hex')
    }
    this.entries.set(id, entry)
    this.seenWrittenAt.set(id, now)
    if (previous) this.notifyRevoked(previous.device, 'replaced')

    try {
      await this.persist()
    } catch (error) {
      if (this.entries.get(id) === entry) {
        if (previous) this.entries.set(id, previous)
        else this.entries.delete(id)
      }
      console.error(`[devices] No se pudo guardar ${DEVICES_FILE} al emparejar: ${errorCode(error)}`)
      throw new Error('No se pudo guardar el dispositivo emparejado.', { cause: error })
    }

    this.audit?.record({
      event: 'paired',
      deviceId: id,
      deviceName: entry.device.name,
      kind,
      scope,
      origin: request.origin ? normalizeOrigin(request.origin) : null,
      replaced: previous !== undefined,
      tailscale: entry.device.tailscale
    })
    return { device: copyDevice(entry.device), token, replaced: previous !== undefined }
  }

  /**
   * El dispositivo de ese token y su ámbito; null si no es de ninguno. Compara con todos en tiempo constante (sin
   * cortar al encontrarlo). No escribe nada: para `lastSeenAt`, `touch`.
   */
  authenticate(token: string): DeviceAuth | null {
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null
    const hash = createHash('sha256').update(token, 'utf8').digest()
    let found: Entry | null = null
    for (const entry of this.entries.values()) {
      const match = timingSafeEqual(hash, entry.hash)
      if (match && found === null) found = entry
    }
    return found ? { device: copyDevice(found.device), scope: found.device.scope } : null
  }

  /** Anota una conexión aceptada: `lastSeenAt` al momento en memoria; en disco, como mucho una vez por minuto. */
  touch(id: string): void {
    const entry = this.entries.get(id)
    if (!entry || this.closed) return
    const now = this.now()
    entry.device.lastSeenAt = iso(now)
    this.dirty = true
    const last = this.seenWrittenAt.get(id)
    if (last !== undefined && now - last < this.lastSeenIntervalMs) return
    this.seenWrittenAt.set(id, now)
    this.scheduleSave()
  }

  /**
   * Quita el dispositivo: su token deja de valer al momento y se avisa a los oyentes (para cortar sus conexiones).
   * Devuelve false si no existía. Si no se puede guardar, lanza, pero en memoria sigue revocado (y se reintenta en
   * la siguiente escritura).
   */
  async revoke(id: string): Promise<boolean> {
    const entry = this.entries.get(id)
    if (!entry) return false
    this.entries.delete(id)
    this.seenWrittenAt.delete(id)
    this.audit?.record({ event: 'device-revoked', deviceId: id, deviceName: entry.device.name })
    this.notifyRevoked(entry.device, 'revoked')
    try {
      await this.persist()
    } catch (error) {
      console.error(`[devices] No se pudo guardar ${DEVICES_FILE} al revocar: ${errorCode(error)}`)
      throw new Error('El dispositivo ya no puede conectarse, pero no se pudo guardar el cambio.', { cause: error })
    }
    return true
  }

  /** Avisa al revocar o sustituir el token de un dispositivo. Devuelve cómo dejar de escuchar. */
  onRevoked(listener: DeviceRevokedListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Escribe lo pendiente (`lastSeenAt`) y espera a las escrituras en curso. */
  async flush(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    if (this.dirty) await this.persist()
    else await this.queue
  }

  /** Al apagar el anfitrión: escribe lo pendiente y no acepta más cambios. No lanza. */
  async close(): Promise<void> {
    this.closed = true
    try {
      await this.flush()
    } catch (error) {
      console.error(`[devices] No se pudo guardar ${DEVICES_FILE} al cerrar: ${errorCode(error)}`)
    }
  }

  // ── Archivo ─────────────────────────────────────────────────────────────────────────────────────────────

  private async read(): Promise<void> {
    let text: string
    try {
      text = await fs.readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      console.warn(`[devices] No se puede leer ${DEVICES_FILE} (${errorCode(error)}); se sigue sin dispositivos.`)
      await fs.copyFile(this.file, this.file + DEVICES_BAD_SUFFIX).catch(() => undefined)
      return
    }

    let parsed: unknown
    try {
      // Un BOM (p. ej. editado con el Bloc de notas) no hace el archivo inválido.
      parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch {
      await this.damaged(text, 'no es JSON válido')
      return
    }
    const file = DevicesFileSchema.safeParse(parsed)
    if (!file.success) {
      await this.damaged(text, `no tiene la forma esperada (versión ${DEVICES_VERSION})`)
      return
    }

    const { version: _version, devices, ...extra } = file.data
    this.fileExtra = extra
    let dropped = 0
    for (const raw of devices) {
      const device = DeviceSchema.safeParse(raw)
      if (!device.success || this.entries.has(device.data.id)) {
        dropped++
        continue
      }
      const data = device.data
      const createdAt = data.createdAt || iso(0)
      this.entries.set(data.id, {
        raw: raw as Record<string, unknown>,
        device: {
          id: data.id,
          name: cleanName(data.name),
          kind: data.kind,
          scope: data.scope,
          createdAt,
          lastSeenAt: data.lastSeenAt || createdAt,
          tailscale: data.tailscale ? cleanTailscale(data.tailscale) : null
        },
        tokenHash: data.tokenHash,
        hash: Buffer.from(data.tokenHash, 'hex')
      })
    }
    if (dropped > 0) {
      console.warn(
        `[devices] Se descartan ${dropped} dispositivos no válidos de ${DEVICES_FILE}; copia en ${DEVICES_FILE}${DEVICES_BAD_SUFFIX}.`
      )
      await this.backup(text)
    }
  }

  private async damaged(text: string, why: string): Promise<void> {
    console.warn(`[devices] ${DEVICES_FILE} ${why}; se copia a ${DEVICES_FILE}${DEVICES_BAD_SUFFIX} y se sigue sin dispositivos.`)
    await this.backup(text)
  }

  private async backup(text: string): Promise<void> {
    try {
      await writeFileAtomic(this.file + DEVICES_BAD_SUFFIX, text, { mode: 0o600 })
    } catch (error) {
      console.error(`[devices] No se pudo guardar la copia ${DEVICES_FILE}${DEVICES_BAD_SUFFIX}: ${errorCode(error)}`)
    }
  }

  private serialize(): string {
    const devices = [...this.entries.values()].map((entry) => ({
      ...entry.raw,
      id: entry.device.id,
      name: entry.device.name,
      kind: entry.device.kind,
      scope: entry.device.scope,
      tokenHash: entry.tokenHash,
      createdAt: entry.device.createdAt,
      lastSeenAt: entry.device.lastSeenAt,
      tailscale: entry.device.tailscale
    }))
    return `${JSON.stringify({ ...this.fileExtra, version: DEVICES_VERSION, devices }, null, 2)}\n`
  }

  /** Escribe el estado de ese momento, después de las escrituras anteriores (una a la vez). */
  private persist(): Promise<void> {
    const run = this.queue.then(() => this.write())
    this.queue = run.catch(() => undefined)
    return run
  }

  private async write(): Promise<void> {
    this.dirty = false
    const content = this.serialize()
    try {
      await fs.mkdir(dirname(this.file), { recursive: true })
      await writeFileAtomic(this.file, content, { mode: 0o600 })
    } catch (error) {
      this.dirty = true
      throw error
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer || this.closed) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      if (!this.dirty) return
      this.persist().catch((error: unknown) =>
        console.error(`[devices] No se pudo guardar la última conexión: ${errorCode(error)}`)
      )
    }, this.saveDelayMs)
    this.saveTimer.unref()
  }

  private notifyRevoked(device: PairedDevice, reason: DeviceRevokeReason): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(copyDevice(device), reason)
      } catch (error) {
        console.error('[devices] Error al avisar de un dispositivo revocado:', error instanceof Error ? error.message : error)
      }
    }
  }
}

function copyDevice(device: PairedDevice): PairedDevice {
  return { ...device, tailscale: device.tailscale ? { ...device.tailscale } : null }
}
