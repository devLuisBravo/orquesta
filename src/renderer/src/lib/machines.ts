/**
 * Varias máquinas en la interfaz. Cada agente, space, proyecto, servidor y terminal es de una máquina: en el store
 * llevan su `machineId` y se identifican con claves compuestas (`machineKey`), porque dos máquinas pueden tener los
 * mismos ids o las mismas rutas. Funciones puras.
 */
import type {
  AgentInfo,
  AgentRecord,
  DevServerInfo,
  MachineInfo,
  MachineKind,
  Platform,
  Project,
  Space
} from '@shared/types'
import { machineKey } from './machineKey'
import { normalizePath } from './paths'
import { MAX_USED_ENTRIES, trimUsedAt, type UsedAt } from './recent'

// ── Claves (en `machineKey.ts`, sin dependencias) ─────────────────────────────────────────────────────────

export {
  agentKey,
  findAgent,
  MACHINE_KEY_SEPARATOR,
  machineKey,
  parseMachineKey,
  recordKey,
  serverKey,
  spaceKey
} from './machineKey'

/** Algo que llegó del anfitrión de una máquina, con la máquina apuntada. */
export type OnMachine<T> = T & { readonly machineId: string }
export type MachineAgent = OnMachine<AgentInfo>
export type MachineRecord = OnMachine<AgentRecord>
export type MachineServer = OnMachine<DevServerInfo>
export type MachineSpace = OnMachine<Space>
export type MachineProject = OnMachine<Project>

export function onMachine<T extends object>(machineId: string, item: T): OnMachine<T> {
  return { ...item, machineId }
}

/** Un proyecto (repo) de una máquina. */
export interface ProjectRef {
  machineId: string
  path: string
}

/** Clave de un proyecto: la máquina y su ruta normalizada (con las reglas del sistema de esa máquina). */
export function projectKey(machineId: string, path: string, windows: boolean): string {
  return machineKey(machineId, normalizePath(path, windows))
}

export function sameProject(a: ProjectRef | null, b: ProjectRef | null, windows: boolean): boolean {
  if (!a || !b) return a === b
  return a.machineId === b.machineId && normalizePath(a.path, windows) === normalizePath(b.path, windows)
}

// ── Último uso por máquina ────────────────────────────────────────────────────────────────────────────────

/** Lo de `usedAt` (claves `projectKey`) de una máquina, con las claves como las espera `recent.ts` (la ruta). */
export function usedAtOf(usedAt: UsedAt, machineId: string): UsedAt {
  const prefix = machineKey(machineId, '')
  const out: UsedAt = {}
  for (const [key, time] of Object.entries(usedAt)) if (key.startsWith(prefix)) out[key.slice(prefix.length)] = time
  return out
}

/** Marca un proyecto de esa máquina como usado ahora. */
export function markUsedOn(usedAt: UsedAt, machineId: string, path: string, windows: boolean, now: number): UsedAt {
  const next = { ...usedAt, [projectKey(machineId, path, windows)]: now }
  return Object.keys(next).length > MAX_USED_ENTRIES ? trimUsedAt(next) : next
}

// ── Máquinas ──────────────────────────────────────────────────────────────────────────────────────────────

export const MACHINE_KIND_LABEL: Record<MachineKind, string> = {
  laptop: 'Portátil',
  desktop: 'Sobremesa',
  server: 'Servidor'
}

export const PLATFORM_LABEL: Record<Platform, string> = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
  other: 'Otro sistema'
}

/** Este equipo primero y las demás en su orden. */
export function orderMachines(machines: readonly MachineInfo[]): MachineInfo[] {
  return [...machines.filter((m) => m.isLocal), ...machines.filter((m) => !m.isLocal)]
}

/** Con una sola máquina la interfaz no agrupa nada (queda como siempre). */
export function showMachineGroups(machines: readonly MachineInfo[]): boolean {
  return machines.length > 1
}

/**
 * Una máquina que no es esta y no está conectada: se ve su última foto, atenuada y sin acciones. La de esta ventana
 * nunca (si se cae, la franja «Sin conexión…» y main recarga al volver).
 */
export function isMachineOffline(machine: MachineInfo | undefined): boolean {
  return machine !== undefined && !machine.isLocal && machine.status !== 'online'
}

/** ¿Ese space de esa máquina está oculto en este visor (`hiddenSpaces` de `machines.json`)? */
export function isSpaceHidden(space: { machineId: string; id: string }, machines: readonly MachineInfo[]): boolean {
  const machine = machines.find((m) => m.machineId === space.machineId)
  return machine?.remote?.hiddenSpaces.includes(space.id) ?? false
}

/** Los spaces que se enseñan: sin los que el usuario ocultó de cada máquina. */
export function visibleSpaces<T extends { machineId: string; id: string }>(
  spaces: readonly T[],
  machines: readonly MachineInfo[]
): T[] {
  return spaces.filter((space) => !isSpaceHidden(space, machines))
}

/**
 * Las máquinas cuyos agentes cuentan para la insignia, «te necesita» y «más urgente»: las conectadas (y siempre la de
 * esta ventana, como antes de haber varias). Una que no está en la lista no cuenta.
 */
export function attentionMachines(machines: readonly MachineInfo[], localMachineId: string): Set<string> {
  const ids = new Set<string>([localMachineId])
  for (const m of machines) if (m.isLocal || m.status === 'online') ids.add(m.machineId)
  return ids
}

/** Solo lo de las máquinas que cuentan para los avisos. */
export function forAttention<T extends { machineId: string }>(
  items: readonly T[],
  machines: readonly MachineInfo[],
  localMachineId: string
): T[] {
  const ids = attentionMachines(machines, localMachineId)
  return items.filter((item) => ids.has(item.machineId))
}

export interface MachineGroup<T> {
  machine: MachineInfo
  items: T[]
}

/**
 * Agrupa por máquina en el orden de `orderMachines`. Con `includeEmpty`, también las máquinas sin nada (la columna
 * izquierda las enseña con su cabecera). Lo de una máquina que no está en la lista no sale.
 */
export function groupByMachine<T>(
  items: readonly T[],
  machineOf: (item: T) => string,
  machines: readonly MachineInfo[],
  includeEmpty = false
): MachineGroup<T>[] {
  const byMachine = new Map<string, T[]>()
  for (const item of items) {
    const id = machineOf(item)
    const list = byMachine.get(id)
    if (list) list.push(item)
    else byMachine.set(id, [item])
  }
  const groups: MachineGroup<T>[] = []
  for (const machine of orderMachines(machines)) {
    const list = byMachine.get(machine.machineId) ?? []
    if (list.length > 0 || includeEmpty) groups.push({ machine, items: list })
  }
  return groups
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** «hace un momento», «hace 5 min», «hace 2 h», «hace 3 días». */
export function agoText(since: number, now: number): string {
  const ms = Math.max(0, now - since)
  if (ms < MINUTE) return 'hace un momento'
  if (ms < HOUR) return `hace ${Math.floor(ms / MINUTE)} min`
  if (ms < DAY) return `hace ${Math.floor(ms / HOUR)} h`
  const days = Math.floor(ms / DAY)
  return days === 1 ? 'hace 1 día' : `hace ${days} días`
}

/** «visto hace 5 min» (o «sin conexión» si nunca se vio). */
export function lastSeenText(machine: Pick<MachineInfo, 'lastSeenAt'>, now: number): string {
  return machine.lastSeenAt === null ? 'sin conexión' : `visto ${agoText(machine.lastSeenAt, now)}`
}

/** Title de la cabecera de una máquina: «{nombre} · {SO} · conectada» o «… · sin conexión, visto hace 5 min». */
export function machineTitle(machine: MachineInfo, now: number): string {
  const parts = [machine.name]
  if (machine.platform) parts.push(PLATFORM_LABEL[machine.platform])
  if (machine.status === 'online') parts.push('conectada')
  else if (machine.status === 'connecting') parts.push('conectando')
  else parts.push(machine.lastSeenAt === null ? 'sin conexión' : `sin conexión, ${lastSeenText(machine, now)}`)
  return parts.join(' · ')
}

// ── Última foto de una máquina sin conexión ───────────────────────────────────────────────────────────────

/** Lo último que se supo de una máquina: se sigue viendo (atenuado) mientras no está conectada. */
export interface MachineSnapshot {
  machineId: string
  /** Epoch ms en que se guardó. */
  savedAt: number
  spaces: Space[]
  agents: AgentInfo[]
  servers: DevServerInfo[]
}

export const MACHINE_CACHE_KEY = 'orquesta.machines.cache.v1'

function stripMachine<T extends { machineId: string }>(item: T): Omit<T, 'machineId'> {
  const { machineId: _machineId, ...rest } = item
  return rest
}

/** La foto de una máquina con lo que hay ahora en el store. */
export function snapshotOf(
  state: { spaces: readonly MachineSpace[]; agents: readonly MachineAgent[]; servers: readonly MachineServer[] },
  machineId: string,
  now: number
): MachineSnapshot {
  return {
    machineId,
    savedAt: now,
    spaces: state.spaces.filter((s) => s.machineId === machineId).map((s) => stripMachine(s) as Space),
    agents: state.agents.filter((a) => a.machineId === machineId).map((a) => stripMachine(a) as AgentInfo),
    servers: state.servers.filter((s) => s.machineId === machineId).map((s) => stripMachine(s) as DevServerInfo)
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Solo los elementos con la forma mínima (un id de texto donde toca). */
function listOf<T>(value: unknown, valid: (item: Record<string, unknown>) => boolean): T[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is T => isObject(item) && valid(item))
}

const hasStringId = (item: Record<string, unknown>): boolean => typeof item.id === 'string' && item.id !== ''
const hasRecord = (item: Record<string, unknown>): boolean =>
  isObject(item.record) && hasStringId(item.record) && isObject(item.runtime)
const hasConfig = (item: Record<string, unknown>): boolean => isObject(item.config) && hasStringId(item.config)

/** Las fotos guardadas (`localStorage`), validadas por encima; lo que no tiene forma se ignora. */
export function parseMachineCache(raw: string | null): Record<string, MachineSnapshot> {
  if (!raw) return {}
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!isObject(data)) return {}
  const out: Record<string, MachineSnapshot> = {}
  for (const [machineId, value] of Object.entries(data)) {
    if (!isObject(value) || typeof value.savedAt !== 'number') continue
    out[machineId] = {
      machineId,
      savedAt: value.savedAt,
      spaces: listOf<Space>(value.spaces, (s) => hasStringId(s) && typeof s.path === 'string'),
      agents: listOf<AgentInfo>(value.agents, hasRecord),
      servers: listOf<DevServerInfo>(value.servers, hasConfig)
    }
  }
  return out
}

/** La foto, lista para el store (cada cosa con su máquina). */
export function restoreSnapshot(snapshot: MachineSnapshot): {
  spaces: MachineSpace[]
  agents: MachineAgent[]
  servers: MachineServer[]
} {
  const { machineId } = snapshot
  return {
    spaces: snapshot.spaces.map((s) => onMachine(machineId, s)),
    agents: snapshot.agents.map((a) => onMachine(machineId, a)),
    servers: snapshot.servers.map((s) => onMachine(machineId, s))
  }
}

/** Sustituye lo de una máquina en una lista (manteniendo el resto en su orden). */
export function replaceMachineItems<T extends { machineId: string }>(
  list: readonly T[],
  machineId: string,
  items: readonly T[]
): T[] {
  return [...list.filter((item) => item.machineId !== machineId), ...items]
}
