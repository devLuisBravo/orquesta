// Bandeja global: los agentes vivos de todos los proyectos y spaces, del más urgente al menos.
import type { AgentInfo, Space } from '@shared/types'
import { isAlive } from './format'
import { containerOf } from './paths'
import { mostUrgentState, visibleState, type VisibleState } from './agentState'

/**
 * Orden de la bandeja: te necesita, error, terminado, trabajando, esperando, en espera (y cerrándose al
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

export interface TrayGroup {
  /** null: agentes de proyectos que no están en ningún space. */
  space: Space | null
  agents: AgentInfo[]
  /** Estado más urgente del grupo, para el punto de la cabecera. */
  state: VisibleState | null
}

/**
 * Bandeja agrupada por space (el más interior que contiene el proyecto). Primero el grupo con el
 * agente más urgente; si empatan en urgencia, el space activo y luego por nombre. «Sin space», al final.
 * Dentro de cada grupo, el orden de `trayAgents`.
 */
export function trayGroups(
  agents: readonly AgentInfo[],
  spaces: readonly Space[],
  windows: boolean,
  activeSpaceId: string | null
): TrayGroup[] {
  const groups = new Map<string | null, TrayGroup>()
  for (const agent of trayAgents(agents)) {
    const space = containerOf(spaces, agent.record.projectPath, windows)
    const key = space?.id ?? null
    let group = groups.get(key)
    if (!group) {
      group = { space, agents: [], state: null }
      groups.set(key, group)
    }
    group.agents.push(agent)
  }
  const list = [...groups.values()]
  for (const group of list) group.state = mostUrgentState(group.agents.map((a) => visibleState(a.runtime)))
  // El primer agente de cada grupo es su más urgente: trayAgents ya viene ordenado.
  return list.sort((x, y) => {
    if (!x.space || !y.space) return (x.space ? 0 : 1) - (y.space ? 0 : 1)
    return (
      trayRank(x.agents[0]) - trayRank(y.agents[0]) ||
      (y.space.id === activeSpaceId ? 1 : 0) - (x.space.id === activeSpaceId ? 1 : 0) ||
      x.space.name.localeCompare(y.space.name, 'es', { sensitivity: 'base' })
    )
  })
}

function trayRank(agent: AgentInfo): number {
  return TRAY_ORDER[visibleState(agent.runtime)]
}

function sinceMs(agent: AgentInfo): number {
  const ms = Date.parse(agent.runtime.activitySince)
  return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms
}
