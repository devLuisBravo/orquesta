// Las otras máquinas de este visor: `<userData>/machines.json` = `{ version: 1, localCollapsed, machines: [...] }`,
// en el orden de la lista, cada una `{ machineId, name, address, port, deviceId, tokenEnc, addedAt, lastSeenAt,
// disconnectedAt, collapsed, hiddenSpaces, icon?, hostIcon? }` (fechas en ISO). `localCollapsed`: la máquina de esta
// ventana, plegada en la columna izquierda.
// - `icon`: el icono que le puso el usuario en este visor (manda sobre el de la máquina); `hostIcon`: el último que
//   eligió su dueño, para enseñarlo sin conexión. Sin la clave, ninguno. Uno que no se conoce (de una versión más
//   nueva) cuenta como ninguno y se deja en el archivo mientras no se cambie.
//
// - Token de dispositivo: cifrado con `safeStorage` de Electron (DPAPI en Windows) y en base64 (`tokenEnc`). El
//   cifrador se inyecta (`TokenCipher`; `safeStorageCipher` adapta el de Electron), así los tests no necesitan
//   Electron. Sin cifrado disponible no se guarda la máquina: nunca un token en claro.
// - El token solo sale por `readToken` (para el saludo, dentro de main). `list()`/`get()` dan `MachineRecord`, sin
//   él ni su forma cifrada: es lo único que puede llegar a la interfaz.
// - Escritura atómica (0600), de una en una. Cada cambio se guarda enseguida y su promesa dice si se pudo (si no,
//   se deshace en memoria): al añadir una máquina tiene que quedar guardada, el anfitrión entrega el token una sola
//   vez. La última vez que se vio cada máquina (`markSeen`) va en memoria y llega al disco como mucho una vez por
//   minuto (o con el siguiente cambio, o con `flush()` al salir).
// - Las claves que no conoce (del archivo y de cada máquina) se conservan.
// - Un archivo que no se entiende (JSON roto, otra versión, forma inesperada) se aparta como
//   `machines.json.corrupt-<fecha>`, se avisa en el log y se empieza sin máquinas. Si solo falla alguna máquina, se
//   descarta esa y se deja una copia del archivo entero con ese mismo nombre.
//
// No usa Electron.

import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { isMachineIconId, MACHINE_ICON_INVALID_MESSAGE, parseMachineIcon } from '@shared/machineIcons'
import { DEVICE_ID_PATTERN } from '@shared/protocol'
import type { MachineIconId } from '@shared/types'
import { writeFileAtomic } from '../store/appStore'
import { parseMachineAddress } from './machineAddress'
import { MACHINE_ID_PATTERN } from './pairClient'

export const MACHINES_FILE = 'machines.json'
export const MACHINES_FILE_VERSION = 1
/** Como mucho una escritura de «visto por última vez» en este tiempo. */
export const MACHINES_SEEN_SAVE_INTERVAL_MS = 60_000
export const MACHINE_NAME_MAX = 100
const HIDDEN_SPACES_MAX = 1000

export const TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE =
  'Este equipo no puede guardar la credencial de otra máquina de forma segura: el cifrado del sistema no está ' +
  'disponible (en Linux hace falta un llavero, como GNOME Keyring o KWallet). No se ha guardado nada.'
export const MACHINE_TOKEN_UNREADABLE_MESSAGE =
  'No se puede leer la credencial guardada de esta máquina en este equipo. Vuelve a emparejarla con un código nuevo.'
export const MACHINE_NOT_FOUND_MESSAGE = 'Esa máquina ya no está en la lista.'
export const MACHINES_SAVE_FAILED_MESSAGE = 'No se pudo guardar la lista de máquinas.'

/** Cifra y descifra los tokens (en la app, `safeStorage` de Electron). */
export interface TokenCipher {
  isAvailable(): boolean
  encrypt(plainText: string): Buffer
  decrypt(encrypted: Buffer): string
}

/** Lo que se usa de `safeStorage` de Electron. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
  /** Solo Linux. */
  getSelectedStorageBackend?(): string
}

/** `safeStorage` de Electron como `TokenCipher`. En Linux sin llavero (`basic_text`, clave fija) no cuenta como cifrado. */
export function safeStorageCipher(safeStorage: SafeStorageLike, platform: NodeJS.Platform = process.platform): TokenCipher {
  return {
    isAvailable: () => {
      if (!safeStorage.isEncryptionAvailable()) return false
      return !(platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text')
    },
    encrypt: (plainText) => safeStorage.encryptString(plainText),
    decrypt: (encrypted) => safeStorage.decryptString(encrypted)
  }
}

/** Una máquina tal como se guarda, sin nada del token: lo que puede ir a la interfaz. */
export interface MachineRecord {
  /** El `machineId` de su anfitrión (`host.json`): se comprueba en cada `welcome`. */
  machineId: string
  /** Nombre visible (editable). */
  name: string
  /** Para conectar: nombre de Tailscale (en minúsculas) o IP (la IPv6, sin corchetes). */
  address: string
  port: number
  /** Con qué `deviceId` (`client.json`) se emparejó este visor. */
  deviceId: string
  /** ms desde 1970. */
  addedAt: number
  /** Última vez que estuvo conectada (ms); null si nunca. */
  lastSeenAt: number | null
  /** La desconectó el usuario (ms): no se conecta, tampoco al abrir el visor, hasta «Reconectar». */
  disconnectedAt: number | null
  /** Plegada en la columna izquierda. */
  collapsed: boolean
  /** Spaces de esa máquina que no se enseñan aquí (ids). */
  hiddenSpaces: string[]
  /** Icono que le puso el usuario en este visor; null = el de la máquina (`hostIcon` o el de su tipo). */
  icon: MachineIconId | null
  /**
   * Último icono que eligió su dueño en esa máquina (de su `welcome` o `machine:icon-changed`), para enseñarlo
   * mientras no se conecta; null si ninguno o no se sabe.
   */
  hostIcon: MachineIconId | null
}

/** Lo que hace falta para guardar una máquina recién emparejada (`pairOverTcp`). */
export interface NewMachine {
  machineId: string
  name: string
  /** `MachineAddress.host`. */
  address: string
  port: number
  deviceId: string
  token: string
}

export interface MachinePatch {
  name?: string
  address?: string
  port?: number
  collapsed?: boolean
  hiddenSpaces?: string[]
  /** null: sin icono propio (vuelve el de la máquina). */
  icon?: MachineIconId | null
  hostIcon?: MachineIconId | null
}

/** Claves de icono de cada máquina en el archivo. */
const ICON_KEYS = ['icon', 'hostIcon'] as const

/** No hay token que dar: sin cifrado, sin esa máquina o sin poder descifrarlo. */
export class MachineTokenError extends Error {
  override readonly name = 'MachineTokenError'

  constructor(
    readonly reason: 'unavailable' | 'missing' | 'unreadable',
    message: string
  ) {
    super(message)
  }
}

export interface MachinesStoreOptions {
  cipher: TokenCipher
  /** Reloj (ms desde 1970). */
  now?: () => number
  /** Solo tests. */
  seenSaveIntervalMs?: number
}

interface Entry {
  /** El objeto tal como estaba en el archivo (claves desconocidas incluidas). */
  raw: Record<string, unknown>
  record: MachineRecord
  tokenEnc: string
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g

const MachineEntrySchema = z.looseObject({
  machineId: z.string().regex(MACHINE_ID_PATTERN),
  address: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  deviceId: z.string().regex(DEVICE_ID_PATTERN),
  tokenEnc: z.string().min(1).regex(BASE64),
  name: z.string().catch(''),
  addedAt: z.string().catch(''),
  lastSeenAt: z.string().nullable().catch(null),
  disconnectedAt: z.string().nullable().catch(null),
  collapsed: z.boolean().catch(false),
  hiddenSpaces: z.array(z.string()).catch([])
})

const MachinesFileSchema = z.looseObject({
  version: z.literal(MACHINES_FILE_VERSION),
  machines: z.array(z.unknown())
})

const errorText = (error: unknown): string =>
  (error as NodeJS.ErrnoException | undefined)?.code ?? (error instanceof Error ? error.message : String(error))

function timestampForFile(ms: number): string {
  return new Date(ms).toISOString().replace(/[:.]/g, '-')
}

function msFromIso(text: string | null): number | null {
  if (!text) return null
  const ms = Date.parse(text)
  return Number.isFinite(ms) ? ms : null
}

const isoFromMs = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString())

/** La máquina (sin puerto: va aparte) en su forma de conectar (`parseMachineAddress`), o null si no vale. */
function normalizeHost(address: unknown): string | null {
  if (typeof address !== 'string') return null
  const parsed = parseMachineAddress(address)
  if (!parsed.ok) return null
  const withPort = parsed.address.kind === 'ipv6' ? address.includes(']:') : address.includes(':')
  return withPort ? null : parsed.address.host
}

/** Nombre limpio (sin caracteres de control, con tope); vacío → la dirección. */
export function cleanMachineName(name: unknown, fallback: string): string {
  const text = typeof name === 'string' ? name.replace(CONTROL_CHARS, ' ').trim().slice(0, MACHINE_NAME_MAX).trim() : ''
  return text || fallback
}

function cleanHiddenSpaces(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 200))].slice(
    0,
    HIDDEN_SPACES_MAX
  )
}

function validPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535
}

/**
 * Lo que se escribe en una clave de icono: el icono; sin él, nada (`undefined` no llega al JSON), salvo que en el
 * archivo hubiera uno que no se conoce (de una versión más nueva), que se deja como estaba.
 */
function iconToSave(icon: MachineIconId | null, previous: unknown): unknown {
  if (icon !== null) return icon
  return previous !== undefined && previous !== null && !isMachineIconId(previous) ? previous : undefined
}

function copyRecord(record: MachineRecord): MachineRecord {
  return { ...record, hiddenSpaces: [...record.hiddenSpaces] }
}

export class MachinesStore {
  private entries: Entry[] = []
  /** Claves desconocidas del nivel superior del archivo. */
  private fileExtra: Record<string, unknown> = {}
  /** La máquina de esta ventana, plegada en la columna izquierda. */
  private localCollapsedValue = false
  private queue: Promise<void> = Promise.resolve()
  private seenTimer: NodeJS.Timeout | null = null
  /** Hay un «visto por última vez» sin guardar. */
  private seenDirty = false
  private readonly listeners = new Set<(machines: MachineRecord[]) => void>()
  private readonly cipher: TokenCipher
  private readonly now: () => number
  private readonly seenSaveIntervalMs: number

  private constructor(
    readonly file: string,
    options: MachinesStoreOptions
  ) {
    this.cipher = options.cipher
    this.now = options.now ?? Date.now
    this.seenSaveIntervalMs = options.seenSaveIntervalMs ?? MACHINES_SEEN_SAVE_INTERVAL_MS
  }

  /**
   * Lee `machines.json` (si no existe, sin máquinas). Un contenido que no se entiende no lo hace fallar (se aparta);
   * sí lanza si el archivo existe y no se puede leer (permisos), para no pisarlo después.
   */
  static async open(userDataDir: string, options: MachinesStoreOptions): Promise<MachinesStore> {
    const store = new MachinesStore(join(userDataDir, MACHINES_FILE), options)
    await store.read()
    return store
  }

  /** ¿Se pueden guardar tokens? Mirarlo antes de emparejar: el código se gasta aunque luego no se pueda guardar. */
  canStoreTokens(): boolean {
    try {
      return this.cipher.isAvailable()
    } catch {
      return false
    }
  }

  /** Las máquinas, en el orden de la lista. */
  list(): MachineRecord[] {
    return this.entries.map((entry) => copyRecord(entry.record))
  }

  get(machineId: string): MachineRecord | null {
    const entry = this.find(machineId)
    return entry ? copyRecord(entry.record) : null
  }

  /** La máquina de esta ventana está plegada en la columna izquierda. */
  localCollapsed(): boolean {
    return this.localCollapsedValue
  }

  /** Pliega o despliega la máquina de esta ventana. Lanza si no se puede guardar (y lo deja como estaba). */
  async setLocalCollapsed(collapsed: boolean): Promise<void> {
    const previous = this.localCollapsedValue
    if (previous === collapsed) return
    this.localCollapsedValue = collapsed
    try {
      await this.persist()
    } catch (error) {
      if (this.localCollapsedValue === collapsed) this.localCollapsedValue = previous
      console.error(`[machines] No se pudo guardar ${MACHINES_FILE}: ${errorText(error)}`)
      throw new Error(MACHINES_SAVE_FAILED_MESSAGE, { cause: error })
    }
    this.notify()
  }

  /** Avisa tras cada cambio guardado (no por `markSeen`). Devuelve la baja. */
  onChange(listener: (machines: MachineRecord[]) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * Guarda una máquina recién emparejada, al final de la lista. Si ya estaba (se volvió a emparejar), le cambia el
   * token, la dirección y el `deviceId` y la vuelve a conectar; el nombre, el plegado y los spaces ocultos se
   * quedan. Lanza `MachineTokenError` sin cifrado y un `Error` si no se puede guardar (entonces no queda nada).
   */
  async add(machine: NewMachine): Promise<MachineRecord> {
    if (typeof machine.machineId !== 'string' || !MACHINE_ID_PATTERN.test(machine.machineId)) {
      throw new Error('Identificador de máquina no válido.')
    }
    if (typeof machine.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(machine.deviceId)) {
      throw new Error('Identificador de este equipo no válido.')
    }
    const address = normalizeHost(machine.address)
    if (address === null || !validPort(machine.port)) throw new Error('Dirección de la máquina no válida.')
    const tokenEnc = this.encrypt(machine.token)
    const previous = this.find(machine.machineId)
    const now = this.now()
    const next: Entry = previous
      ? {
          raw: previous.raw,
          tokenEnc,
          record: { ...copyRecord(previous.record), address, port: machine.port, deviceId: machine.deviceId, disconnectedAt: null }
        }
      : {
          raw: {},
          tokenEnc,
          record: {
            machineId: machine.machineId,
            name: cleanMachineName(machine.name, address),
            address,
            port: machine.port,
            deviceId: machine.deviceId,
            addedAt: now,
            lastSeenAt: null,
            disconnectedAt: null,
            collapsed: false,
            hiddenSpaces: [],
            icon: null,
            hostIcon: null
          }
        }
    await this.commit(machine.machineId, previous, next)
    return copyRecord(next.record)
  }

  /** Token nuevo para una máquina que ya está (al volver a emparejarla). Lanza como `add`. */
  async setToken(machineId: string, token: string, deviceId?: string): Promise<void> {
    const previous = this.require(machineId)
    if (deviceId !== undefined && (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId))) {
      throw new Error('Identificador de este equipo no válido.')
    }
    const tokenEnc = this.encrypt(token)
    const record = { ...copyRecord(previous.record), deviceId: deviceId ?? previous.record.deviceId }
    await this.commit(machineId, previous, { raw: previous.raw, tokenEnc, record })
  }

  /**
   * El token de una máquina, descifrado, para el saludo. Solo dentro de main: nunca a la interfaz, a logs ni a
   * errores. Lanza `MachineTokenError`.
   */
  readToken(machineId: string): string {
    const entry = this.find(machineId)
    if (!entry) throw new MachineTokenError('missing', MACHINE_NOT_FOUND_MESSAGE)
    if (!this.canStoreTokens()) throw new MachineTokenError('unavailable', TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE)
    let token: string
    try {
      token = this.cipher.decrypt(Buffer.from(entry.tokenEnc, 'base64'))
    } catch {
      throw new MachineTokenError('unreadable', MACHINE_TOKEN_UNREADABLE_MESSAGE)
    }
    if (typeof token !== 'string' || token.length === 0) {
      throw new MachineTokenError('unreadable', MACHINE_TOKEN_UNREADABLE_MESSAGE)
    }
    return token
  }

  /**
   * Cambia nombre, dirección, plegado, spaces ocultos o iconos. Lanza si no existe, si algo no vale o si no se puede
   * guardar.
   */
  async update(machineId: string, patch: MachinePatch): Promise<MachineRecord> {
    const previous = this.require(machineId)
    const record = copyRecord(previous.record)
    let raw = previous.raw
    if (patch.name !== undefined) record.name = cleanMachineName(patch.name, record.address)
    if (patch.address !== undefined) {
      const address = normalizeHost(patch.address)
      if (address === null) throw new Error('Dirección de la máquina no válida.')
      record.address = address
    }
    if (patch.port !== undefined) {
      if (!validPort(patch.port)) throw new Error('Puerto no válido.')
      record.port = patch.port
    }
    if (patch.collapsed !== undefined) record.collapsed = patch.collapsed === true
    if (patch.hiddenSpaces !== undefined) {
      if (!Array.isArray(patch.hiddenSpaces)) throw new Error('Spaces ocultos no válidos.')
      record.hiddenSpaces = cleanHiddenSpaces(patch.hiddenSpaces)
    }
    for (const key of ICON_KEYS) {
      const icon = patch[key]
      if (icon === undefined) continue
      if (icon !== null && !isMachineIconId(icon)) throw new Error(MACHINE_ICON_INVALID_MESSAGE)
      record[key] = icon
      // Cambiado a propósito: ya no se conserva lo que hubiera en el archivo (p. ej. uno de una versión más nueva).
      const { [key]: _old, ...rest } = raw
      raw = rest
    }
    await this.commit(machineId, previous, { ...previous, raw, record })
    return copyRecord(record)
  }

  /** La desconectó el usuario (true) o pidió reconectar (false). */
  async setDisconnected(machineId: string, disconnected: boolean): Promise<void> {
    const previous = this.require(machineId)
    if ((previous.record.disconnectedAt !== null) === disconnected) return
    const record = { ...copyRecord(previous.record), disconnectedAt: disconnected ? this.now() : null }
    await this.commit(machineId, previous, { ...previous, record })
  }

  /**
   * Estuvo conectada en `at` (por defecto, ahora). En memoria al momento; en disco, como mucho una vez por
   * `MACHINES_SEEN_SAVE_INTERVAL_MS` (o con el siguiente cambio).
   */
  markSeen(machineId: string, at: number = this.now()): void {
    const entry = this.find(machineId)
    if (!entry) return
    if (entry.record.lastSeenAt !== null && entry.record.lastSeenAt >= at) return
    entry.record = { ...entry.record, lastSeenAt: at }
    this.seenDirty = true
    if (this.seenTimer) return
    this.seenTimer = setTimeout(() => {
      this.seenTimer = null
      if (!this.seenDirty) return
      this.persist().catch((error: unknown) =>
        console.error(`[machines] No se pudo guardar ${MACHINES_FILE}: ${errorText(error)}`)
      )
    }, this.seenSaveIntervalMs)
    this.seenTimer.unref()
  }

  /** Quita la máquina de la lista (en esa máquina no se toca nada). false si no estaba. */
  async remove(machineId: string): Promise<boolean> {
    const previous = this.find(machineId)
    if (!previous) return false
    await this.commit(machineId, previous, null)
    return true
  }

  /** Escribe lo pendiente (el «visto por última vez») y espera a lo que esté en curso. No lanza. */
  async flush(): Promise<void> {
    if (this.seenTimer) clearTimeout(this.seenTimer)
    this.seenTimer = null
    try {
      if (this.seenDirty) await this.persist()
      else await this.queue
    } catch (error) {
      console.error(`[machines] No se pudo guardar ${MACHINES_FILE}: ${errorText(error)}`)
    }
  }

  // ── Interno ─────────────────────────────────────────────────────────────────────────────────────────────

  private find(machineId: string): Entry | undefined {
    return this.entries.find((entry) => entry.record.machineId === machineId)
  }

  private require(machineId: string): Entry {
    const entry = this.find(machineId)
    if (!entry) throw new Error(MACHINE_NOT_FOUND_MESSAGE)
    return entry
  }

  private encrypt(token: string): string {
    if (typeof token !== 'string' || token.length === 0) throw new Error('Token no válido.')
    if (!this.canStoreTokens()) throw new MachineTokenError('unavailable', TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE)
    try {
      return this.cipher.encrypt(token).toString('base64')
    } catch (error) {
      console.error(`[machines] No se pudo cifrar el token: ${error instanceof Error ? error.name : 'error'}`)
      throw new MachineTokenError('unavailable', TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE)
    }
  }

  /**
   * Pone `next` en lugar de `previous` (o la añade al final; null = quitarla) y guarda. Si no se puede guardar, lo
   * deshace (si nadie lo ha cambiado entretanto) y lanza.
   */
  private async commit(machineId: string, previous: Entry | undefined, next: Entry | null): Promise<void> {
    const index = previous ? this.entries.indexOf(previous) : -1
    if (next === null) this.entries = this.entries.filter((entry) => entry !== previous)
    else if (index >= 0) this.entries = this.entries.map((entry) => (entry === previous ? next : entry))
    else this.entries = [...this.entries, next]
    try {
      await this.persist()
    } catch (error) {
      const current = this.find(machineId)
      if (next === null ? current === undefined : current === next) {
        const without = this.entries.filter((entry) => entry !== next)
        if (previous) without.splice(Math.min(Math.max(index, 0), without.length), 0, previous)
        this.entries = without
      }
      console.error(`[machines] No se pudo guardar ${MACHINES_FILE}: ${errorText(error)}`)
      throw new Error(MACHINES_SAVE_FAILED_MESSAGE, { cause: error })
    }
    this.notify()
  }

  private notify(): void {
    const machines = this.list()
    for (const listener of [...this.listeners]) {
      try {
        listener(machines)
      } catch (error) {
        console.error('[machines] Error en un oyente:', error)
      }
    }
  }

  private async read(): Promise<void> {
    let text: string
    try {
      text = await fs.readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }

    let parsed: unknown
    try {
      // Un BOM (p. ej. editado con el Bloc de notas) no lo hace inválido.
      parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
    } catch {
      await this.setAside('no es JSON válido')
      return
    }
    const file = MachinesFileSchema.safeParse(parsed)
    if (!file.success) {
      await this.setAside(`no tiene la forma esperada (versión ${MACHINES_FILE_VERSION})`)
      return
    }

    const { version: _version, machines, localCollapsed, ...extra } = file.data
    this.fileExtra = extra
    this.localCollapsedValue = localCollapsed === true
    let dropped = 0
    for (const raw of machines) {
      const entry = this.entryFrom(raw)
      if (!entry || this.find(entry.record.machineId)) {
        dropped++
        continue
      }
      this.entries.push(entry)
    }
    if (dropped > 0) {
      const copy = `${this.file}.corrupt-${timestampForFile(this.now())}`
      console.warn(`[machines] Se descartan ${dropped} máquinas no válidas de ${MACHINES_FILE}; copia en ${copy}.`)
      await writeFileAtomic(copy, text, { mode: 0o600 }).catch((error: unknown) =>
        console.error(`[machines] No se pudo guardar la copia ${copy}: ${errorText(error)}`)
      )
    }
  }

  private entryFrom(raw: unknown): Entry | null {
    const parsed = MachineEntrySchema.safeParse(raw)
    if (!parsed.success) return null
    const data = parsed.data
    const address = normalizeHost(data.address)
    if (address === null) return null
    return {
      raw: raw as Record<string, unknown>,
      tokenEnc: data.tokenEnc,
      record: {
        machineId: data.machineId,
        name: cleanMachineName(data.name, address),
        address,
        port: data.port,
        deviceId: data.deviceId,
        addedAt: msFromIso(data.addedAt) ?? this.now(),
        lastSeenAt: msFromIso(data.lastSeenAt),
        disconnectedAt: msFromIso(data.disconnectedAt),
        collapsed: data.collapsed,
        hiddenSpaces: cleanHiddenSpaces(data.hiddenSpaces),
        icon: parseMachineIcon(data['icon']),
        hostIcon: parseMachineIcon(data['hostIcon'])
      }
    }
  }

  /** Aparta un archivo que no se entiende y se sigue sin máquinas. */
  private async setAside(why: string): Promise<void> {
    const aside = `${this.file}.corrupt-${timestampForFile(this.now())}`
    console.warn(`[machines] ${MACHINES_FILE} ${why}; se aparta como ${aside} y se empieza sin máquinas.`)
    await fs.rename(this.file, aside).catch(async (error: unknown) => {
      console.error(`[machines] No se pudo apartar ${MACHINES_FILE}: ${errorText(error)}`)
      await fs.rm(this.file, { force: true }).catch(() => undefined)
    })
  }

  private serialize(): string {
    const machines = this.entries.map(({ raw, record, tokenEnc }) => ({
      ...raw,
      machineId: record.machineId,
      name: record.name,
      address: record.address,
      port: record.port,
      deviceId: record.deviceId,
      tokenEnc,
      addedAt: isoFromMs(record.addedAt),
      lastSeenAt: isoFromMs(record.lastSeenAt),
      disconnectedAt: isoFromMs(record.disconnectedAt),
      collapsed: record.collapsed,
      hiddenSpaces: record.hiddenSpaces,
      icon: iconToSave(record.icon, raw['icon']),
      hostIcon: iconToSave(record.hostIcon, raw['hostIcon'])
    }))
    const file = { ...this.fileExtra, version: MACHINES_FILE_VERSION, localCollapsed: this.localCollapsedValue, machines }
    return `${JSON.stringify(file, null, 2)}\n`
  }

  /** Escribe el estado del momento en que le toca, después de las escrituras anteriores. */
  private persist(): Promise<void> {
    const run = this.queue.then(() => this.write())
    this.queue = run.catch(() => undefined)
    return run
  }

  private async write(): Promise<void> {
    const seenDirty = this.seenDirty
    this.seenDirty = false
    try {
      await fs.mkdir(dirname(this.file), { recursive: true })
      await writeFileAtomic(this.file, this.serialize(), { mode: 0o600 })
    } catch (error) {
      this.seenDirty ||= seenDirty
      throw error
    }
  }
}
