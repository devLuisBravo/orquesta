// Lista global de agentes: los agentes vivos de todos los proyectos y spaces, del más urgente al menos.
import type { AgentInfo, Space } from '@shared/types'
import { baseName, isAlive } from './format'
import { containerOf } from './paths'
import { visibleState, type VisibleState } from './agentState'

/**
 * Orden de la lista: te necesita, error, terminado, trabajando, esperando, en espera (y cerrándose al
 * final).
 */
const TRAY_ORDER: Record<VisibleState, number> = {
  'needs-input': 0,
  failed: 1,
  done: 2,
  working: 3,
  waiting: 4,
  idle: 5,
  closing: 6,
  closed: 7
}

/** Agentes vivos ordenados por urgencia; dentro de cada estado, el que lleva más tiempo en él primero. */
export function trayAgents(agents: readonly AgentInfo[]): AgentInfo[] {
  return agents
    .filter((a) => isAlive(a.runtime.status))
    .map((agent) => ({ agent, rank: trayRank(agent), since: sinceMs(agent) }))
    .sort((x, y) => x.rank - y.rank || x.since - y.since)
    .map((x) => x.agent)
}

/** De dónde es un agente: «space · proyecto», o solo el proyecto si está fuera de cualquier space. */
export function agentPlace(projectPath: string, spaces: readonly Space[], windows: boolean): string {
  const space = containerOf(spaces, projectPath, windows)
  const project = baseName(projectPath)
  return space ? `${space.name} · ${project}` : project
}

function trayRank(agent: AgentInfo): number {
  return TRAY_ORDER[visibleState(agent.runtime)]
}

function sinceMs(agent: AgentInfo): number {
  const ms = Date.parse(agent.runtime.activitySince)
  return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms
}
