/**
 * Orden por último uso de proyectos y spaces. `usedAt` guarda, por `normalizePath` de la ruta del
 * proyecto, la hora (epoch ms) en que se usó por última vez. Funciones puras.
 */
import type { AgentRuntimeState } from '@shared/types'
import { displayState, mostUrgentState, type SeenDone, type VisibleState } from './agentState'
import { isAlive } from './format'
import { normalizePath, samePath, spaceOfProject } from './paths'

export type UsedAt = Record<string, number>

/** Lo que hace falta de un agente para elegir proyecto. */
export interface AgentLike {
  machineId: string
  record: { id: string; projectPath: string }
  runtime: Pick<AgentRuntimeState, 'status' | 'activity' | 'activitySince'>
}

/** Como mucho se recuerdan estas entradas (las más recientes). */
export const MAX_USED_ENTRIES = 200

/** Solo horas válidas (números finitos > 0) y, como mucho, las `MAX_USED_ENTRIES` más recientes. */
export function trimUsedAt(value: unknown): UsedAt {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const entries = Object.entries(value as Record<string, unknown>).filter(
    (entry): entry is [string, number] =>
      entry[0] !== '' && typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] > 0
  )
  entries.sort((a, b) => b[1] - a[1])
  return Object.fromEntries(entries.slice(0, MAX_USED_ENTRIES))
}

/** Marca un proyecto como usado ahora. */
export function markUsed(usedAt: UsedAt, projectPath: string, windows: boolean, now: number): UsedAt {
  const next = { ...usedAt, [normalizePath(projectPath, windows)]: now }
  return Object.keys(next).length > MAX_USED_ENTRIES ? trimUsedAt(next) : next
}

/** Hora de uso de un proyecto; null si nunca se usó. */
export function projectUsedAt(usedAt: UsedAt, projectPath: string, windows: boolean): number | null {
  return usedAt[normalizePath(projectPath, windows)] ?? null
}

/** Ordena por hora: los usados primero (más reciente arriba); los demás detrás, en su orden (estable). */
function sortByTime<T>(items: readonly T[], timeOf: (item: T) => number | null): T[] {
  return items
    .map((item, index) => ({ item, index, time: timeOf(item) }))
    .sort((a, b) => {
      if (a.time !== null && b.time !== null) return b.time - a.time || a.index - b.index
      if (a.time !== null) return -1
      if (b.time !== null) return 1
      return a.index - b.index
    })
    .map((entry) => entry.item)
}

export function sortProjectsByUse<T extends { path: string }>(
  projects: readonly T[],
  usedAt: UsedAt,
  windows: boolean
): T[] {
  return sortByTime(projects, (p) => projectUsedAt(usedAt, p.path, windows))
}

/** Lo que hace falta de un space para ordenarlo: sus proyectos externos cuentan como suyos. */
interface SpaceItem {
  id: string
  path: string
  extraProjects?: readonly string[]
}

/** Hora de uso de un space: la más reciente de sus proyectos (externos o cuyo space más interior es este). */
export function spaceUsedAt<T extends SpaceItem>(
  space: T,
  spaces: readonly T[],
  usedAt: UsedAt,
  windows: boolean
): number | null {
  let best: number | null = null
  for (const [key, time] of Object.entries(usedAt)) {
    if (best !== null && time <= best) continue
    if (spaceOfProject(spaces, key, windows)?.id === space.id) best = time
  }
  return best
}

export function sortSpacesByUse<T extends SpaceItem>(
  spaces: readonly T[],
  usedAt: UsedAt,
  windows: boolean
): T[] {
  return sortByTime(spaces, (s) => spaceUsedAt(s, spaces, usedAt, windows))
}

/**
 * Proyecto que se abre al entrar en un space: el usado más recientemente; si ninguno tiene hora, el que
 * tenga agentes vivos (el de estado más urgente); si nada, el primero.
 */
export function projectToOpen<T extends { path: string }>(
  projects: readonly T[],
  usedAt: UsedAt,
  agents: readonly AgentLike[],
  windows: boolean,
  seenDone: SeenDone = {}
): T | null {
  const [mostRecent] = sortProjectsByUse(projects, usedAt, windows)
  if (mostRecent && projectUsedAt(usedAt, mostRecent.path, windows) !== null) return mostRecent
  let best: { project: T; state: VisibleState | null } | null = null
  for (const project of projects) {
    const live = agents.filter(
      (a) => isAlive(a.runtime.status) && samePath(a.record.projectPath, project.path, windows)
    )
    if (live.length === 0) continue
    const state = mostUrgentState(live.map((a) => displayState(a, seenDone)))
    if (!best || (state !== null && (best.state === null || mostUrgentState([best.state, state]) !== best.state))) {
      best = { project, state }
    }
  }
  return best?.project ?? projects[0] ?? null
}
