// Bandeja global: los agentes vivos de todos los proyectos y spaces, del más urgente al menos.
import type { AgentInfo } from '@shared/types'
import { isAlive } from './format'
import { visibleState, type VisibleState } from './agentState'

/** Orden de la bandeja: te necesita, error, terminado, trabajando, en espera (y cerrándose al final). */
const TRAY_ORDER: Record<VisibleState, number> = {
  'needs-input': 0,
  failed: 1,
  done: 2,
  working: 3,
  idle: 4,
  closing: 5,
  closed: 6
}

/** Agentes vivos ordenados por urgencia; dentro de cada estado, el que lleva más tiempo en él primero. */
export function trayAgents(agents: readonly AgentInfo[]): AgentInfo[] {
  return agents
    .filter((a) => isAlive(a.runtime.status))
    .map((agent) => ({ agent, rank: TRAY_ORDER[visibleState(agent.runtime)], since: sinceMs(agent) }))
    .sort((x, y) => x.rank - y.rank || x.since - y.since)
    .map((x) => x.agent)
}

function sinceMs(agent: AgentInfo): number {
  const ms = Date.parse(agent.runtime.activitySince)
  return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms
}
