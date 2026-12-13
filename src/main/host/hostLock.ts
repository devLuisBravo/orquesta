// Archivos del anfitrión en su carpeta de datos para que el visor de la misma máquina lo encuentre y le hable:
// - `host.lock`: quién escucha ahora (pid, versión y compilación, protocolo, máquina y endpoint). Se escribe
//   (atómico) después de escuchar. Al parar se marca `stopping` antes de dejar de escuchar y se borra al final,
//   después de guardarlo todo: mientras, el visor espera en vez de lanzar otro anfitrión que cargaría
//   `orquesta.json` a medio guardar. Si el pid ya no existe, o vive sin `stopping` y el endpoint no conecta (un pid
//   reutilizado tras caerse), es un lock viejo.
// - `local-client.token`: 32 bytes aleatorios en hex. Lo presenta el visor local en `hello` y da ámbito `local`.
//   Hace falta aunque el pipe sea local (su DACL por defecto deja leer a todos los usuarios).
// - `host.json`: identidad de la máquina (`machineId`, nombre) y la escucha por Tailscale
//   (`listen: { enabled, port }`, apagada al crearlo; puerto 47100 si no dice otro). Al cambiarla (o el nombre,
//   «Este equipo») se conservan las demás claves, también las desconocidas.
// - `tcp` de `host.lock`: dónde escucha por Tailscale ahora (la primera IP y el puerto), o null.
// - `autostart` de `host.json`: `{ enabled }`, si el anfitrión arranca con el sistema (sin la clave, sin decidir).
//   La clave Run de Windows la pone el visor; aquí solo se guarda, para que el anfitrión no se apague solo.
// - `icon` de `host.json`: el icono que eligió el dueño de la máquina (un id de `MACHINE_ICONS`). Sin la clave, el de
//   su tipo; uno que no se conoce (de una versión más nueva) cuenta como ninguno, pero no se toca hasta que se elija
//   otro o se restablezca.
// - `powerBackup` de `host.json`: `{ at, scheme, ac }`, los valores con corriente de antes del perfil de energía
//   «oficina» (`availability/powerActions.ts`), para «Restaurar». Sin la clave, no hay copia.
//
// El exclusivo de verdad es el bind del endpoint (`localEndpoint.ts`): el lock solo informa.

import { randomBytes, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { connect } from 'node:net'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { POWER_SETTING_IDS, POWER_VALUE_MAX } from '@shared/availability'
import type { PowerSettingId } from '@shared/availability'
import { isMachineIconId, MACHINE_ICON_INVALID_MESSAGE, parseMachineIcon } from '@shared/machineIcons'
import { DEFAULT_LISTEN_PORT, MACHINE_NAME_MAX } from '@shared/types'
import type { HostAutostart, ListenConfig, ListenPatch, MachineIconChoice, MachineIconId } from '@shared/types'
import { writeFileAtomic } from '../store/appStore'

export const HOST_LOCK_FILE = 'host.lock'
export const LOCAL_TOKEN_FILE = 'local-client.token'
export const HOST_CONFIG_FILE = 'host.json'

const TOKEN_PATTERN = /^[0-9a-f]{64}$/
/** Tiempo para comprobar que el endpoint de un lock contesta. */
export const ENDPOINT_PROBE_TIMEOUT_MS = 1000

const HostLockSchema = z.object({
  pid: z.number().int().positive(),
  version: z.string(),
  protocol: z.number().int().min(0),
  machineId: z.string().min(1),
  endpoint: z.string().min(1),
  tcp: z.object({ addr: z.string(), port: z.number().int().min(0).max(65535) }).nullable(),
  startedAt: z.string(),
  /** Compilación (`buildInfo.ts`). Los locks anteriores a este campo no lo tienen y siguen valiendo. */
  buildId: z.string().min(1).optional(),
  /** El anfitrión se está parando: ya no atiende y borrará el lock al terminar de guardar. */
  stopping: z.boolean().optional()
})

export type HostLock = z.infer<typeof HostLockSchema>

export interface HostIdentity {
  machineId: string
  /** Nombre visible de la máquina (al crearlo, el del sistema). */
  name: string
  /** Icono que eligió su dueño (`icon` de `host.json`); sin él, ninguno (va el de su tipo). */
  icon?: MachineIconId
}

/** La identidad con el icono, si hay uno elegido. */
function identityOf(machineId: string, name: string, icon: MachineIconId | null): HostIdentity {
  return icon ? { machineId, name, icon } : { machineId, name }
}

export async function writeHostLock(userDataDir: string, lock: HostLock): Promise<void> {
  await writeFileAtomic(join(userDataDir, HOST_LOCK_FILE), `${JSON.stringify(lock, null, 2)}\n`)
}

/** El lock tal cual está en disco; null si no hay o no se entiende. */
export async function readHostLock(userDataDir: string): Promise<HostLock | null> {
  try {
    const parsed = HostLockSchema.safeParse(JSON.parse(await fs.readFile(join(userDataDir, HOST_LOCK_FILE), 'utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Borra el lock al salir limpio, solo si sigue siendo de ese pid (otro anfitrión puede haberlo escrito después). */
export async function removeHostLock(userDataDir: string, pid: number = process.pid): Promise<void> {
  const lock = await readHostLock(userDataDir)
  if (lock && lock.pid !== pid) return
  await fs.rm(join(userDataDir, HOST_LOCK_FILE), { force: true })
}

/**
 * Marca el lock de ese pid como `stopping` (al empezar a parar, antes de dejar de escuchar). Devuelve false si el
 * lock ya no es suyo o no existe.
 */
export async function markHostLockStopping(userDataDir: string, pid: number = process.pid): Promise<boolean> {
  const lock = await readHostLock(userDataDir)
  if (!lock || lock.pid !== pid) return false
  if (!lock.stopping) await writeHostLock(userDataDir, { ...lock, stopping: true })
  return true
}

/** ¿Existe ese proceso? (`EPERM` = existe pero es de otro usuario). */
export function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** ¿Acepta conexiones ese endpoint (pipe, socket unix)? Conecta y cierra sin decir nada. */
export function endpointAnswers(endpoint: string, timeoutMs = ENDPOINT_PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ path: endpoint })
    const done = (ok: boolean): void => {
      clearTimeout(timer)
      socket.removeAllListeners()
      socket.on('error', () => undefined)
      socket.destroy()
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

export type HostLockState =
  | { state: 'none' }
  /**
   * `pid`: el proceso ya no existe; `endpoint`: existe pero no contesta y no dice que se esté parando (p. ej. un
   * anfitrión que se cayó y cuyo pid ya es de otro proceso).
   */
  | { state: 'stale'; lock: HostLock; reason: 'pid' | 'endpoint' }
  /** Se está parando (`stopping` y el pid vive): aún guarda; hay que esperar a que salga antes de lanzar otro. */
  | { state: 'stopping'; lock: HostLock }
  | { state: 'live'; lock: HostLock }

export interface LockCheckDeps {
  pidAlive(pid: number): boolean
  endpointAnswers(endpoint: string): Promise<boolean>
}

/** Lee el lock y comprueba si de verdad hay un anfitrión detrás (para el visor). */
export async function checkHostLock(
  userDataDir: string,
  deps: LockCheckDeps = { pidAlive, endpointAnswers: (endpoint) => endpointAnswers(endpoint) }
): Promise<HostLockState> {
  const lock = await readHostLock(userDataDir)
  if (!lock) return { state: 'none' }
  if (!deps.pidAlive(lock.pid)) return { state: 'stale', lock, reason: 'pid' }
  // Aunque el endpoint aún conteste un instante, ya no atiende a nadie nuevo.
  if (lock.stopping) return { state: 'stopping', lock }
  if (!(await deps.endpointAnswers(lock.endpoint))) return { state: 'stale', lock, reason: 'endpoint' }
  return { state: 'live', lock }
}

/** Texto del archivo; null si no existe. */
async function readTextIfExists(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/**
 * Crea el archivo solo si no existe, entero o nada: se escribe un temporal y se enlaza con su nombre (falla con
 * `EEXIST` si otro llegó antes). Devuelve false si ya existía. Si el sistema de archivos no admite enlaces, escribe
 * atómico sin más.
 */
async function createIfMissing(file: string, content: string, mode?: number): Promise<boolean> {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${randomBytes(3).toString('hex')}`
  await fs.writeFile(tmp, content, { encoding: 'utf8', ...(mode !== undefined ? { mode } : {}) })
  try {
    await fs.link(tmp, file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    await writeFileAtomic(file, content, mode !== undefined ? { mode } : {})
    return true
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
  }
}

/** Token del visor local; null si no hay o no es válido. */
export async function readLocalToken(userDataDir: string): Promise<string | null> {
  try {
    const text = (await fs.readFile(join(userDataDir, LOCAL_TOKEN_FILE), 'utf8')).trim()
    return TOKEN_PATTERN.test(text) ? text : null
  } catch {
    return null
  }
}

/** Token del visor local; lo crea (0600) si falta o no vale. */
export async function ensureLocalToken(userDataDir: string): Promise<string> {
  const file = join(userDataDir, LOCAL_TOKEN_FILE)
  const text = await readTextIfExists(file)
  if (text !== null && TOKEN_PATTERN.test(text.trim())) return text.trim()
  const token = randomBytes(32).toString('hex')
  if (text === null) {
    await fs.mkdir(userDataDir, { recursive: true })
    if (await createIfMissing(file, token, 0o600)) return token
    // Otro anfitrión lo creó a la vez: vale el suyo.
    return ensureLocalToken(userDataDir)
  }
  // Estaba roto: se sustituye.
  await writeFileAtomic(file, token, { mode: 0o600 })
  return token
}

const MachineIdSchema = z.uuid()

/**
 * Identidad de la máquina (`host.json`). Si falta, la crea con un `machineId` nuevo, el nombre del sistema y la
 * escucha por Tailscale apagada. Si le falta algo (o no se entiende), lo completa y conserva el resto de claves.
 */
export async function ensureHostIdentity(userDataDir: string, systemName: string = hostname()): Promise<HostIdentity> {
  const file = join(userDataDir, HOST_CONFIG_FILE)
  const defaultName = systemName.trim().slice(0, MACHINE_NAME_MAX) || 'Orquesta'
  const text = await readTextIfExists(file)
  if (text === null) {
    const fresh = { machineId: randomUUID(), name: defaultName, listen: { enabled: false } }
    await fs.mkdir(userDataDir, { recursive: true })
    if (await createIfMissing(file, `${JSON.stringify(fresh, null, 2)}\n`)) {
      return { machineId: fresh.machineId, name: fresh.name }
    }
    // Otro anfitrión lo creó a la vez: vale el suyo.
    return ensureHostIdentity(userDataDir, systemName)
  }

  let data: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) data = parsed as Record<string, unknown>
  } catch (error) {
    console.warn('[host] host.json no válido; se rehace:', error)
  }
  const machineId = MachineIdSchema.safeParse(data['machineId']).success ? (data['machineId'] as string) : null
  const rawName = typeof data['name'] === 'string' ? data['name'].trim().slice(0, MACHINE_NAME_MAX) : ''
  // Un icono que no se conoce no se borra (puede ser de una versión más nueva): solo no se usa.
  const icon = parseMachineIcon(data['icon'])
  if (machineId && rawName) return identityOf(machineId, rawName, icon)

  const next = {
    ...data,
    machineId: machineId ?? randomUUID(),
    name: rawName || defaultName,
    listen: data['listen'] ?? { enabled: false }
  }
  await writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`)
  return identityOf(next.machineId, next.name, icon)
}

// ── Escucha por Tailscale (`listen` de `host.json`) ─────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 65535
}

/**
 * Los cambios de `host.json` (escucha, arranque con el sistema y nombre) leen, cambian su parte y escriben: de uno en
 * uno dentro del proceso, para que uno no pise al otro.
 */
let configWrites: Promise<unknown> = Promise.resolve()

function serializeConfigWrite<T>(write: () => Promise<T>): Promise<T> {
  const run = configWrites.then(write)
  configWrites = run.catch(() => undefined)
  return run
}

/** `listen` tal como esté: solo `enabled: true` la activa; un puerto que falta o no vale es el de por defecto. */
export function parseListenConfig(value: unknown): ListenConfig {
  const listen = isRecord(value) ? value : {}
  return { enabled: listen['enabled'] === true, port: isPort(listen['port']) ? listen['port'] : DEFAULT_LISTEN_PORT }
}

/** Contenido de `host.json` como objeto: vacío si falta y null si no se entiende. */
async function readHostConfig(userDataDir: string): Promise<Record<string, unknown> | null> {
  const text = await readTextIfExists(join(userDataDir, HOST_CONFIG_FILE))
  if (text === null) return {}
  try {
    // Sin la marca de orden de bytes (U+FEFF) que dejan algunos editores de Windows.
    const parsed: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** La escucha de `host.json`; si falta o no se entiende, apagada. */
export async function readListenConfig(userDataDir: string): Promise<ListenConfig> {
  return parseListenConfig((await readHostConfig(userDataDir))?.['listen'])
}

/**
 * Cambia la escucha en `host.json` (atómico). Solo cambia lo pedido: el resto de `host.json` y de `listen`, también
 * lo desconocido, se queda como estaba. Un puerto que no se toca no se escribe (sin él vale el de por defecto).
 */
export async function updateListenConfig(userDataDir: string, patch: ListenPatch): Promise<ListenConfig> {
  if (patch.port !== undefined && !isPort(patch.port)) throw new Error('Puerto no válido.')
  return serializeConfigWrite(() => writeListenConfig(userDataDir, patch))
}

async function writeListenConfig(userDataDir: string, patch: ListenPatch): Promise<ListenConfig> {
  const data = await readHostConfig(userDataDir)
  // Roto: no se pisa (perdería la identidad de la máquina); lo rehace `ensureHostIdentity` al arrancar.
  if (data === null) throw new Error(`${HOST_CONFIG_FILE} no se entiende; no se cambia la escucha.`)
  const listen: Record<string, unknown> = { ...(isRecord(data['listen']) ? data['listen'] : {}) }
  if (patch.enabled !== undefined) listen['enabled'] = patch.enabled
  else if (typeof listen['enabled'] !== 'boolean') listen['enabled'] = false
  if (patch.port !== undefined) listen['port'] = patch.port
  await fs.mkdir(userDataDir, { recursive: true })
  await writeFileAtomic(join(userDataDir, HOST_CONFIG_FILE), `${JSON.stringify({ ...data, listen }, null, 2)}\n`)
  return parseListenConfig(listen)
}

// ── Arranque con el sistema (`autostart` de `host.json`) ─────────────────────────────────────────────────────

/** `autostart` tal como esté: `{ enabled: true | false }`; cualquier otra cosa (o nada) es «sin decidir». */
export function parseAutostart(value: unknown): HostAutostart {
  const enabled = isRecord(value) ? value['enabled'] : undefined
  return { enabled: typeof enabled === 'boolean' ? enabled : null }
}

/** El arranque con el sistema de `host.json`; si falta o no se entiende, sin decidir. */
export async function readAutostart(userDataDir: string): Promise<HostAutostart> {
  return parseAutostart((await readHostConfig(userDataDir))?.['autostart'])
}

/**
 * Guarda el arranque con el sistema en `host.json` (atómico). Como la escucha: el resto de `host.json` y de
 * `autostart`, también lo desconocido, se queda como estaba.
 */
export function updateAutostart(userDataDir: string, enabled: boolean): Promise<HostAutostart> {
  return serializeConfigWrite(() => writeAutostart(userDataDir, enabled))
}

async function writeAutostart(userDataDir: string, enabled: boolean): Promise<HostAutostart> {
  const data = await readHostConfig(userDataDir)
  if (data === null) throw new Error(`${HOST_CONFIG_FILE} no se entiende; no se cambia el arranque con el sistema.`)
  const autostart: Record<string, unknown> = { ...(isRecord(data['autostart']) ? data['autostart'] : {}), enabled }
  await fs.mkdir(userDataDir, { recursive: true })
  await writeFileAtomic(join(userDataDir, HOST_CONFIG_FILE), `${JSON.stringify({ ...data, autostart }, null, 2)}\n`)
  return { enabled }
}

// ── Nombre de la máquina (`name` de `host.json`, «Este equipo») ───────────────────────────────────────────────

// eslint-disable-next-line no-control-regex
const NAME_CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/**
 * Cambia el nombre de la máquina en `host.json` (atómico, en la misma cola que la escucha y el arranque). Sin
 * espacios a los lados; vacío, demasiado largo o con saltos de línea, no vale. El resto de `host.json` se queda como
 * estaba; si le faltara el `machineId`, se escribe el de esta máquina (`machineId`), para no perder su identidad.
 */
export function updateMachineName(userDataDir: string, machineId: string, name: string): Promise<HostIdentity> {
  const next = name.trim()
  if (next === '') return Promise.reject(new Error('Escribe un nombre para este equipo.'))
  if (next.length > MACHINE_NAME_MAX) return Promise.reject(new Error('El nombre es demasiado largo.'))
  if (NAME_CONTROL_CHARS.test(next)) {
    return Promise.reject(new Error('El nombre no puede tener saltos de línea ni caracteres de control.'))
  }
  return serializeConfigWrite(() => writeMachineName(userDataDir, machineId, next))
}

async function writeMachineName(userDataDir: string, machineId: string, name: string): Promise<HostIdentity> {
  const data = await readHostConfig(userDataDir)
  if (data === null) throw new Error(`${HOST_CONFIG_FILE} no se entiende; no se cambia el nombre.`)
  const id = MachineIdSchema.safeParse(data['machineId']).success ? (data['machineId'] as string) : machineId
  await fs.mkdir(userDataDir, { recursive: true })
  await writeFileAtomic(
    join(userDataDir, HOST_CONFIG_FILE),
    `${JSON.stringify({ ...data, machineId: id, name }, null, 2)}\n`
  )
  return { machineId: id, name }
}

// ── Copia de la energía de antes del perfil «oficina» (`powerBackup` de `host.json`) ──────────────────────────

/** Valores con corriente de antes del perfil oficina, por ajuste (`@shared/availability`), y de qué plan. */
export interface PowerBackup {
  /** Cuándo se guardó (epoch ms). */
  at: number
  /** GUID del plan de energía al que se aplicó. */
  scheme: string
  ac: Partial<Record<PowerSettingId, number>>
}

const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** `powerBackup` tal como esté; null si falta o no se entiende (un valor que no vale se descarta). */
export function parsePowerBackup(value: unknown): PowerBackup | null {
  if (!isRecord(value)) return null
  const at = value['at']
  const scheme = value['scheme']
  const ac = isRecord(value['ac']) ? value['ac'] : null
  if (typeof at !== 'number' || !Number.isFinite(at) || typeof scheme !== 'string' || !GUID_PATTERN.test(scheme) || !ac) {
    return null
  }
  const values: Partial<Record<PowerSettingId, number>> = {}
  for (const id of POWER_SETTING_IDS) {
    const v = ac[id]
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= POWER_VALUE_MAX) values[id] = v
  }
  return Object.keys(values).length > 0 ? { at, scheme: scheme.toLowerCase(), ac: values } : null
}

/** La copia de `host.json`; null si no hay o no se entiende. */
export async function readPowerBackup(userDataDir: string): Promise<PowerBackup | null> {
  return parsePowerBackup((await readHostConfig(userDataDir))?.['powerBackup'])
}

/**
 * Guarda (o, con null, quita) la copia en `host.json` (atómico, en la misma cola que lo demás). El resto de
 * `host.json`, también lo desconocido, se queda como estaba.
 */
export function updatePowerBackup(userDataDir: string, backup: PowerBackup | null): Promise<void> {
  return serializeConfigWrite(async () => {
    const data = await readHostConfig(userDataDir)
    if (data === null) throw new Error(`${HOST_CONFIG_FILE} no se entiende; no se guarda la copia de la energía.`)
    if (backup === null && !Object.hasOwn(data, 'powerBackup')) return
    const { powerBackup: _previous, ...rest } = data
    const next = backup === null ? rest : { ...data, powerBackup: backup }
    await fs.mkdir(userDataDir, { recursive: true })
    await writeFileAtomic(join(userDataDir, HOST_CONFIG_FILE), `${JSON.stringify(next, null, 2)}\n`)
  })
}

// ── Icono de la máquina (`icon` de `host.json`, «Este equipo») ────────────────────────────────────────────────

/**
 * Cambia el icono de la máquina en `host.json` (atómico, en la misma cola que el nombre, la escucha y el arranque).
 * null quita la clave: vuelve el de su tipo. Como con el nombre, el resto de `host.json` se queda como estaba y, si le
 * faltara el `machineId`, se escribe el de esta máquina.
 */
export function updateMachineIcon(
  userDataDir: string,
  machineId: string,
  icon: MachineIconId | null
): Promise<MachineIconChoice> {
  if (icon !== null && !isMachineIconId(icon)) return Promise.reject(new Error(MACHINE_ICON_INVALID_MESSAGE))
  return serializeConfigWrite(() => writeMachineIcon(userDataDir, machineId, icon))
}

async function writeMachineIcon(
  userDataDir: string,
  machineId: string,
  icon: MachineIconId | null
): Promise<MachineIconChoice> {
  const data = await readHostConfig(userDataDir)
  if (data === null) throw new Error(`${HOST_CONFIG_FILE} no se entiende; no se cambia el icono.`)
  const id = MachineIdSchema.safeParse(data['machineId']).success ? (data['machineId'] as string) : machineId
  const { icon: _previous, ...rest } = data
  const next = icon === null ? { ...rest, machineId: id } : { ...data, machineId: id, icon }
  await fs.mkdir(userDataDir, { recursive: true })
  await writeFileAtomic(join(userDataDir, HOST_CONFIG_FILE), `${JSON.stringify(next, null, 2)}\n`)
  return { machineId: id, icon }
}
