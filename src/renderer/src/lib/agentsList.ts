// Vista «Agentes» (capa pro): todos los agentes vivos, agrupados por máquina › space › repo. Con pocos, tarjetas; a
// partir de `LIST_MIN`, lista agrupada; a partir de `FILTERS_MIN`, filtros (estado, máquina, space, IA) y búsqueda.
// Lógica pura: reparto por repo dentro de cada space, filtros y búsqueda.
import type { FieldGroup } from './agentsView'
import type { VisibleState } from './agentState'
import { focusShape, normalizeText, sinceText, waitText, type FocusShape } from './focus'
import { baseName } from './format'
import { nestUnderParents } from './agentLinks'
import type { Rect, Size } from './peek'

/** Desde cuántos agentes la vista pasa de tarjetas a lista agrupada (`01-principios` §3.4). */
export const LIST_MIN = 6
/** Desde cuántos agentes aparecen los filtros y la búsqueda. */
export const FILTERS_MIN = 20

export type AgentsLayout = 'grid' | 'list'

/** Tarjetas con pocos agentes; lista agrupada desde `LIST_MIN`. */
export function agentsLayout(count: number): AgentsLayout {
  return count >= LIST_MIN ? 'list' : 'grid'
}

export function showFilters(count: number): boolean {
  return count >= FILTERS_MIN
}

// ── Repos ─────────────────────────────────────────────────────────────────────────────────────────

export interface RepoGroup {
  /** Ruta del repo (dos repos con el mismo nombre en un space no se mezclan). */
  key: string
  name: string
  /** Claves de sus agentes, en el orden del space (creación), con los hijos justo bajo su padre. */
  ids: string[]
  /** Sangrado de los hijos (creados por otro agente del mismo repo): 1, 2…; falta si no hay ninguno. */
  depth?: Record<string, number>
}

export interface SpaceGroup extends FieldGroup {
  repos: RepoGroup[]
}

/**
 * Reparte los agentes de cada space por repo. Los repos van por nombre (orden fijo: un estado nunca mueve nada) y,
 * dentro, en el orden del space. `pathOf` da la ruta del repo de cada agente; uno sin ruta no se pinta. Con
 * `parentOf`, los agentes creados por otro del mismo repo van justo bajo su padre, sangrados.
 */
export function splitByRepo(
  groups: readonly FieldGroup[],
  pathOf: (id: string) => string | undefined,
  parentOf?: (id: string) => string | null
): SpaceGroup[] {
  return groups.map((group) => {
    const repos = new Map<string, RepoGroup>()
    for (const id of group.ids) {
      const path = pathOf(id)
      if (path === undefined) continue
      const repo = repos.get(path)
      if (repo) repo.ids.push(id)
      else repos.set(path, { key: path, name: baseName(path), ids: [id] })
    }
    if (parentOf) {
      for (const repo of repos.values()) {
        const nested = nestUnderParents(repo.ids, parentOf)
        repo.ids = nested.ids
        if (Object.keys(nested.depth).length > 0) repo.depth = nested.depth
      }
    }
    const sorted = [...repos.values()].sort(
      (a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) || a.key.localeCompare(b.key)
    )
    return { ...group, ids: sorted.flatMap((r) => r.ids), repos: sorted }
  })
}

/** Solo los agentes de `keep`; sin los repos y los spaces que se quedan vacíos. */
export function keepIds(groups: readonly SpaceGroup[], keep: ReadonlySet<string>): SpaceGroup[] {
  const out: SpaceGroup[] = []
  for (const group of groups) {
    const repos = group.repos
      .map((repo) => ({ ...repo, ids: repo.ids.filter((id) => keep.has(id)) }))
      .filter((repo) => repo.ids.length > 0)
    if (repos.length > 0) out.push({ ...group, ids: repos.flatMap((r) => r.ids), repos })
  }
  return out
}

// ── Filtros y búsqueda ────────────────────────────────────────────────────────────────────────────

export interface AgentFilter {
  shape: FocusShape | null
  machineId: string | null
  /** Clave del space (`FieldGroup.key`). */
  space: string | null
  provider: string | null
  query: string
}

export const NO_FILTER: AgentFilter = { shape: null, machineId: null, space: null, provider: null, query: '' }

/** Algún filtro o búsqueda en marcha. */
export function filterActive(filter: AgentFilter): boolean {
  return (
    filter.shape !== null ||
    filter.machineId !== null ||
    filter.space !== null ||
    filter.provider !== null ||
    filter.query.trim() !== ''
  )
}

/** Lo que se filtra de cada agente. */
export interface FilterSubject {
  shape: FocusShape
  machineId: string
  space: string
  provider: string
  /** Nombre, repo, space, rama y máquina: lo que encuentra la búsqueda. */
  words: readonly (string | null | undefined)[]
}

/** Cumple todos los filtros y contiene todas las palabras buscadas (sin mayúsculas ni tildes, en cualquier campo). */
export function matchesFilter(subject: FilterSubject, filter: AgentFilter): boolean {
  if (filter.shape !== null && subject.shape !== filter.shape) return false
  if (filter.machineId !== null && subject.machineId !== filter.machineId) return false
  if (filter.space !== null && subject.space !== filter.space) return false
  if (filter.provider !== null && subject.provider !== filter.provider) return false
  const terms = normalizeText(filter.query).split(/\s+/).filter(Boolean)
  if (terms.length === 0) return true
  const haystack = normalizeText(subject.words.filter(Boolean).join(' '))
  return terms.every((term) => haystack.includes(term))
}

/** Un filtro que ya no tiene sentido (la máquina, el space o la IA ya no están) se quita. */
export function pruneFilter(
  filter: AgentFilter,
  available: { machines: readonly string[]; spaces: readonly string[]; providers: readonly string[] }
): AgentFilter {
  const machineId = filter.machineId !== null && available.machines.includes(filter.machineId) ? filter.machineId : null
  const space = filter.space !== null && available.spaces.includes(filter.space) ? filter.space : null
  const provider = filter.provider !== null && available.providers.includes(filter.provider) ? filter.provider : null
  if (machineId === filter.machineId && space === filter.space && provider === filter.provider) return filter
  return { ...filter, machineId, space, provider }
}

/** «12 de 40» cuando un filtro deja fuera a alguno; null si se ven todos. */
export function shownText(shown: number, total: number): string | null {
  return shown < total ? `${shown} de ${total}` : null
}

// ── Tiempo y detalle del estado ───────────────────────────────────────────────────────────────────

/**
 * El tiempo de una fila dicho según su estado, para que diga qué mide: «espera 5 min», «falló hace 5 min», «terminó
 * hace 5 min» (los de Foco, `sinceText`), «lleva 5 min» trabajando, «terminó hace 5 min» si ya lo viste y «desde hace
 * 5 min» en espera. Cerrándose o cerrado, nada.
 */
export function rowTime(state: VisibleState, since: string | undefined, now: number): string | null {
  if (!since) return null
  const shape = focusShape(state)
  if (shape === 'needs' || shape === 'error' || shape === 'done') return sinceText(shape, since, now)
  const time = waitText(since, now)
  if (time === null) return null
  const ago = time === '<1 min' ? 'ahora' : `hace ${time}`
  switch (state) {
    case 'working':
    case 'waiting':
      return `lleva ${time}`
    case 'seen':
      return time === '<1 min' ? 'terminó ahora' : `terminó ${ago}`
    case 'idle':
      return time === '<1 min' ? 'en espera ahora' : `desde ${ago}`
    default:
      return null
  }
}

/** Lo que va tras la palabra del estado cuando el de Foco junta varios: «Visto · en espera», «Dormido · cerrándose». */
export function stateDetail(state: VisibleState): string | null {
  switch (state) {
    case 'idle':
      return 'en espera'
    case 'closing':
      return 'cerrándose'
    case 'closed':
      return 'cerrado'
    default:
      return null
  }
}

// ── Minimodal en la lista ─────────────────────────────────────────────────────────────────────────

/**
 * Posición del minimodal de una fila de la lista (ancha: a su lado no cabe): debajo, alineado con su borde derecho; si
 * abajo no cabe, encima; si tampoco, lo más abajo posible sin salirse. Nunca por encima del margen superior.
 */
export function placeUnder(anchor: Rect, panel: Size, viewport: Size, gap: number): { top: number; left: number } {
  const left = Math.max(gap, Math.min(anchor.right - panel.width, viewport.width - gap - panel.width))
  const below = anchor.bottom + gap / 2
  const above = anchor.top - gap / 2 - panel.height
  let top: number
  if (below + panel.height <= viewport.height - gap) top = below
  else if (above >= gap) top = above
  else top = viewport.height - gap - panel.height
  return { top: Math.max(gap, top), left }
}
