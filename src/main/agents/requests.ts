// Peticiones de un agente que se responden desde la app: permisos, preguntas (`AskUserQuestion`) y planes
// (`ExitPlanMode`). Llegan por el hook `PermissionRequest`, que el servidor de hooks deja abierto hasta que el
// usuario responde aquí o en la terminal (el diálogo de Claude Code sigue activo en paralelo y gana quien contesta
// primero). La app nunca decide por su cuenta: solo traduce la respuesta del usuario a la salida del hook.
// Formato: https://code.claude.com/docs/en/hooks (PermissionRequest decision control) y las pruebas empíricas
// con claude 2.1.337: `allow` + `updatedInput` es obligatorio en AskUserQuestion y ExitPlanMode.

import { createHash } from 'node:crypto'
import type {
  AgentRequest,
  AgentRequestKind,
  AgentRequestOption,
  AgentRequestQuestion,
  AgentRequestResponse
} from '@shared/types'
import { truncate } from '../hooks/payload'

/**
 * La app suelta la petición (204 vacío) un poco antes del `timeout` del hook (`PERMISSION_HOOK_TIMEOUT_S`, 600 s):
 * así sabe que venció y no lo confunde con un rechazo en la terminal (que también cierra la conexión).
 */
export const REQUEST_EXPIRE_MS = 590_000

export const MAX_REQUEST_TITLE = 200
export const MAX_REQUEST_DETAIL = 8000
export const MAX_REQUEST_PLAN = 20_000
export const MAX_QUESTION_TEXT = 2000
export const MAX_QUESTIONS = 20
export const MAX_QUESTION_OPTIONS = 20
const MAX_HEADER = 100
const MAX_OPTION_LABEL = 200
const MAX_OPTION_DESCRIPTION = 1000

/**
 * Mensaje para Claude al rechazar un permiso sin escribir nada: dice que fue el usuario (no una regla) y que
 * espere, como hace el «No» del diálogo de Claude Code.
 */
export const USER_DENIED_MESSAGE =
  "The user rejected this tool use from the Orquesta app. Don't retry it: stop and wait for the user to tell you how to proceed."

/** Origen de una petición del agente principal (como `MAIN_ORIGIN` de `activity.ts`). */
const MAIN = 'main'

/** Lo que llega en el `PermissionRequest` (ver `hooks/payload.ts`). */
export interface RequestInput {
  toolName: string
  /** `tool_input` tal cual; null si no era un objeto. */
  toolInput: Record<string, unknown> | null
  /** `agent_id`: el subagente que lo pide; null = el principal. */
  agentId: string | null
  /** `permission_suggestions` sin interpretar (no se usan: «permitir siempre» no está probado). */
  permissionSuggestions: unknown[] | null
  /** `cwd` del payload: las rutas dentro de él se enseñan relativas. */
  cwd: string | null
}

export type PermissionDecision =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
  | { behavior: 'deny'; message?: string }

/** Salida JSON del hook `PermissionRequest`. */
export interface PermissionHookOutput {
  hookSpecificOutput: { hookEventName: 'PermissionRequest'; decision: PermissionDecision }
}

/** Texto original de una pregunta (clave de `answers`) y las etiquetas originales de sus opciones. */
interface QuestionKey {
  question: string
  labels: string[]
}

/** Petición ya construida: lo que ve la UI y lo que hace falta para responder. */
export interface BuiltRequest {
  request: AgentRequest
  questionKeys: QuestionKey[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** Cadena recortada; vacía → null. */
function clipped(value: unknown, max: number): string | null {
  const t = text(value)?.trim()
  return t ? truncate(t, max) : null
}

function firstLine(value: unknown, max: number): string | null {
  const line = text(value)
    ?.split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '')
  return line ? truncate(line, max) : null
}

/** Ruta relativa al `cwd` si está dentro (con `/`); si no, tal cual. Sin distinguir mayúsculas en Windows. */
export function displayPath(path: unknown, cwd: string | null): string | null {
  const p = text(path)?.trim()
  if (!p) return null
  if (cwd) {
    const norm = (s: string): string => s.replace(/\\/g, '/').replace(/\/+$/, '')
    const base = norm(cwd.trim())
    const full = norm(p)
    const windows = /^[a-z]:\//i.test(base) || base.startsWith('//')
    const a = windows ? base.toLowerCase() : base
    const b = windows ? full.toLowerCase() : full
    if (base !== '' && b.startsWith(`${a}/`)) return full.slice(base.length + 1)
  }
  return p
}

/** `- antes` / `+ después`, línea a línea. */
function editDiff(oldText: unknown, newText: unknown): string | null {
  const minus = typeof oldText === 'string' ? oldText.split(/\r?\n/).map((l) => `- ${l}`) : []
  const plus = typeof newText === 'string' ? newText.split(/\r?\n/).map((l) => `+ ${l}`) : []
  const lines = [...minus, ...plus]
  return lines.length > 0 ? lines.join('\n') : null
}

function prettyJson(value: Record<string, unknown>): string | null {
  if (Object.keys(value).length === 0) return null
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return null
  }
}

/** Detalle sin espacios al final, recortado; vacío → null. */
function withDetail(value: string | null): string | null {
  const v = value?.trimEnd()
  return v && v.trim() !== '' ? truncate(v, MAX_REQUEST_DETAIL) : null
}

/** `mcp__servidor__herramienta` → [servidor, herramienta]. */
function mcpParts(toolName: string): [string, string] | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(toolName)
  return m ? [m[1] as string, m[2] as string] : null
}

/** Título legible (en español) y detalle recortado de un permiso. */
export function describePermission(
  toolName: string,
  input: Record<string, unknown> | null,
  cwd: string | null
): { title: string; detail: string | null } {
  const o = input ?? {}
  const line = (v: unknown): string | null => firstLine(v, MAX_REQUEST_TITLE)
  let title: string | null
  let detail: string | null = null
  switch (toolName) {
    case 'Write': {
      const path = displayPath(o['file_path'], cwd)
      title = path && `Crear ${path}`
      detail = text(o['content'])
      break
    }
    case 'Edit': {
      const path = displayPath(o['file_path'], cwd)
      title = path && `Editar ${path}`
      detail = editDiff(o['old_string'], o['new_string'])
      break
    }
    case 'MultiEdit': {
      const path = displayPath(o['file_path'], cwd)
      title = path && `Editar ${path}`
      const edits = Array.isArray(o['edits']) ? o['edits'].filter(isRecord) : []
      detail = edits.map((e) => editDiff(e['old_string'], e['new_string'])).filter((d) => d !== null).join('\n\n')
      break
    }
    case 'NotebookEdit': {
      const path = displayPath(o['notebook_path'] ?? o['file_path'], cwd)
      title = path && `Editar ${path}`
      detail = text(o['new_source'])
      break
    }
    case 'Read': {
      const path = displayPath(o['file_path'], cwd)
      title = path && `Leer ${path}`
      break
    }
    case 'Bash': {
      const command = line(o['command'])
      title = command && `Ejecutar: ${command}`
      detail = text(o['command'])
      break
    }
    case 'PowerShell': {
      const command = line(o['command'])
      title = command && `Ejecutar en PowerShell: ${command}`
      detail = text(o['command'])
      break
    }
    case 'Glob': {
      const pattern = line(o['pattern'])
      title = pattern && `Buscar archivos: ${pattern}`
      break
    }
    case 'Grep': {
      const pattern = line(o['pattern'])
      title = pattern && `Buscar: ${pattern}`
      break
    }
    case 'WebFetch': {
      const url = line(o['url'])
      title = url && `Abrir ${url}`
      detail = [text(o['url']), text(o['prompt'])].filter((v) => v !== null).join('\n\n')
      break
    }
    case 'WebSearch': {
      const query = line(o['query'])
      title = query && `Buscar en la web: ${query}`
      break
    }
    case 'Agent':
    case 'Task': {
      const description = line(o['description'])
      title = description && `Lanzar subagente: ${description}`
      detail = text(o['prompt'])
      break
    }
    case 'Skill': {
      const skill = line(o['skill'] ?? o['command'])
      title = skill && `Usar la skill ${skill}`
      break
    }
    default: {
      const mcp = mcpParts(toolName)
      title = mcp ? `Usar ${mcp[1]} (MCP ${mcp[0]})` : null
      detail = prettyJson(o)
      break
    }
  }
  return { title: truncate(title ?? `Usar ${toolName}`, MAX_REQUEST_TITLE), detail: withDetail(detail) }
}

/** Preguntas de `AskUserQuestion`. null si alguna no se entiende: entonces no se retiene (decide la terminal). */
function parseQuestions(
  input: Record<string, unknown> | null
): { questions: AgentRequestQuestion[]; keys: QuestionKey[] } | null {
  const raw = input?.['questions']
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_QUESTIONS) return null
  const questions: AgentRequestQuestion[] = []
  const keys: QuestionKey[] = []
  for (const q of raw) {
    if (!isRecord(q)) return null
    const question = text(q['question'])
    if (!question) return null
    const options: AgentRequestOption[] = []
    const labels: string[] = []
    for (const o of Array.isArray(q['options']) ? q['options'] : []) {
      if (options.length >= MAX_QUESTION_OPTIONS) break
      const label = isRecord(o) ? text(o['label']) : null
      if (!label || !isRecord(o)) continue
      labels.push(label)
      options.push({
        label: truncate(label.trim(), MAX_OPTION_LABEL),
        description: clipped(o['description'], MAX_OPTION_DESCRIPTION)
      })
    }
    questions.push({
      question: truncate(question.trim(), MAX_QUESTION_TEXT),
      header: clipped(q['header'], MAX_HEADER),
      options,
      multiSelect: q['multiSelect'] === true
    })
    keys.push({ question, labels })
  }
  return { questions, keys }
}

/** Título del plan: su primera línea sin `#` (con «Plan: » delante si no lo lleva). */
function planTitle(plan: string | null): string {
  const first = firstLine(plan?.replace(/^\s*#+\s*/, ''), MAX_REQUEST_TITLE - 6)
  if (!first) return 'Revisar el plan'
  return /^plan\b/i.test(first) ? first : `Plan: ${first}`
}

export function requestKind(toolName: string): AgentRequestKind {
  if (toolName === 'AskUserQuestion') return 'question'
  if (toolName === 'ExitPlanMode') return 'plan'
  return 'permission'
}

/**
 * La petición que ve la UI. null si no se puede responder bien desde la app (pregunta que no se entiende, o
 * pregunta o plan sin `tool_input`): entonces no se retiene y decide la terminal.
 */
export function buildRequest(id: string, input: RequestInput, nowIso: string): BuiltRequest | null {
  const kind = requestKind(input.toolName)
  const base = {
    id,
    kind,
    toolName: input.toolName,
    subagentId: input.agentId,
    createdAt: nowIso,
    state: 'pending' as const
  }
  switch (kind) {
    case 'question': {
      const parsed = parseQuestions(input.toolInput)
      if (!parsed) return null
      const first = parsed.questions[0] as AgentRequestQuestion
      const count = parsed.questions.length
      const title = firstLine(count === 1 ? first.question : `${count} preguntas: ${first.question}`, MAX_REQUEST_TITLE)
      return {
        request: { ...base, title: title ?? 'Pregunta', detail: null, questions: parsed.questions, plan: null },
        questionKeys: parsed.keys
      }
    }
    case 'plan': {
      if (!input.toolInput) return null
      const plan = clipped(input.toolInput['plan'], MAX_REQUEST_PLAN)
      return { request: { ...base, title: planTitle(plan), detail: null, questions: [], plan }, questionKeys: [] }
    }
    default: {
      const { title, detail } = describePermission(input.toolName, input.toolInput, input.cwd)
      return { request: { ...base, title, detail, questions: [], plan: null }, questionKeys: [] }
    }
  }
}

const output = (decision: PermissionDecision): PermissionHookOutput => ({
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision }
})

/** Valor de `answers` para una pregunta: etiquetas originales (si coinciden con una opción) unidas por ", ". */
function answerValue(key: QuestionKey, question: AgentRequestQuestion, entries: string[]): string {
  return entries
    .map((entry) => {
      const i = question.options.findIndex((o) => o.label === entry)
      return i === -1 ? entry : (key.labels[i] ?? entry)
    })
    .join(', ')
}

/**
 * Traduce la respuesta del usuario a la salida del hook. Lanza (mensaje en español) si no encaja con lo que se
 * pidió. Sin `updatedPermissions` («permitir siempre» y «aprobar y aceptar ediciones» no están probados).
 */
export function decide(
  built: BuiltRequest,
  toolInput: Record<string, unknown> | null,
  response: AgentRequestResponse
): PermissionHookOutput {
  const { request } = built
  const message = response.decision === 'deny' ? (response.message?.trim() ?? '') : ''
  switch (request.kind) {
    case 'permission':
      if (response.decision === 'allow') return output({ behavior: 'allow' })
      // Sin mensaje, el de un «No» en la terminal: sin texto, Claude lo toma por un bloqueo del entorno y lo recuerda.
      if (response.decision === 'deny') return output({ behavior: 'deny', message: message || USER_DENIED_MESSAGE })
      throw new Error('Esto es un permiso: se permite o se rechaza.')
    case 'plan':
      // `allow` sin `updatedInput` se ignora: hay que devolver el mismo `tool_input`.
      if (response.decision === 'allow') return output({ behavior: 'allow', updatedInput: toolInput ?? {} })
      if (response.decision === 'deny') {
        if (!message) throw new Error('Escribe qué quieres cambiar del plan.')
        return output({ behavior: 'deny', message })
      }
      throw new Error('Un plan se aprueba o se piden cambios.')
    case 'question': {
      if (response.decision !== 'answer') throw new Error('Esta pregunta se responde con una opción o con tu propio texto.')
      const { questions } = request
      if (response.answers.length !== questions.length) {
        throw new Error(questions.length === 1 ? 'Responde a la pregunta.' : `Responde a las ${questions.length} preguntas.`)
      }
      const answers: Record<string, string> = {}
      questions.forEach((question, i) => {
        const entries = (response.answers[i] ?? []).map((a) => a.trim()).filter((a) => a !== '')
        if (entries.length === 0) throw new Error(`Falta la respuesta a «${truncate(question.question, 80)}».`)
        if (!question.multiSelect && entries.length > 1) {
          throw new Error(`«${truncate(question.question, 80)}» admite una sola respuesta.`)
        }
        const key = built.questionKeys[i] as QuestionKey
        answers[key.question] = answerValue(key, question, entries)
      })
      return output({ behavior: 'allow', updatedInput: { ...(toolInput ?? {}), answers } })
    }
    case 'spawn':
      // Las de crear agentes no vienen de un hook: las responde `AgentManager.respondRequest` aparte.
      throw new Error('Esta petición no es de un hook.')
  }
}

/** JSON con las claves ordenadas (para comparar `tool_input`). */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v
  ) ?? ''
}

/**
 * Clave para casar un `PostToolUse` con su `PermissionRequest` (que no trae `tool_use_id`): origen, herramienta
 * y `tool_input`. En `AskUserQuestion` sin `answers`, que la respuesta añade.
 */
export function requestMatchKey(
  toolName: string,
  toolInput: Record<string, unknown> | null,
  agentId: string | null
): string {
  let input: Record<string, unknown> | null = toolInput
  if (toolName === 'AskUserQuestion' && input && 'answers' in input) {
    const rest = { ...input }
    delete rest['answers']
    input = rest
  }
  return createHash('sha256')
    .update(`${agentId ?? ''}\u0000${toolName}\u0000${stableJson(input)}`)
    .digest('hex')
}

interface QueueItem {
  built: BuiltRequest
  toolInput: Record<string, unknown> | null
  origin: string
  key: string
  settle(result: PermissionHookOutput | null): void
  timer: ReturnType<typeof setTimeout> | null
  detach(): void
}

export interface RequestQueueOptions {
  /** Cuándo se suelta una petición sin respuesta (ver `REQUEST_EXPIRE_MS`). */
  expireMs: number
  newId(): string
  now(): Date
  /** Venció una petición (ya se respondió 204): pasa a «responde en la terminal». */
  onExpired(): void
  /** Claude cerró la conexión de una petición pendiente: se rechazó (o se interrumpió) en la terminal. */
  onClosed(): void
}

/**
 * Peticiones abiertas de un agente, en orden de llegada (puede haber varias: herramientas en paralelo o
 * subagentes). La UI ve la más antigua pendiente (o, si no hay, la más antigua vencida).
 */
export class RequestQueue {
  private items: QueueItem[] = []

  constructor(private readonly opts: RequestQueueOptions) {}

  get size(): number {
    return this.items.length
  }

  /** ¿Queda alguna que se pueda responder desde la app? */
  hasPending(): boolean {
    return this.items.some((i) => i.built.request.state === 'pending')
  }

  /** La que se enseña (copia). */
  current(): AgentRequest | null {
    const item = this.items.find((i) => i.built.request.state === 'pending') ?? this.items[0]
    return item ? structuredClone(item.built.request) : null
  }

  /**
   * Retiene un `PermissionRequest`. Devuelve la respuesta del hook cuando la haya (null = 204 vacío), o null
   * ya si no se puede responder bien desde la app. Si `signal` se aborta (Claude cerró la conexión) antes de
   * responder, la petición se quita y se avisa con `onClosed`.
   */
  open(input: RequestInput, signal: AbortSignal): Promise<PermissionHookOutput | null> | null {
    if (signal.aborted) return null
    const built = buildRequest(this.opts.newId(), input, this.opts.now().toISOString())
    if (!built) return null
    return new Promise((resolve) => {
      let settled = false
      const onAbort = (): void => this.close(item)
      const item: QueueItem = {
        built,
        toolInput: input.toolInput,
        origin: input.agentId ?? MAIN,
        key: requestMatchKey(input.toolName, input.toolInput, input.agentId),
        settle: (result) => {
          if (settled) return
          settled = true
          resolve(result)
        },
        timer: null,
        detach: () => signal.removeEventListener('abort', onAbort)
      }
      item.timer = setTimeout(() => this.expire(item), this.opts.expireMs)
      signal.addEventListener('abort', onAbort, { once: true })
      this.items.push(item)
    })
  }

  /**
   * Respuesta del usuario desde la app. false si ya no se puede (no está o venció). Lanza si la respuesta no
   * encaja con lo pedido (la petición sigue abierta).
   */
  respond(requestId: string, response: AgentRequestResponse): boolean {
    const item = this.items.find((i) => i.built.request.id === requestId)
    if (!item || item.built.request.state !== 'pending') return false
    const result = decide(item.built, item.toolInput, response)
    this.remove(item, result)
    return true
  }

  /**
   * `PostToolUse`: si casa con una petición, se aprobó en la terminal → 204 a la conexión retenida y se quita.
   * Preguntas y planes casan también solo por herramienta y origen (su `tool_input` puede cambiar al responder).
   */
  approvedInTerminal(toolName: string | null, toolInput: Record<string, unknown> | null, agentId: string | null): boolean {
    if (!toolName || this.items.length === 0) return false
    const key = requestMatchKey(toolName, toolInput, agentId)
    const origin = agentId ?? MAIN
    const item =
      this.items.find((i) => i.key === key) ??
      this.items.find(
        (i) => i.built.request.kind !== 'permission' && i.built.request.toolName === toolName && i.origin === origin
      )
    if (!item) return false
    this.remove(item, null)
    return true
  }

  /** Quita las vencidas de un origen (llegó trabajo suyo: la terminal ya respondió). */
  dropExpired(origin: string): boolean {
    return this.releaseWhere((i) => i.built.request.state === 'expired' && i.origin === origin)
  }

  /** 204 a todo lo de un origen (p. ej. el subagente terminó). */
  releaseOrigin(origin: string): boolean {
    return this.releaseWhere((i) => i.origin === origin)
  }

  /** 204 a todo y vacía (prompt nuevo, `Stop`, fin de sesión o cierre del agente). */
  releaseAll(): boolean {
    return this.releaseWhere(() => true)
  }

  private releaseWhere(pred: (item: QueueItem) => boolean): boolean {
    const gone = this.items.filter(pred)
    for (const item of gone) this.remove(item, null)
    return gone.length > 0
  }

  private remove(item: QueueItem, result: PermissionHookOutput | null): void {
    const i = this.items.indexOf(item)
    if (i !== -1) this.items.splice(i, 1)
    if (item.timer) clearTimeout(item.timer)
    item.timer = null
    item.detach()
    item.settle(result)
  }

  private expire(item: QueueItem): void {
    item.timer = null
    if (!this.items.includes(item)) return
    item.detach()
    item.settle(null)
    item.built.request.state = 'expired'
    this.opts.onExpired()
  }

  private close(item: QueueItem): void {
    if (!this.items.includes(item) || item.built.request.state !== 'pending') return
    this.remove(item, null)
    this.opts.onClosed()
  }
}
