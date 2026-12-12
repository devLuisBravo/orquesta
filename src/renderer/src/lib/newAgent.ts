// Valores por defecto de un agente nuevo: los usa el lanzamiento con un clic y el diálogo de opciones.
import {
  DEFAULT_AGENT_DEFAULTS,
  type AgentColor,
  type AgentDefaults,
  type AgentKind,
  type AgentRecord,
  type EffortLevel,
  type IsolationMode,
  type LaunchRequest,
  type PermissionMode,
  type ProjectInspection
} from '@shared/types'
import { agentColor, pickNewAgentColor } from './agentColors'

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

export interface NewAgentValues {
  title: string
  kind: AgentKind
  worktree: boolean
  color: AgentColor
  /** null = el de Claude Code (se omite al lanzar). */
  model: string | null
  effort: EffortLevel | null
  permissionMode: PermissionMode | null
  orchestrate: boolean
}

/**
 * Worktree por defecto según `isolation`: `auto` = si ya hay otro agente vivo en el repo; `always` = siempre;
 * `never` = nunca. Sin commits (o sin inspección todavía) no se puede.
 */
export function defaultWorktree(inspection: ProjectInspection | null, isolation: IsolationMode): boolean {
  if (inspection === null || !inspection.hasCommits) return false
  if (isolation === 'never') return false
  if (isolation === 'always') return true
  return inspection.liveAgentCount > 0
}

/**
 * Valores por defecto para un agente nuevo del proyecto. `agents` son los del proyecto en el store
 * (vivos y cerrados); `prefs`, los «Nuevos agentes» que tocan (con la cascada, los resueltos en ese repo).
 * `liveColors` son los colores de todos los agentes vivos (de este proyecto y de los demás): el color nuevo es
 * aleatorio entre los que no lleva ninguno y, si puede, tampoco uno de los cerrados del proyecto. Sin inspección
 * todavía: Claude normal y sin worktree.
 */
export function agentDefaults(
  inspection: ProjectInspection | null,
  agents: Pick<AgentRecord, 'id' | 'title' | 'color'>[],
  prefs: AgentDefaults = DEFAULT_AGENT_DEFAULTS,
  liveColors: readonly AgentColor[] = [],
  random: () => number = Math.random
): NewAgentValues {
  return {
    title: nextAgentTitle(agents.map((a) => a.title)),
    kind: inspection?.orchestrator ? 'orchestrator' : 'claude',
    worktree: defaultWorktree(inspection, prefs.isolation),
    color: pickNewAgentColor(liveColors, random, agents.map((a) => agentColor(a))),
    model: prefs.model,
    effort: prefs.effort,
    permissionMode: prefs.permissionMode,
    orchestrate: prefs.orchestrate
  }
}

/**
 * Petición de lanzamiento: modelo, esfuerzo y permisos solo si no son null. Con la cascada en main (`cascade`), ni
 * eso ni el modo orquestador: lo que no se elige a mano lo resuelve main (y un valor de un settings del repo no se
 * pasa como flag).
 */
export function launchRequest(projectPath: string, values: NewAgentValues, cascade = false): LaunchRequest {
  const base = { projectPath, title: values.title, kind: values.kind, worktree: values.worktree, color: values.color }
  if (cascade) return base
  return {
    ...base,
    orchestrate: values.orchestrate,
    ...(values.model ? { model: values.model } : {}),
    ...(values.effort ? { effort: values.effort } : {}),
    ...(values.permissionMode ? { permissionMode: values.permissionMode } : {})
  }
}

/** Título que se guarda al renombrar; null si no hay que cambiar nada (vacío o igual). */
export function renamedTitle(input: string, current: string): string | null {
  const title = input.trim().slice(0, AGENT_TITLE_MAX)
  return title === '' || title === current ? null : title
}
