// Lista global de agentes: los agentes vivos de todos los proyectos y spaces, del más urgente al menos.
import type { AgentInfo, Space } from '@shared/types'
import { baseName, isAlive } from './format'
import { spaceOfProject } from './paths'
import { displayState, type SeenDone, type VisibleState } from './agentState'

/**
 * Orden de la lista: te necesita, error, terminado sin ver, trabajando, esperando, visto, en espera (y
 * cerrándose al final).
 */
const TRAY_ORDER: Record<VisibleState, number> = {
  'needs-input': 0,
  failed: 1,
  done: 2,
  working: 3,
  waiting: 4,
  seen: 5,
  idle: 6,
  closing: 7,
  closed: 8
}

/** Agentes vivos ordenados por urgencia; dentro de cada estado, el que lleva más tiempo en él primero. */
export function trayAgents(agents: readonly AgentInfo[], seenDone: SeenDone = {}): AgentInfo[] {
  return agents
    .filter((a) => isAlive(a.runtime.status))
    .map((agent) => ({ agent, rank: TRAY_ORDER[displayState(agent, seenDone)], since: sinceMs(agent) }))
    .sort((x, y) => x.rank - y.rank || x.since - y.since)
    .map((x) => x.agent)
}

/** De dónde es un agente: «space · proyecto», o solo el proyecto si está fuera de cualquier space. */
export function agentPlace(projectPath: string, spaces: readonly Space[], windows: boolean): string {
  const space = spaceOfProject(spaces, projectPath, windows)
  const project = baseName(projectPath)
  return space ? `${space.name} · ${project}` : project
}

/** Lo mismo, corto para una línea: «space/proyecto», o solo el proyecto. */
export function agentPlaceShort(projectPath: string, spaces: readonly Space[], windows: boolean): string {
  const space = spaceOfProject(spaces, projectPath, windows)
  const project = baseName(projectPath)
  return space ? `${space.name}/${project}` : project
}

/** Estados que piden atención, por orden: el atajo «siguiente que me necesita» los recorre. */
const PENDING_ORDER: Partial<Record<VisibleState, number>> = { 'needs-input': 0, failed: 1, done: 2 }

/**
 * Cola del atajo «siguiente que me necesita»: te necesita, error y terminado sin ver; dentro de cada uno,
 * el que lleva más tiempo así primero.
 */
export function pendingQueue(agents: readonly AgentInfo[], seenDone: SeenDone): AgentInfo[] {
  return agents
    .filter((a) => isAlive(a.runtime.status))
    .map((agent) => ({ agent, rank: PENDING_ORDER[displayState(agent, seenDone)], since: sinceMs(agent) }))
    .filter((x): x is { agent: AgentInfo; rank: number; since: number } => x.rank !== undefined)
    .sort((x, y) => x.rank - y.rank || x.since - y.since)
    .map((x) => x.agent)
}

/**
 * Siguiente agente pendiente tras `currentId`; si el actual no está en la cola (o no hay), el primero.
 * Al final vuelve a empezar. null si no hay ninguno pendiente o el único es el actual.
 */
export function nextPendingAgent(
  agents: readonly AgentInfo[],
  seenDone: SeenDone,
  currentId: string | null
): string | null {
  const queue = pendingQueue(agents, seenDone)
  if (queue.length === 0) return null
  const index = queue.findIndex((a) => a.record.id === currentId)
  const next = queue[(index + 1) % queue.length].record.id
  return next === currentId ? null : next
}

function sinceMs(agent: AgentInfo): number {
  const ms = Date.parse(agent.runtime.activitySince)
  return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms
}
