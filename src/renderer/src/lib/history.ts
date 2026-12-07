// Agentes dormidos (se pueden reanudar). Los archivados (`archivedAt`, versiones anteriores) no se muestran.
// Funciones puras sobre el historial de main.
import type { AgentExpiry, AgentInfo, AgentRecord } from '@shared/types'
import { samePath } from './paths'

/** Dormidos de un proyecto, del más reciente al más antiguo. */
export function dormantOf<T extends AgentRecord>(history: readonly T[], projectPath: string, windows: boolean): T[] {
  return history
    .filter((r) => !r.archivedAt && samePath(r.projectPath, projectPath, windows))
    .sort((x, y) => y.createdAt.localeCompare(x.createdAt))
}

/** Los que seguían vivos al cerrar la app y aún no se han reanudado ni archivado. */
export function lastSessionAgents<T extends AgentRecord>(history: readonly T[]): T[] {
  return history.filter((r) => r.endedWithApp && !r.archivedAt)
}

/** Ids de los dormidos (no archivados): sus paneles se reservan. */
export function dormantIds(history: AgentRecord[]): Set<string> {
  return new Set(history.filter((r) => !r.archivedAt).map((r) => r.id))
}

const CONVERSATION_GONE = 'la conversación ya no existe'

/** Al reanudarlo, Claude no encontró la conversación: la tarjeta ofrece eliminarlo. */
export function conversationGone(agent: AgentInfo): boolean {
  return (
    agent.runtime.status === 'error' &&
    (agent.runtime.errorMessage ?? '').toLowerCase().includes(CONVERSATION_GONE)
  )
}

// ── Caducidad de la conversación ──────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000

/** Se avisa cuando faltan estos días o menos. */
export const EXPIRY_WARN_DAYS = 7

export interface ExpiryNotice {
  text: string
  /** warn: caduca pronto; gone: ya no existe (no se puede reanudar). */
  tone: 'warn' | 'gone'
  title: string
}

/** Días enteros que faltan (redondeado hacia arriba); 0 si falta un día o menos o ya pasó. */
export function daysUntilExpiry(expiresAt: string, now: number): number | null {
  const at = Date.parse(expiresAt)
  if (Number.isNaN(at)) return null
  const left = at - now
  return left <= DAY_MS ? 0 : Math.ceil(left / DAY_MS)
}

/**
 * Aviso de caducidad de un dormido: «Caduca en 3 días» / «Caduca hoy» desde 7 días antes y, si el transcript
 * ya no existe, «Conversación borrada». null si no hay nada que avisar.
 */
export function expiryNotice(expiry: AgentExpiry | undefined, now: number): ExpiryNotice | null {
  if (!expiry) return null
  if (expiry.gone) {
    return {
      text: 'Conversación borrada',
      tone: 'gone',
      title: 'Claude Code ya no guarda la conversación de este agente: no se puede reanudar.'
    }
  }
  const days = daysUntilExpiry(expiry.expiresAt, now)
  if (days === null || days > EXPIRY_WARN_DAYS) return null
  const text = days === 0 ? 'Caduca hoy' : days === 1 ? 'Caduca mañana' : `Caduca en ${days} días`
  return {
    text,
    tone: 'warn',
    title:
      'Claude Code borra las conversaciones sin uso pasado cierto tiempo (cleanupPeriodDays). ' +
      'Reanuda el agente antes para conservarla.'
  }
}

/** La conversación ya no existe: reanudar fallaría. */
export function isConversationGone(record: Pick<AgentRecord, 'expiry'>): boolean {
  return record.expiry?.gone === true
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
