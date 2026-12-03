// Valores por defecto de un agente nuevo: los usa el lanzamiento con un clic y el diálogo de opciones.
import type { AgentColor, AgentKind, AgentRecord, ProjectInspection } from '@shared/types'
import { agentColor, firstUnusedColor } from './agentColors'

export const AGENT_TITLE_MAX = 120

const NUMBERED_TITLE = /^agente\s+(\d+)$/i

/** «Agente N» con el primer N libre (desde 1) entre los títulos dados. */
export function nextAgentTitle(titles: Iterable<string>): string {
  const taken = new Set<number>()
  for (const title of titles) {
    const match = NUMBERED_TITLE.exec(title.trim())
    if (match) taken.add(Number(match[1]))
  }
  let n = 1
  while (taken.has(n)) n++
  return `Agente ${n}`
}

export interface AgentDefaults {
  title: string
  kind: AgentKind
  worktree: boolean
  color: AgentColor
}

/**
 * Valores por defecto para un agente nuevo del proyecto. `agents` son los del proyecto en el store
 * (vivos y cerrados). Sin inspección todavía: Claude normal y sin worktree.
 * Modelo, esfuerzo y permisos no se fijan: se omiten y Claude Code usa los suyos.
 */
export function agentDefaults(
  inspection: ProjectInspection | null,
  agents: Pick<AgentRecord, 'id' | 'title' | 'color'>[]
): AgentDefaults {
  return {
    title: nextAgentTitle(agents.map((a) => a.title)),
    kind: inspection?.orchestrator ? 'orchestrator' : 'claude',
    worktree: inspection !== null && inspection.hasCommits && inspection.liveAgentCount > 0,
    color: firstUnusedColor(agents.map((a) => agentColor(a)))
  }
}

/** Título que se guarda al renombrar; null si no hay que cambiar nada (vacío o igual). */
export function renamedTitle(input: string, current: string): string | null {
  const title = input.trim().slice(0, AGENT_TITLE_MAX)
  return title === '' || title === current ? null : title
}
