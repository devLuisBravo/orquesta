// «Agentes que se coordinan» en la interfaz (`docs/rediseno/04-agentes-y-assist.md`, D7-D9): opciones de Ajustes por
// nivel, el chip «creado por», los hijos sangrados bajo su padre, qué hijos se cierran con él, las líneas del hilo de
// Foco y la ficha de una petición `spawn`. Lógica pura: sin DOM ni store.
import {
  AGENT_NEW_NAME_MAX,
  AGENT_NEW_TASK_MAX,
  type AgentCreatedBy,
  type LinksSee,
  type LinksSend,
  type LinksSpawn,
  type LinksSpawnWhere
} from '@shared/agentLinks'
import type { AgentSpawnDetail, AgentSpawnEdit, AgentRequestResponse } from '@shared/types'
import { machineKey } from './machineKey'

// ── Ajustes ───────────────────────────────────────────────────────────────────────────────────────

export type LinksLevel = 'machine' | 'space' | 'repo'

export interface LinksOption<T extends string> {
  value: T
  label: string
  disabled?: boolean
}

const SEE_LABEL: Record<LinksSee, string> = {
  repo: 'Su repo',
  space: 'Su space',
  machine: 'Este equipo',
  all: 'Todos los equipos (solo leer)'
}

/**
 * Qué ven: «Todos los equipos» solo se elige en el nivel equipo (main lo rechaza en space y repo). Si en otro nivel ya
 * se ve heredado, sale deshabilitado para que el valor actual se pueda leer.
 */
export function linksSeeOptions(level: LinksLevel, current: LinksSee): LinksOption<LinksSee>[] {
  const base: LinksSee[] = ['repo', 'space', 'machine']
  if (level === 'machine') return [...base, 'all' as const].map((value) => ({ value, label: SEE_LABEL[value] }))
  const options: LinksOption<LinksSee>[] = base.map((value) => ({ value, label: SEE_LABEL[value] }))
  if (current === 'all') options.push({ value: 'all', label: SEE_LABEL.all, disabled: true })
  return options
}

export const LINKS_SEND_OPTIONS: readonly LinksOption<LinksSend>[] = [
  { value: 'children', label: 'A los que creó y a su padre' },
  { value: 'visible', label: 'A todos los que ven' }
]

export const LINKS_SPAWN_OPTIONS: readonly LinksOption<LinksSpawn>[] = [
  { value: 'off', label: 'No' },
  { value: 'ask', label: 'Preguntándote' },
  { value: 'auto', label: 'Sin preguntar' }
]

export const LINKS_SPAWN_WHERE_OPTIONS: readonly LinksOption<LinksSpawnWhere>[] = [
  { value: 'repo', label: 'En su repo' },
  { value: 'visible', label: 'En los repos que ve' }
]

/** Un valor en pocas palabras (tooltips de «↺ Usar el heredado»). */
export function linksValueText(key: string, value: unknown): string | null {
  const find = <T extends string>(list: readonly LinksOption<T>[]): string | null =>
    list.find((o) => o.value === value)?.label.toLowerCase() ?? null
  switch (key) {
    case 'linksEnabled':
      return value ? 'sí' : 'no'
    case 'linksSee':
      return typeof value === 'string' && value in SEE_LABEL ? SEE_LABEL[value as LinksSee].toLowerCase() : null
    case 'linksSend':
      return find(LINKS_SEND_OPTIONS)
    case 'linksSpawn':
      return find(LINKS_SPAWN_OPTIONS)
    case 'linksSpawnWhere':
      return find(LINKS_SPAWN_WHERE_OPTIONS)
    case 'linksMaxAgents':
    case 'linksMaxDepth':
      return String(value)
    default:
      return null
  }
}

// ── «Creado por» ──────────────────────────────────────────────────────────────────────────────────

interface LinkRecord {
  id: string
  title: string
  createdBy?: AgentCreatedBy
}

/** Clave (`agentKey`) del padre de un agente; null si lo creó el usuario. */
export function parentKeyOf(record: Pick<LinkRecord, 'createdBy'>): string | null {
  const by = record.createdBy
  return by ? machineKey(by.machineId, by.agentId) : null
}

export interface CreatedByChip {
  /** «creado por api-auth». */
  label: string
  /** Nombre del padre; null si ya no se sabe. */
  name: string | null
  /** Clave del padre si sigue en la sesión (vivo o cerrado) o entre los dormidos: el clic lleva a él. */
  parentKey: string | null
}

/**
 * El chip de un agente creado por otro; null si lo creó el usuario. `titleOf` da el nombre de un agente por su clave
 * (de la sesión o de los dormidos) y null si no está.
 */
export function createdByChip(
  record: Pick<LinkRecord, 'createdBy'>,
  titleOf: (key: string) => string | null
): CreatedByChip | null {
  const key = parentKeyOf(record)
  if (!key) return null
  const name = titleOf(key)
  return name
    ? { label: `creado por ${name}`, name, parentKey: key }
    : { label: 'creado por otro agente', name: null, parentKey: null }
}

// ── Hijos sangrados ───────────────────────────────────────────────────────────────────────────────

/**
 * Los agentes de un repo con cada hijo justo debajo de su padre (y sus hijos debajo de él), sangrados. Un hijo cuyo
 * padre no está en la lista va en su sitio, sin sangrar. Conserva el orden de entrada entre hermanos. `depth` solo
 * lleva los sangrados (≥ 1).
 */
export function nestUnderParents(
  ids: readonly string[],
  parentOf: (id: string) => string | null
): { ids: string[]; depth: Record<string, number> } {
  const inList = new Set(ids)
  const children = new Map<string, string[]>()
  const roots: string[] = []
  for (const id of ids) {
    const parent = parentOf(id)
    if (parent && parent !== id && inList.has(parent)) {
      const list = children.get(parent)
      if (list) list.push(id)
      else children.set(parent, [id])
    } else {
      roots.push(id)
    }
  }
  const out: string[] = []
  const depth: Record<string, number> = {}
  const visit = (id: string, level: number): void => {
    if (out.includes(id)) return
    out.push(id)
    if (level > 0) depth[id] = level
    for (const child of children.get(id) ?? []) visit(child, level + 1)
  }
  for (const id of roots) visit(id, 0)
  // Un ciclo (no debería haberlo): lo que quede, en su orden y sin sangrar.
  for (const id of ids) visit(id, 0)
  return { ids: out, depth }
}

// ── Cerrar en cascada ─────────────────────────────────────────────────────────────────────────────

interface LinkAgent {
  machineId: string
  record: LinkRecord
  runtime: { status: string }
}

/** Hijos vivos (en marcha) de un agente: los que creó él, en su misma máquina. */
export function liveChildren<T extends LinkAgent>(agents: readonly T[], parentKey: string): T[] {
  return agents.filter(
    (a) =>
      a.runtime.status === 'running' &&
      parentKeyOf(a.record) === parentKey &&
      a.record.createdBy?.machineId === a.machineId
  )
}

/** La casilla de cerrar en cascada: «Cerrar también los 2 agentes que creó» / «… el agente que creó». */
export function cascadeCloseLabel(count: number): string {
  return count === 1 ? 'Cerrar también el agente que creó' : `Cerrar también los ${count} agentes que creó`
}

// ── Hilo de Foco ──────────────────────────────────────────────────────────────────────────────────

interface ThreadAgent {
  key: string
  record: LinkRecord & { projectPath: string; createdAt: string }
  runtime: { linkNote?: { text: string; at: string } | null }
}

/** Lo ya contado en el hilo: agentes creados por otro y el último aviso de cada agente. */
export interface LinkSeen {
  spawned: ReadonlySet<string>
  notes: ReadonlyMap<string, string>
}

export const EMPTY_LINK_SEEN: LinkSeen = { spawned: new Set(), notes: new Map() }

/** Una línea sin color del hilo: «**api-auth** creó docs-fix · orquesta» o el texto de un aviso. */
export interface LinkLine {
  /** Nombre en negrita (el padre); null si no hay. */
  name: string | null
  /** Lo que va tras el nombre (o la línea entera sin nombre). */
  text: string
  /** Repo, tras «·». */
  repo: string | null
}

/** «api-auth creó docs-fix · orquesta». */
export function spawnLine(parentName: string | null, childTitle: string, repo: string): LinkLine {
  return parentName
    ? { name: parentName, text: ` creó ${childTitle}`, repo }
    : { name: null, text: `Un agente creó ${childTitle}`, repo }
}

function msOf(iso: string): number {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? 0 : ms
}

/**
 * Lo nuevo para el hilo desde la última vez: agentes con `createdBy` que no se habían visto y avisos (`linkNote`) con
 * un `at` distinto. Solo cuenta lo que pasó desde `since` (así, al recargar, lo de antes no se repite). Devuelve las
 * líneas y lo visto actualizado (el mismo objeto si nada cambia).
 */
export function linkThreadLines(
  agents: readonly ThreadAgent[],
  seen: LinkSeen,
  since: number,
  titleOf: (key: string) => string | null,
  repoOf: (path: string) => string
): { lines: LinkLine[]; seen: LinkSeen } {
  const lines: LinkLine[] = []
  let spawned: Set<string> | null = null
  let notes: Map<string, string> | null = null
  for (const agent of agents) {
    const { key, record } = agent
    if (record.createdBy && !seen.spawned.has(key) && !spawned?.has(key)) {
      spawned ??= new Set(seen.spawned)
      spawned.add(key)
      if (msOf(record.createdAt) >= since) {
        const parent = parentKeyOf(record)
        lines.push(spawnLine(parent ? titleOf(parent) : null, record.title, repoOf(record.projectPath)))
      }
    }
    const note = agent.runtime.linkNote
    if (note && note.text.trim() !== '' && (notes ?? seen.notes).get(key) !== note.at) {
      notes ??= new Map(seen.notes)
      notes.set(key, note.at)
      if (msOf(note.at) >= since) lines.push({ name: null, text: note.text.trim(), repo: null })
    }
  }
  if (!spawned && !notes) return { lines, seen }
  return { lines, seen: { spawned: spawned ?? seen.spawned, notes: notes ?? seen.notes } }
}

// ── «Le pidió» ────────────────────────────────────────────────────────────────────────────────────

/** Etiqueta de «Pediste» en la ficha: «Le pidió api-auth» si el encargo lo mandó otro agente. */
export function askedLabel(from: string | null | undefined): string {
  const name = from?.trim()
  return name ? `Le pidió ${name}` : 'Pediste'
}

// ── Petición `spawn` ──────────────────────────────────────────────────────────────────────────────

/** Lo que se puede cambiar con «Editar» antes de crear. */
export interface SpawnDraft {
  task: string
  name: string
  worktree: boolean
}

export function spawnDraftOf(detail: AgentSpawnDetail): SpawnDraft {
  return { task: detail.task, name: detail.name ?? '', worktree: detail.worktree }
}

/** Errores del borrador en español; vacío si se puede crear. */
export function spawnDraftErrors(draft: SpawnDraft): string[] {
  const errors: string[] = []
  const task = draft.task.trim()
  if (task === '') errors.push('La tarea no puede quedar vacía.')
  else if (task.length > AGENT_NEW_TASK_MAX) errors.push(`La tarea pasa de ${AGENT_NEW_TASK_MAX} caracteres.`)
  if (draft.name.trim().length > AGENT_NEW_NAME_MAX) errors.push(`El nombre pasa de ${AGENT_NEW_NAME_MAX} caracteres.`)
  return errors
}

/**
 * «Crear»: sin editar, `{ decision: 'allow' }`; con «Editar», solo lo que cambió (nombre vacío = automático). null si
 * el borrador no vale.
 */
export function spawnAllowResponse(detail: AgentSpawnDetail, draft: SpawnDraft | null): AgentRequestResponse | null {
  if (!draft) return { decision: 'allow' }
  if (spawnDraftErrors(draft).length > 0) return null
  const edit: AgentSpawnEdit = {}
  const task = draft.task.trim()
  const name = draft.name.trim() === '' ? null : draft.name.trim()
  if (task !== detail.task.trim()) edit.task = task
  if (name !== (detail.name?.trim() || null)) edit.name = name
  if (draft.worktree !== detail.worktree) edit.worktree = draft.worktree
  return Object.keys(edit).length > 0 ? { decision: 'allow', edit } : { decision: 'allow' }
}

/** «Claude · cuenta 2 · opus» (la cuenta solo si se sabe; sin modelo, «el de su IA»). */
export function spawnAiText(providerLabel: string, accountName: string | null, model: string | null): string {
  return [providerLabel, accountName, model ?? 'modelo por defecto'].filter((p): p is string => Boolean(p)).join(' · ')
}

/** «En un worktree nuevo» o «En la carpeta del repo». */
export function spawnWorktreeText(worktree: boolean): string {
  return worktree ? 'En un worktree nuevo' : 'En la carpeta del repo'
}
