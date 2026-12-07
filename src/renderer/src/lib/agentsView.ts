// Vista «Agentes» del centro: un único campo de tarjetas con todos los agentes vivos, agrupadas por space y
// en orden fijo (el estado nunca mueve una tarjeta: se ve por su estilo). Lógica pura: grupos y orden,
// resumen, etiqueta y tono por estado, borradores y navegación con el teclado. Cada agente y cada space es de
// una máquina: las tarjetas se identifican por la clave del agente (`agentKey`).
import type { AgentInfo, Space } from '@shared/types'
import { isAlive } from './format'
import { spaceOfProject } from './paths'
import { displayState, type SeenDone, type VisibleState } from './agentState'
import { agentKey, machineKey, spaceKey } from './machineKey'
import type { Rect } from './peek'

// ── Etiqueta y tono ───────────────────────────────────────────────────────────────────────────────

/**
 * Tono de la tarjeta, de más a menos marcado: te necesita (naranja) y error (rojo) con anillo y tinte;
 * terminado sin ver y trabajando, claros; esperando, como trabajando pero hueco; visto, en espera y
 * cerrado, atenuados.
 */
export type CardTone = 'needs' | 'error' | 'done' | 'work' | 'wait' | 'seen' | 'idle' | 'closed'

/** Qué pide un agente que te necesita, si se sabe (lo aportará el paso de las peticiones). */
export type NeedKind = 'permission' | 'question' | 'plan'

export interface CardStatus {
  label: string
  tone: CardTone
}

const NEED_LABEL: Record<NeedKind, string> = { permission: 'Permiso', question: 'Pregunta', plan: 'Plan' }

/** Etiqueta corta (con mayúscula) y tono de la tarjeta para un estado. */
export function cardStatus(state: VisibleState, need: NeedKind | null = null): CardStatus {
  switch (state) {
    case 'needs-input':
      return { label: need ? NEED_LABEL[need] : 'Necesita algo', tone: 'needs' }
    case 'failed':
      return { label: 'Error', tone: 'error' }
    case 'done':
      return { label: 'Terminado', tone: 'done' }
    case 'working':
      return { label: 'Trabajando', tone: 'work' }
    case 'waiting':
      return { label: 'Esperando', tone: 'wait' }
    case 'seen':
      return { label: 'Visto', tone: 'seen' }
    case 'idle':
      return { label: 'En espera', tone: 'idle' }
    case 'closing':
      return { label: 'Cerrando…', tone: 'closed' }
    case 'closed':
      return { label: 'Dormido', tone: 'closed' }
  }
}

// ── Grupos y orden ────────────────────────────────────────────────────────────────────────────────

export interface FieldGroup {
  /** Clave del space (`spaceKey`); `machineId|` para los agentes de esa máquina que no son de ningún space. */
  key: string
  machineId: string
  name: string
  /** Claves de sus agentes, en orden de creación. */
  ids: string[]
}

type FieldAgent = AgentInfo & { machineId: string }
type FieldSpace = Space & { machineId: string }

/** Nombre del grupo de los agentes de fuera de cualquier space (p. ej. de un space que se quitó). */
export const LOOSE_GROUP_NAME = 'Fuera de los spaces'

function createdMs(agent: AgentInfo): number {
  const ms = Date.parse(agent.record.createdAt)
  return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms
}

/**
 * Agentes vivos agrupados por space (en el orden de los spaces y, al final, los de fuera de cada máquina) y,
 * dentro de cada grupo, por creación (a igualdad, por orden de apertura). Cada agente va a un space de su
 * máquina (con las reglas de rutas de esa máquina, `windowsOf`). No depende del estado: una tarjeta no cambia de
 * sitio porque su agente trabaje, termine o te necesite. Un agente reanudado vuelve a su sitio.
 */
export function fieldGroups(
  agents: readonly FieldAgent[],
  spaces: readonly FieldSpace[],
  windowsOf: (machineId: string) => boolean
): FieldGroup[] {
  const opened = new Map<string, number>()
  const bySpace = new Map<string, FieldAgent[]>()
  const looseOrder: string[] = []
  agents.forEach((agent, i) => {
    if (!isAlive(agent.runtime.status)) return
    opened.set(agentKey(agent), i)
    const own = spaces.filter((s) => s.machineId === agent.machineId)
    const space = spaceOfProject(own, agent.record.projectPath, windowsOf(agent.machineId))
    const key = space ? spaceKey(space) : machineKey(agent.machineId, '')
    if (!space && !looseOrder.includes(agent.machineId)) looseOrder.push(agent.machineId)
    const list = bySpace.get(key)
    if (list) list.push(agent)
    else bySpace.set(key, [agent])
  })
  const ids = (list: FieldAgent[]): string[] =>
    list
      .slice()
      .sort((a, b) => createdMs(a) - createdMs(b) || (opened.get(agentKey(a)) ?? 0) - (opened.get(agentKey(b)) ?? 0))
      .map(agentKey)
  const groups: FieldGroup[] = []
  for (const space of spaces) {
    const key = spaceKey(space)
    const list = bySpace.get(key)
    if (list) groups.push({ key, machineId: space.machineId, name: space.name, ids: ids(list) })
  }
  for (const machineId of looseOrder) {
    const key = machineKey(machineId, '')
    const list = bySpace.get(key)
    if (list) groups.push({ key, machineId, name: LOOSE_GROUP_NAME, ids: ids(list) })
  }
  return groups
}

/** Orden plano del campo (el de la navegación con J/K). */
export function fieldOrder(groups: readonly FieldGroup[]): string[] {
  return groups.flatMap((g) => g.ids)
}

// ── Resumen ───────────────────────────────────────────────────────────────────────────────────────

export type SummaryKey = 'needs' | 'working' | 'done' | 'waiting'
export type SummaryCounts = Record<SummaryKey, number>

/**
 * Cada estado en su grupo del resumen: te necesita y error → «te necesitan»; trabajando y esperando
 * (volverá a trabajar solo) → «trabajando»; terminado sin ver → «listos»; visto y en espera → «en espera».
 * Cerrándose no cuenta.
 */
const BUCKET: Partial<Record<VisibleState, SummaryKey>> = {
  'needs-input': 'needs',
  failed: 'needs',
  working: 'working',
  waiting: 'working',
  done: 'done',
  seen: 'waiting',
  idle: 'waiting'
}

/** Recuento de los agentes vivos por grupo del resumen. */
export function summaryCounts(agents: readonly FieldAgent[], seenDone: SeenDone): SummaryCounts {
  const counts: SummaryCounts = { needs: 0, working: 0, done: 0, waiting: 0 }
  for (const agent of agents) {
    if (!isAlive(agent.runtime.status)) continue
    const key = BUCKET[displayState(agent, seenDone)]
    if (key) counts[key]++
  }
  return counts
}

/**
 * Agentes vivos que te necesitan: los que piden algo y los que se pararon por un error (el número de la
 * pestaña «Agentes» de la cabecera; el mismo que «te necesitan» del resumen). No depende de lo visto.
 */
export function needsYouCount(agents: readonly AgentInfo[]): number {
  return agents.filter(needsYou).length
}

/** Un agente vivo te necesita: pide algo o se paró por un error. La regla única (vista Agentes, columna, insignia). */
export function needsYou(agent: Pick<AgentInfo, 'runtime'>): boolean {
  if (agent.runtime.status !== 'running') return false
  const activity = agent.runtime.activity
  return activity === 'needs-input' || activity === 'failed'
}

export interface SummaryPart {
  key: SummaryKey
  count: number
  label: string
}

const SUMMARY_LABEL: Record<SummaryKey, [singular: string, plural: string]> = {
  needs: ['te necesita', 'te necesitan'],
  working: ['trabajando', 'trabajando'],
  done: ['listo', 'listos'],
  waiting: ['en espera', 'en espera']
}

const SUMMARY_ORDER: SummaryKey[] = ['needs', 'working', 'done', 'waiting']

/** «7 te necesitan · 6 trabajando · 2 listos · 4 en espera»: las partes que no son 0, en ese orden. */
export function summaryParts(counts: SummaryCounts): SummaryPart[] {
  return SUMMARY_ORDER.filter((key) => counts[key] > 0).map((key) => {
    const count = counts[key]
    const [singular, plural] = SUMMARY_LABEL[key]
    return { key, count, label: count === 1 ? singular : plural }
  })
}

// ── Borradores ────────────────────────────────────────────────────────────────────────────────────

/** Borrador de respuesta de cada agente (clave del agente → texto). Solo en memoria. */
export type Drafts = Readonly<Record<string, string>>

/** Guarda el borrador; uno en blanco se quita. Devuelve el mismo objeto si no cambia nada. */
export function withDraft(drafts: Drafts, agentId: string, text: string): Drafts {
  if (text.trim() === '') {
    if (!(agentId in drafts)) return drafts
    const next = { ...drafts }
    delete next[agentId]
    return next
  }
  return drafts[agentId] === text ? drafts : { ...drafts, [agentId]: text }
}

/** Hay algo escrito para ese agente (la tarjeta lleva ✎). */
export function hasDraft(drafts: Drafts, agentId: string): boolean {
  return (drafts[agentId] ?? '').trim() !== ''
}

// ── Teclado ───────────────────────────────────────────────────────────────────────────────────────

/** La tarjeta seleccionada si sigue en el campo; si no, la primera (o ninguna si está vacío). */
export function currentSelection(order: readonly string[], selectedId: string | null): string | null {
  if (selectedId !== null && order.includes(selectedId)) return selectedId
  return order[0] ?? null
}

/**
 * J/K o ←/→: la siguiente o la anterior en el orden del campo, sin pasar de los extremos. Si no hay
 * selección (o ya no está), la primera al avanzar y la última al retroceder.
 */
export function stepSelection(order: readonly string[], current: string | null, delta: number): string | null {
  if (order.length === 0) return null
  const index = current === null ? -1 : order.indexOf(current)
  if (index === -1) return delta >= 0 ? order[0] : order[order.length - 1]
  return order[Math.max(0, Math.min(order.length - 1, index + delta))]
}

/** Margen para considerar dos tarjetas en la misma fila (px). */
const ROW_TOLERANCE = 2

/**
 * ↑/↓: índice de la tarjeta de la fila de arriba o de abajo más cercana en horizontal a la actual (también
 * salta de un grupo al siguiente). null si no hay fila en esa dirección.
 */
export function verticalNeighbor(rects: readonly Rect[], index: number, direction: 'up' | 'down'): number | null {
  const current = rects[index]
  if (!current) return null
  let rowTop: number | null = null
  for (const r of rects) {
    const beyond = direction === 'down' ? r.top > current.top + ROW_TOLERANCE : r.top < current.top - ROW_TOLERANCE
    if (!beyond) continue
    if (rowTop === null || (direction === 'down' ? r.top < rowTop : r.top > rowTop)) rowTop = r.top
  }
  if (rowTop === null) return null
  const center = (current.left + current.right) / 2
  let best: number | null = null
  let bestDistance = Infinity
  rects.forEach((r, i) => {
    if (Math.abs(r.top - (rowTop as number)) > ROW_TOLERANCE) return
    const distance = Math.abs((r.left + r.right) / 2 - center)
    if (distance < bestDistance) {
      best = i
      bestDistance = distance
    }
  })
  return best
}
