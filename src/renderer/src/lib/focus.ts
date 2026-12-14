// Vista Foco: lo que te necesita, de uno en uno, con todo su contexto. Lógica pura: forma y palabra de cada estado,
// la cola con «Más tarde», qué pide el agente de la ficha, los textos de la caja y los comandos con «/».
import type { AgentRecord, AgentRequest, AgentRuntimeState } from '@shared/types'
import { seenState, type VisibleState } from './agentState'
import { requestTileStatus } from './agentRequest'
import { stripMarkdown, truncateText } from './summary'

// ── Estados ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Los seis estados de Foco (`01-principios` §6.5): solo Te necesita, Error y Listo llevan color. Esperando cuenta como
 * trabajando, En espera como visto y Cerrando, Cerrado y los de la lista de dormidos como dormidos.
 */
export type FocusShape = 'needs' | 'error' | 'done' | 'working' | 'seen' | 'asleep'

export const SHAPE_WORD: Record<FocusShape, string> = {
  needs: 'Te necesita',
  error: 'Error',
  done: 'Listo',
  working: 'Trabajando',
  seen: 'Visto',
  asleep: 'Dormido'
}

const SHAPE_OF: Record<VisibleState, FocusShape> = {
  'needs-input': 'needs',
  failed: 'error',
  done: 'done',
  working: 'working',
  waiting: 'working',
  seen: 'seen',
  idle: 'seen',
  closing: 'asleep',
  closed: 'asleep'
}

export function focusShape(state: VisibleState): FocusShape {
  return SHAPE_OF[state]
}

/** Color de un estado en cápsulas y tarjetas: solo Te necesita, Error y Listo lo llevan; los demás, null (neutros). */
export function stateTone(shape: FocusShape): 'needs' | 'error' | 'done' | null {
  return shape === 'needs' || shape === 'error' || shape === 'done' ? shape : null
}

/** Orden de los estados en el selector «Para»: lo urgente arriba. */
export const SHAPE_ORDER: Record<FocusShape, number> = { needs: 0, error: 1, done: 2, working: 3, seen: 4, asleep: 5 }

/**
 * Un agente que puede ir en la ficha: uno de la sesión (con `runtime`) o uno de la lista de dormidos (`runtime`
 * null, solo su registro).
 */
export interface FocusSubject {
  key: string
  machineId: string
  record: AgentRecord
  runtime: AgentRuntimeState | null
}

/** Estado visible de un agente de Foco; null si está dormido (en la lista de dormidos). */
export function subjectState(subject: Pick<FocusSubject, 'runtime'>, seenSince: string | undefined): VisibleState | null {
  return subject.runtime ? seenState(subject.runtime, seenSince) : null
}

export function subjectShape(subject: Pick<FocusSubject, 'runtime'>, seenSince: string | undefined): FocusShape {
  const state = subjectState(subject, seenSince)
  return state ? focusShape(state) : 'asleep'
}

// ── Cola ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * La cola de Foco: los pendientes en su orden (`pendingQueue`: te necesita, error y listo sin ver, el que más espera
 * primero), con los que pasaste a «Más tarde» al final, en el orden en que los pasaste.
 */
export function focusQueue(pending: readonly string[], later: readonly string[]): string[] {
  const deferred = later.filter((key) => pending.includes(key))
  return [...pending.filter((key) => !deferred.includes(key)), ...deferred]
}

/** «Más tarde»: el agente pasa al final de la cola (si ya estaba en `later`, al final otra vez). */
export function deferKey(later: readonly string[], key: string): string[] {
  return [...later.filter((k) => k !== key), key]
}

/** Solo los que siguen pendientes: un agente atendido deja de estar «para más tarde». */
export function pruneLater(later: readonly string[], pending: readonly string[]): string[] {
  const next = later.filter((key) => pending.includes(key))
  return next.length === later.length ? (later as string[]) : next
}

/** El siguiente de la cola sin `key` (el que entra cuando resuelves o saltas el actual); null si no queda ninguno. */
export function nextInQueue(queue: readonly string[], key: string | null): string | null {
  return queue.find((k) => k !== key) ?? null
}

// ── Qué pide ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Lo que enseña el bloque de abajo de la ficha:
 * - `permission`, `question`, `plan`: una petición que se responde aquí;
 * - `expired`: la petición venció (o ya se respondió en la terminal): solo queda la terminal;
 * - `terminal`: te necesita sin petición que responder aquí (Grok, o un diálogo que la app no retiene);
 * - `error`, `done`, `working`, `seen`: lo que pasó o lo que hace;
 * - `closed`: cerrado en esta sesión; `asleep`: en la lista de dormidos. Los dos se reanudan.
 */
export type AskKind =
  | 'permission'
  | 'question'
  | 'plan'
  | 'spawn'
  | 'expired'
  | 'terminal'
  | 'error'
  | 'done'
  | 'working'
  | 'seen'
  | 'closed'
  | 'asleep'

export function askKind(subject: Pick<FocusSubject, 'runtime'>, seenSince: string | undefined): AskKind {
  const runtime = subject.runtime
  if (!runtime) return 'asleep'
  if (runtime.status !== 'running') return 'closed'
  const request = runtime.request
  if (request) return request.state === 'expired' ? 'expired' : request.kind
  switch (seenState(runtime, seenSince)) {
    case 'needs-input':
      return 'terminal'
    case 'failed':
      return 'error'
    case 'done':
      return 'done'
    case 'working':
    case 'waiting':
      return 'working'
    default:
      return 'seen'
  }
}

/** Etiqueta de la sección de abajo de la ficha. */
export function askLabel(kind: AskKind): string {
  if (kind === 'error') return 'Falló'
  if (isAsk(kind) || kind === 'expired' || kind === 'terminal') {
    return 'Pregunta'
  }
  return 'Ahora'
}

/** El agente espera una decisión tuya (para el texto de la caja y la línea «Ya no te necesita»). */
export function isAsk(kind: AskKind): boolean {
  return kind === 'permission' || kind === 'question' || kind === 'plan' || kind === 'spawn'
}

/** Qué pide, en una línea (filas de «Después» y del selector «Para»). */
export function shortWhat(kind: AskKind, request: AgentRequest | null, summary: string | null): string {
  if (request && (isAsk(kind) || kind === 'expired')) {
    const status = requestTileStatus(request)
    return status.detail ? `${status.label}: ${status.detail}` : status.label
  }
  switch (kind) {
    case 'terminal':
      return 'Te necesita en su terminal'
    case 'error':
      return 'Falló su último paso'
    case 'done':
      return summary ? oneLine(summary, 90) : 'Terminó'
    default:
      return summary ? oneLine(summary, 90) : ''
  }
}

/**
 * Lo último que dijo un agente, para su fila de «Después»: el resumen del turno, si no su último mensaje y, sin
 * ninguno, lo que pide (pregunta, permiso…). En una línea y sin Markdown; la fila lo recorta a dos líneas.
 */
export function rowSummary(
  kind: AskKind,
  runtime: Pick<AgentRuntimeState, 'summary' | 'lastMessage' | 'request'> | null
): string {
  const said = runtime?.summary?.trim() || runtime?.lastMessage?.trim()
  return said ? oneLine(said, 280) : shortWhat(kind, runtime?.request ?? null, null)
}

/** Texto en una línea, sin Markdown, recortado. */
export function oneLine(text: string, max: number): string {
  return truncateText(stripMarkdown(text).replace(/\s+/g, ' ').trim(), max)
}

// ── La caja ───────────────────────────────────────────────────────────────────────────────────────

/** A quién va lo que escribes: el agente de la ficha, un agente nuevo en un repo o Assist (`ready`: activado). */
export type ComposerTarget =
  | { kind: 'agent'; name: string; ask: AskKind; inQueue: boolean; questions: number }
  | { kind: 'new'; repo: string }
  | { kind: 'assist'; ready?: boolean }
  | { kind: 'none' }

/** Un borrador bloquea el cambio de destinatario (un comando con «/» no cuenta). */
export function draftBlocks(draft: string): boolean {
  const text = draft.trim()
  return text !== '' && !text.startsWith('/')
}

/** Lo que dice el botón de enviar: siempre nombra a quién va. */
export function sendLabel(target: ComposerTarget): string {
  switch (target.kind) {
    case 'new':
      return `Lanzar en ${target.repo}`
    case 'assist':
      return 'Enviar a Assist'
    case 'none':
      return 'Lanzar agente'
    case 'agent':
      break
  }
  const { name, ask } = target
  if (ask === 'asleep' || ask === 'closed') return `Reanudar y enviar a ${name}`
  if (!target.inQueue) return `Enviar a ${name}`
  switch (ask) {
    case 'permission':
    case 'spawn':
      return `Rechazar y enviar a ${name}`
    case 'plan':
      return `Pedir cambios a ${name}`
    case 'question':
      return `Responder a ${name}`
    case 'terminal':
    case 'expired':
      return 'Responder en su terminal'
    case 'done':
      return `Nuevo encargo a ${name}`
    default:
      return `Enviar a ${name}`
  }
}

/** Texto de ayuda de la caja. */
export function composerPlaceholder(target: ComposerTarget): string {
  switch (target.kind) {
    case 'new':
      return 'Describe la tarea. Será su primer mensaje…'
    case 'assist':
      return target.ready ? 'Pídeselo a Assist en tus palabras…' : 'Activa Assist arriba para escribirle…'
    case 'none':
      return 'Describe un encargo nuevo, o escribe / para ver los comandos…'
    case 'agent':
      break
  }
  const { name, ask } = target
  if (ask === 'terminal' || ask === 'expired') return `${name} solo acepta la respuesta en su terminal`
  if (ask === 'asleep' || ask === 'closed') return `Escribe a ${name}: se reanuda con su conversación…`
  if (!target.inQueue) return `Escribe a ${name}…`
  switch (ask) {
    case 'permission':
      return `Escribe por qué no, y ${name} seguirá con esa indicación…`
    case 'spawn':
      return `Por qué no crearlo, y ${name} seguirá con esa indicación…`
    case 'plan':
      return `Qué cambiarías del plan de ${name}…`
    case 'question':
      return target.questions > 1 ? 'Responde arriba a cada pregunta…' : `Otra respuesta para ${name}…`
    case 'done':
      return `Siguiente encargo para ${name}…`
    case 'error':
      return `Indicación para ${name} antes de reintentar…`
    default:
      return `Escribe a ${name}…`
  }
}

/** Se puede enviar lo escrito a ese destinatario. */
export function canSend(target: ComposerTarget, draft: string): boolean {
  if (!draftBlocks(draft)) return false
  if (target.kind === 'assist') return target.ready === true
  if (target.kind !== 'agent') return true
  if (target.ask === 'terminal' || target.ask === 'expired') return false
  return !(target.ask === 'question' && target.inQueue && target.questions > 1)
}

// ── Comandos con «/» ──────────────────────────────────────────────────────────────────────────────

export type SlashId = 'new' | 'go' | 'settings' | 'sleep' | 'terminal'

export interface SlashItem {
  id: SlashId
  command: string
  description: string
  /** No se puede ahora (p. ej. sin agente en la ficha). */
  disabled: boolean
}

/** La lista de comandos se abre con «/» y lo que sigue sin espacios. */
export function slashQuery(draft: string): string | null {
  return /^\/\S*$/.test(draft) ? draft.toLowerCase() : null
}

/** Comandos que empiezan por lo escrito. `repo` y `agent`: los del contexto (null si no hay). */
export function slashItems(draft: string, ctx: { repo: string | null; agent: string | null }): SlashItem[] {
  const query = slashQuery(draft)
  if (query === null) return []
  const { repo, agent } = ctx
  const all: SlashItem[] = [
    {
      id: 'new',
      command: '/nuevo',
      description: repo ? `Nuevo agente en ${repo}` : 'Nuevo agente (elige el repo)',
      disabled: false
    },
    { id: 'go', command: '/ir', description: 'Cambiar de agente, repo o máquina', disabled: false },
    {
      id: 'settings',
      command: '/ajustes',
      description: repo ? `Ajustes de ${repo}` : 'Ajustes del repo (elige uno antes)',
      disabled: !repo
    },
    {
      id: 'sleep',
      command: '/dormir',
      description: agent ? `Dormir a ${agent}` : 'Dormir al agente (elige uno antes)',
      disabled: !agent
    },
    {
      id: 'terminal',
      command: '/terminal',
      description: agent ? `Abrir la terminal de ${agent}` : 'Abrir su terminal (elige uno antes)',
      disabled: !agent
    }
  ]
  return all.filter((item) => item.command.startsWith(query))
}

// ── Textos ────────────────────────────────────────────────────────────────────────────────────────

/** «<1 min», «7 min», «1 h 05 min»; null si `since` no se puede leer. */
export function waitText(since: string, now: number): string | null {
  const start = Date.parse(since)
  if (Number.isNaN(start)) return null
  const minutes = Math.floor(Math.max(0, now - start) / 60_000)
  if (minutes < 1) return '<1 min'
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}

/**
 * El tiempo de un agente dicho según su estado, para que no se confunda con el que lleva trabajando: «espera 5 min»
 * (Te necesita), «falló hace 5 min» (Error), «terminó hace 5 min» (Listo); con menos de un minuto, «espera <1 min»,
 * «falló ahora», «terminó ahora». En los demás estados, solo el tiempo. Null si `since` no se puede leer.
 */
export function sinceText(shape: FocusShape, since: string, now: number): string | null {
  const time = waitText(since, now)
  if (time === null) return null
  const fresh = time === '<1 min'
  if (shape === 'needs') return `espera ${time}`
  if (shape === 'error') return fresh ? 'falló ahora' : `falló hace ${time}`
  if (shape === 'done') return fresh ? 'terminó ahora' : `terminó hace ${time}`
  return time
}

/** «14:05» en hora local. */
export function clockText(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** «Hoy · lunes 14 de diciembre». */
export function todayText(ms: number): string {
  const day = new Date(ms).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })
  return `Hoy · ${day}`
}

/** Mismo día local. */
export function sameDay(a: number, b: number): boolean {
  const x = new Date(a)
  const y = new Date(b)
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate()
}

/** «1 visto», «3 vistos». */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** Las partes de la dirección de un agente: `máquina › space › repo`. La máquina solo si hay más de una. */
export function addressText(parts: { machine: string | null; space: string | null; repo: string }): string {
  return [parts.machine, parts.space, parts.repo].filter((p): p is string => Boolean(p)).join(' › ')
}

/** Cita corta de lo enviado, para la línea «Enviado a…» y los resueltos: «Usa fetch nativo…». */
export function quoteOf(text: string, max = 60): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return `«${clean.length > max ? `${clean.slice(0, max).trimEnd()}…` : clean}»`
}

const STOP_WORDS = new Set([
  'para', 'como', 'esta', 'este', 'estos', 'estas', 'que', 'tras', 'cuando', 'desde', 'con', 'sin', 'los', 'las',
  'del', 'una', 'uno', 'unos', 'unas', 'por', 'pero', 'the', 'and', 'with'
])
const VERBS = new Set([
  'arregla', 'arreglar', 'crea', 'crear', 'haz', 'hacer', 'anade', 'anadir', 'revisa', 'revisar', 'escribe',
  'escribir', 'corrige', 'corregir', 'lanza', 'prueba', 'probar', 'mejora', 'mejorar', 'cambia', 'cambiar', 'quita',
  'quitar', 'pon', 'poner', 'rehaz', 'actualiza', 'mira', 'busca', 'fix', 'add', 'make'
])

/** Minúsculas y sin tildes, para comparar y buscar. */
export function normalizeText(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
}

/**
 * Nombre del agente nuevo a partir de la tarea: las dos primeras palabras con sentido, en minúsculas y con guiones
 * («Arregla el login con GitHub» → «login-github»); si ya hay uno con ese nombre, «-2», «-3»… Sin palabras útiles,
 * «agente».
 */
export function titleFromTask(task: string, taken: Iterable<string>): string {
  const words = normalizeText(task)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !VERBS.has(w) && !STOP_WORDS.has(w))
  const base = words.slice(0, 2).join('-') || 'agente'
  const used = new Set([...taken].map((t) => t.toLowerCase()))
  let name = base
  for (let i = 2; used.has(name); i++) name = `${base}-${i}`
  return name
}
