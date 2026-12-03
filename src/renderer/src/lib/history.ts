// Agentes dormidos (se pueden reanudar) y archivados. Funciones puras sobre el historial de main.
import type { AgentInfo, AgentRecord } from '@shared/types'
import { samePath } from './paths'

/** Dormidos de un proyecto, del más reciente al más antiguo. */
export function dormantOf(history: AgentRecord[], projectPath: string, windows: boolean): AgentRecord[] {
  return history
    .filter((r) => !r.archivedAt && samePath(r.projectPath, projectPath, windows))
    .sort((x, y) => y.createdAt.localeCompare(x.createdAt))
}

/** Archivados de un proyecto, del archivado más reciente al más antiguo. */
export function archivedOf(history: AgentRecord[], projectPath: string, windows: boolean): AgentRecord[] {
  return history
    .filter((r) => r.archivedAt && samePath(r.projectPath, projectPath, windows))
    .sort((x, y) => (y.archivedAt ?? '').localeCompare(x.archivedAt ?? ''))
}

/** Los que seguían vivos al cerrar la app y aún no se han reanudado ni archivado. */
export function lastSessionAgents(history: AgentRecord[]): AgentRecord[] {
  return history.filter((r) => r.endedWithApp && !r.archivedAt)
}

/** Ids de los dormidos (no archivados): sus paneles se reservan. */
export function dormantIds(history: AgentRecord[]): Set<string> {
  return new Set(history.filter((r) => !r.archivedAt).map((r) => r.id))
}

const CONVERSATION_GONE = 'la conversación ya no existe'

/** Al reanudarlo, Claude no encontró la conversación: la tarjeta ofrece archivarlo. */
export function conversationGone(agent: AgentInfo): boolean {
  return (
    agent.runtime.status === 'error' &&
    (agent.runtime.errorMessage ?? '').toLowerCase().includes(CONVERSATION_GONE)
  )
}

/** "3 dic, 14:05" (o "3 dic 2025, 14:05" si no es de este año). */
export function shortDate(iso: string, now: number): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  const day = date.toLocaleDateString('es-ES', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' })
  })
  const time = date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
  return `${day}, ${time}`
}
