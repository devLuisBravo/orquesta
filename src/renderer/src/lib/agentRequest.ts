// Lo que pide un agente (permiso, pregunta o plan) y se responde desde el minimodal de la vista «Agentes».
// Lógica pura: el formulario de las preguntas, la respuesta que se manda y los textos breves.
import type {
  AgentRequest,
  AgentRequestKind,
  AgentRequestQuestion,
  AgentRequestResponse,
  SubagentSummary
} from '@shared/types'

/** Tope de un texto para Claude (mensaje al rechazar, cambios del plan, otra respuesta); el mismo que valida main. */
export const REQUEST_TEXT_MAX = 10_000

/** Cuando `respondRequest` devuelve false: ya no se puede desde la app. */
export const REQUEST_STALE_TEXT = 'Ya se respondió en la terminal o venció el plazo'

/** Petición vencida: el diálogo sigue en la terminal de Claude Code. */
export const REQUEST_EXPIRED_TEXT = 'Ya no se puede responder desde aquí: responde en la terminal'

// ── Preguntas ─────────────────────────────────────────────────────────────────────────────────────

/** Lo elegido en una pregunta: opciones marcadas (índices) y la «Otra respuesta» (marcada y su texto). */
export interface QuestionDraft {
  picked: number[]
  other: boolean
  text: string
}

const EMPTY_DRAFT: QuestionDraft = { picked: [], other: false, text: '' }

export function emptyDrafts(questions: readonly AgentRequestQuestion[]): QuestionDraft[] {
  return questions.map(() => EMPTY_DRAFT)
}

/** Marca una opción: en una de elección única sustituye a lo que hubiera; en una múltiple, alterna. */
export function pickOption(question: AgentRequestQuestion, draft: QuestionDraft, index: number): QuestionDraft {
  if (!question.multiSelect) return { ...draft, picked: [index], other: false }
  const picked = draft.picked.includes(index)
    ? draft.picked.filter((i) => i !== index)
    : [...draft.picked, index].sort((a, b) => a - b)
  return { ...draft, picked }
}

/** Marca «Otra respuesta»: en una de elección única quita la opción elegida; en una múltiple, alterna. */
export function pickOther(question: AgentRequestQuestion, draft: QuestionDraft): QuestionDraft {
  if (!question.multiSelect) return { ...draft, picked: [], other: true }
  return { ...draft, other: !draft.other }
}

/**
 * Escribir en «Otra respuesta» la marca (en una de elección única, en lugar de la opción elegida). Si se
 * vacía, en una múltiple se desmarca; en una única sigue elegida (y la pregunta queda sin responder).
 */
export function setOtherText(question: AgentRequestQuestion, draft: QuestionDraft, text: string): QuestionDraft {
  const filled = text.trim() !== ''
  if (!question.multiSelect) return filled ? { picked: [], other: true, text } : { ...draft, text }
  return { ...draft, other: filled, text }
}

/** Respuesta de una pregunta: etiquetas elegidas (en el orden de las opciones) y el texto libre. Vacía si nada. */
export function questionAnswer(question: AgentRequestQuestion, draft: QuestionDraft): string[] {
  const indexes = question.multiSelect ? draft.picked : draft.picked.slice(0, 1)
  const labels = indexes
    .filter((i) => i >= 0 && i < question.options.length)
    .sort((a, b) => a - b)
    .map((i) => question.options[i].label.trim())
    .filter((label) => label !== '')
  const text = draft.other ? draft.text.trim().slice(0, REQUEST_TEXT_MAX) : ''
  return text === '' ? labels : [...labels, text]
}

/** Cuántas preguntas faltan por responder. */
export function unansweredCount(questions: readonly AgentRequestQuestion[], drafts: readonly QuestionDraft[]): number {
  return questions.filter((q, i) => questionAnswer(q, drafts[i] ?? EMPTY_DRAFT).length === 0).length
}

/** La respuesta a mandar; null si falta alguna pregunta por responder (o no hay preguntas). */
export function answersResponse(
  questions: readonly AgentRequestQuestion[],
  drafts: readonly QuestionDraft[]
): AgentRequestResponse | null {
  if (questions.length === 0) return null
  const answers = questions.map((q, i) => questionAnswer(q, drafts[i] ?? EMPTY_DRAFT))
  return answers.every((a) => a.length > 0) ? { decision: 'answer', answers } : null
}

// ── Rechazar y pedir cambios ──────────────────────────────────────────────────────────────────────

/** Texto para Claude, recortado; null si queda vacío. */
export function requestMessage(text: string): string | null {
  const clean = text.trim().slice(0, REQUEST_TEXT_MAX)
  return clean === '' ? null : clean
}

/** Rechazar un permiso, con un mensaje para Claude si lo hay. */
export function denyResponse(text: string | null): AgentRequestResponse {
  return { decision: 'deny', message: text === null ? null : requestMessage(text) }
}

/** Pedir cambios en un plan: el mensaje es obligatorio; null si está vacío. */
export function planChangesResponse(text: string): AgentRequestResponse | null {
  const message = requestMessage(text)
  return message === null ? null : { decision: 'deny', message }
}

// ── Textos ────────────────────────────────────────────────────────────────────────────────────────

const KIND_SHORT: Record<AgentRequestKind, string> = {
  permission: 'Permiso',
  question: 'Pregunta',
  plan: 'Plan',
  spawn: 'Crear agente'
}

/** «Ejecutar: npm test» → «Ejecutar npm test» (en la tarjeta, tras otros dos puntos). */
function compactTitle(title: string): string {
  return title.trim().replace(/^([^\s:]+):\s+/, '$1 ')
}

/** Línea de estado de la tarjeta: qué pide (`label`, en el color del estado) y un detalle breve (atenuado). */
export interface RequestTileStatus {
  label: string
  detail: string | null
}

/**
 * Qué pide, para la línea de estado de la tarjeta: «Permiso · Ejecutar npm test», «Pregunta · Base de datos»,
 * «Plan para revisar», «Permiso · en la terminal» (vencida). La tarjeta lo recorta; el texto entero va en su `title`.
 */
export function requestTileStatus(request: AgentRequest): RequestTileStatus {
  if (request.state === 'expired') return { label: KIND_SHORT[request.kind], detail: 'en la terminal' }
  switch (request.kind) {
    case 'permission':
      return { label: 'Permiso', detail: compactTitle(request.title) || null }
    case 'question': {
      const count = request.questions.length
      const headers = request.questions.flatMap((q) => (q.header?.trim() ? [q.header.trim()] : []))
      const detail = headers.length > 0 ? headers.join(', ') : count === 1 ? request.questions[0].question.trim() : ''
      return { label: count > 1 ? `${count} preguntas` : 'Pregunta', detail: detail || null }
    }
    case 'plan':
      return { label: 'Plan para revisar', detail: null }
    case 'spawn':
      return { label: 'Crear agente', detail: request.spawn?.name ?? (compactTitle(request.title) || null) }
  }
}

/** Texto completo para el `title` de la tarjeta. */
export function requestTileTitle(request: AgentRequest): string {
  const what =
    request.kind === 'permission'
      ? `Pide permiso: ${request.title}`
      : request.kind === 'question'
        ? `Te pregunta: ${request.questions.map((q) => q.question).join(' · ') || request.title}`
        : request.kind === 'spawn'
          ? `Quiere crear un agente: ${request.spawn?.task ?? request.title}`
          : 'Tiene un plan para que lo revises'
  return request.state === 'expired' ? `${what}\n${REQUEST_EXPIRED_TEXT}` : what
}

/** Encabezado de la sección del minimodal: «Pide permiso · Bash», «Te pregunta», «Plan para revisar». */
export function requestHeading(request: AgentRequest): string {
  switch (request.kind) {
    case 'permission':
      return request.toolName ? `Pide permiso · ${toolLabel(request.toolName)}` : 'Pide permiso'
    case 'question':
      return request.questions.length > 1 ? `Te hace ${request.questions.length} preguntas` : 'Te pregunta'
    case 'plan':
      return 'Plan para revisar'
    case 'spawn':
      return 'Quiere crear un agente'
  }
}

/** `mcp__servidor__herramienta` → «servidor · herramienta»; el resto, tal cual. */
export function toolLabel(toolName: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName)
  return mcp ? `${mcp[1]} · ${mcp[2]}` : toolName
}

/** «Lo pide un subagente (Explore)»; null si lo pide el agente principal. */
export function subagentNote(subagentId: string | null, subagents: readonly SubagentSummary[]): string | null {
  if (subagentId === null) return null
  const sub = subagents.find((s) => s.id === subagentId)
  return sub?.type ? `Lo pide un subagente (${sub.type})` : 'Lo pide un subagente'
}
