// Vistazo a un agente en un panel flotante (minimodal de la vista «Agentes» y chip «Resumen» de la tarjeta):
// dónde se coloca y qué se enseña.
import type { AgentRuntimeState, AgentWaiting } from '@shared/types'
import { waitingDetail, type VisibleState } from './agentState'
import { stripMarkdown, truncateText } from './summary'

export interface Rect {
  top: number
  left: number
  right: number
  bottom: number
}

export interface Size {
  width: number
  height: number
}

/** Lado preferido del ancla; si no cabe, se pasa al otro. */
export type PeekSide = 'left' | 'right'

export const PEEK_MARGIN = 8

/**
 * Posición fija del panel junto al ancla: al lado pedido (o al otro si no cabe), alineado con su borde de
 * arriba y subiendo lo que haga falta para no salirse por abajo. Nunca por encima del margen superior.
 */
export function placePeek(
  anchor: Rect,
  panel: Size,
  viewport: Size,
  side: PeekSide,
  margin = PEEK_MARGIN
): { top: number; left: number } {
  const rightLeft = anchor.right + margin
  const leftLeft = anchor.left - margin - panel.width
  const fitsRight = rightLeft + panel.width <= viewport.width - margin
  const fitsLeft = leftLeft >= margin
  let left = side === 'right' ? (fitsRight || !fitsLeft ? rightLeft : leftLeft) : fitsLeft || !fitsRight ? leftLeft : rightLeft
  left = Math.max(margin, Math.min(left, viewport.width - margin - panel.width))
  const top = Math.max(margin, Math.min(anchor.top, viewport.height - margin - panel.height))
  return { top, left }
}

/** Caracteres del último mensaje que se ven antes de «Ver más». */
export const PEEK_PREVIEW_CHARS = 280

type PeekRuntime = Pick<AgentRuntimeState, 'status' | 'activity' | 'summary' | 'lastMessage' | 'waiting'>

export type PeekBody =
  /**
   * Terminado con resumen: el resumen y, aparte, el mensaje completo (null si no hay o si dice lo mismo).
   * `includesSummary`: el mensaje empieza por el resumen; al desplegarlo, el resumen sobra.
   */
  | { kind: 'summary'; text: string; fullMessage: string | null; includesSummary: boolean }
  /** Sin resumen: el último mensaje recortado; `long` si hay más que ver. */
  | { kind: 'message'; preview: string; full: string; long: boolean }
  /** Nada que leer: una línea según el estado. */
  | { kind: 'status'; text: string }

/** Texto para comparar resumen y mensaje: sin Markdown y con los espacios juntos. */
function comparableText(text: string): string {
  return stripMarkdown(text).replace(/\s+/g, ' ').trim()
}

/** Qué se enseña en el cuerpo del panel: resumen, último mensaje o una línea según el estado. */
export function peekBody(state: VisibleState, runtime: PeekRuntime): PeekBody {
  const message = runtime.lastMessage?.trim() ?? ''
  // Su línea «Resumen: …» en cualquier estado (listo, visto, esperando…): se borra al empezar otro turno.
  const own = runtime.summary?.trim()
  const summary = own ? stripMarkdown(own) : null
  if (summary) {
    const shortText = comparableText(summary)
    const fullText = message === '' ? '' : comparableText(message)
    if (fullText === '' || fullText === shortText) {
      return { kind: 'summary', text: summary, fullMessage: null, includesSummary: false }
    }
    return { kind: 'summary', text: summary, fullMessage: message, includesSummary: fullText.startsWith(shortText) }
  }
  const plain = message === '' ? '' : stripMarkdown(message)
  if (plain !== '') {
    return {
      kind: 'message',
      preview: truncateText(plain, PEEK_PREVIEW_CHARS),
      full: message,
      long: plain.length > PEEK_PREVIEW_CHARS
    }
  }
  return { kind: 'status', text: peekStatusText(state, runtime.waiting) }
}

/** «2 subagentes», «una tarea programada», «su objetivo»…: lo que espera, para «Esperando a …». */
function waitingWhat(waiting: AgentWaiting | null | undefined): string | null {
  if (!waiting) return null
  const parts: string[] = []
  const tasks = waitingDetail({ tasks: waiting.tasks, crons: 0, goal: false })
  if (tasks) parts.push(tasks)
  if (waiting.crons === 1) parts.push('una tarea programada')
  else if (waiting.crons > 1) parts.push(`${waiting.crons} tareas programadas`)
  if (waiting.goal) parts.push('su objetivo')
  return parts.length > 0 ? parts.join(', ') : null
}

/** Línea atenuada cuando el agente no tiene nada que leer. */
export function peekStatusText(state: VisibleState, waiting?: AgentWaiting | null): string {
  switch (state) {
    case 'working':
      return 'Trabajando…'
    case 'waiting': {
      const what = waitingWhat(waiting)
      return what ? `Esperando a ${what}` : 'Esperando…'
    }
    case 'needs-input':
      return 'Te necesita: ábrelo para ver qué pide'
    case 'done':
    case 'seen':
      return 'Terminó sin dejar mensaje'
    case 'failed':
      return 'Terminó con un error'
    case 'idle':
      return 'Esperando un encargo'
    case 'closing':
      return 'Cerrándose…'
    case 'closed':
      return 'Cerrado'
  }
}
