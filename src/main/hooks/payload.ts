// Lectura defensiva de lo que llega al servidor de hooks: solo los campos que usamos, con tipos y topes.

import { AGENT_EFFORT_LEVELS } from '@shared/providers'
import type { AgentEffort } from '@shared/providers'
import type { AgentBackgroundTask, RateLimitWindow, RateLimits } from '@shared/types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_STRING = 4096

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_STRING ? value : null
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Datos del `PreToolUse` de la herramienta `Agent` del principal (con qué se lanza un subagente). */
export interface AgentToolInput {
  description: string | null
  subagentType: string | null
  model: string | null
}

/** Campos comunes de un hook que nos interesan. */
export interface HookPayload {
  sessionId: string | null
  transcriptPath: string | null
  agentId: string | null
  notificationType: string | null
  toolName: string | null
  reason: string | null
  /** `agent_type` (subagentes y herramientas dentro de un subagente). */
  agentType: string | null
  /** `agent_transcript_path` de `SubagentStop`. */
  agentTranscriptPath: string | null
  /** `last_assistant_message` de `Stop` y `SubagentStop`, recortado a `MAX_LAST_MESSAGE`. */
  lastAssistantMessage: string | null
  toolUseId: string | null
  /** Resumen de una línea de la herramienta: "Read agentManager.ts", "Bash npm test"… */
  toolSummary: string | null
  /** Solo en la herramienta `Agent` con `tool_input`. */
  agentToolInput: AgentToolInput | null
  /** `tool_response.agentId` del `PostToolUse` de `Agent`. */
  agentToolResponseId: string | null
  /** `prompt` de `UserPromptSubmit`, recortado a `MAX_PROMPT` (solo para reconocer `/goal`). */
  prompt: string | null
  /** Tareas de `background_tasks` sin terminar (como mucho `MAX_BACKGROUND_TASKS`); null si el campo no vino. */
  backgroundTasks: AgentBackgroundTask[] | null
  /** Nº de entradas de `session_crons`; null si el campo no vino. */
  sessionCrons: number | null
  /**
   * `tool_input` tal cual (sin copiar) si es un objeto: peticiones de `PermissionRequest` (su respuesta lo
   * devuelve en `updatedInput`) y casar el `PostToolUse` de una petición aprobada en la terminal.
   */
  toolInput: Record<string, unknown> | null
  /** `permission_suggestions` de `PermissionRequest`, sin interpretar; null si no vino. */
  permissionSuggestions: unknown[] | null
  /** `cwd` de la sesión (rutas relativas en los títulos de las peticiones). */
  cwd: string | null
}

export const MAX_LAST_MESSAGE = 8000
/** Último mensaje de un subagente (en su tarjeta y en el vistazo). */
export const MAX_SUBAGENT_MESSAGE = 2000
/** Línea «Resumen: …» que se enseña en la tarjeta del agente. */
export const MAX_SUMMARY_LINE = 600
const MAX_SUMMARY = 120
const MAX_COMMAND_LINE = 80
const MAX_PROMPT = 200
export const MAX_BACKGROUND_TASKS = 10
export const MAX_TASK_DESCRIPTION = 80
const MAX_TASK_TYPE = 40

/**
 * `status` de `background_tasks` que ya no cuentan como pendientes. La doc no enumera los valores
 * («Current task status»); un valor desconocido cuenta como pendiente.
 */
const FINISHED_TASK_STATUSES = new Set([
  'completed',
  'complete',
  'done',
  'succeeded',
  'success',
  'finished',
  'failed',
  'error',
  'errored',
  'killed',
  'cancelled',
  'canceled',
  'stopped',
  'aborted'
])

/** Recorta a `max` caracteres con "…" al final. */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** Cadena recortada (no se descarta por larga). Vacía → null. */
function clipped(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const t = value.trim()
  return t === '' ? null : truncate(t, max)
}

/** Primera línea no vacía, recortada. */
function firstLine(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const line = value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '')
  return line ? truncate(line, max) : null
}

function baseName(path: unknown): string | null {
  if (typeof path !== 'string' || path.trim() === '') return null
  const parts = path.trim().split(/[\\/]+/).filter(Boolean)
  return parts.length > 0 ? (parts[parts.length - 1] as string) : null
}

function hostOf(url: unknown): string | null {
  if (typeof url !== 'string') return null
  try {
    return new URL(url).host || null
  } catch {
    return null
  }
}

/** Una línea legible de lo que hace una herramienta. Sin `tool_input` útil, solo el nombre. */
export function summarizeTool(toolName: string, input: unknown): string {
  const o = isRecord(input) ? input : {}
  let detail: string | null = null
  switch (toolName) {
    case 'Read':
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
      detail = baseName(o['file_path'])
      break
    case 'NotebookEdit':
      detail = baseName(o['notebook_path'] ?? o['file_path'])
      break
    case 'Bash':
    case 'PowerShell':
      detail = firstLine(o['command'], MAX_COMMAND_LINE)
      break
    case 'Grep':
    case 'Glob':
      detail = firstLine(o['pattern'], MAX_COMMAND_LINE)
      break
    case 'WebFetch':
      detail = hostOf(o['url'])
      break
    case 'Agent':
    case 'Task':
      detail = firstLine(o['description'], MAX_COMMAND_LINE)
      break
    default:
      break
  }
  return truncate(detail ? `${toolName} ${detail}` : toolName, MAX_SUMMARY)
}

const SUMMARY_LINE_RE = /^(?:[-*•>]\s*)?(?:\*\*|__)?\s*(?:resumen|summary|tl;?dr)\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/i

/**
 * Línea «Resumen: …» (o «Summary:», «TL;DR:») del último mensaje, sin el prefijo y recortada. Admite
 * `**Resumen:**` en markdown y una viñeta delante. Si hay varias, la última. null si no hay o está vacía.
 */
export function extractSummary(message: string | null): string | null {
  if (!message) return null
  const lines = message.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = SUMMARY_LINE_RE.exec((lines[i] as string).trim())
    if (!m) continue
    // Un `**` de cierre al final (p. ej. `**Resumen: hecho.**`) no es parte del texto.
    const text = (m[1] as string).replace(/\s*(?:\*\*|__)\s*$/, '').trim()
    return text === '' ? null : truncate(text, MAX_SUMMARY_LINE)
  }
  return null
}

function parseAgentToolInput(toolName: string | null, input: unknown): AgentToolInput | null {
  if ((toolName !== 'Agent' && toolName !== 'Task') || !isRecord(input)) return null
  return {
    description: clipped(input['description'], 200),
    subagentType: clipped(input['subagent_type'], 200),
    model: clipped(input['model'], 100)
  }
}

/** Una entrada de `background_tasks`; null si no es un objeto o ya terminó. */
function parseBackgroundTask(value: unknown): AgentBackgroundTask | null {
  if (!isRecord(value)) return null
  const status = typeof value['status'] === 'string' ? value['status'].trim().toLowerCase() : ''
  if (FINISHED_TASK_STATUSES.has(status)) return null
  const description =
    firstLine(value['description'], MAX_TASK_DESCRIPTION) ??
    firstLine(value['name'], MAX_TASK_DESCRIPTION) ??
    firstLine(value['command'], MAX_TASK_DESCRIPTION) ??
    firstLine(value['agent_type'], MAX_TASK_DESCRIPTION)
  return { type: clipped(value['type'], MAX_TASK_TYPE) ?? 'task', description }
}

/** `background_tasks` de `Stop`/`SubagentStop`: null si el campo no vino (Claude Code antiguo); [] si nada pendiente. */
function parseBackgroundTasks(value: unknown): AgentBackgroundTask[] | null {
  if (!Array.isArray(value)) return null
  const tasks: AgentBackgroundTask[] = []
  for (const item of value) {
    const task = parseBackgroundTask(item)
    if (task) tasks.push(task)
    if (tasks.length >= MAX_BACKGROUND_TASKS) break
  }
  return tasks
}

/** Nº de `session_crons`; null si el campo no vino. */
function countCrons(value: unknown): number | null {
  return Array.isArray(value) ? value.filter(isRecord).length : null
}

export function parseHookPayload(body: unknown): HookPayload {
  const o = isRecord(body) ? body : {}
  const toolName = str(o['tool_name'])
  const response = o['tool_response']
  return {
    sessionId: isUuid(o['session_id']) ? (o['session_id'] as string) : null,
    transcriptPath: str(o['transcript_path']),
    agentId: str(o['agent_id']),
    notificationType: str(o['notification_type']),
    toolName,
    reason: str(o['reason']),
    agentType: clipped(o['agent_type'], 200),
    agentTranscriptPath: str(o['agent_transcript_path']),
    lastAssistantMessage: clipped(o['last_assistant_message'], MAX_LAST_MESSAGE),
    toolUseId: clipped(o['tool_use_id'], 200),
    toolSummary: toolName ? summarizeTool(toolName, o['tool_input']) : null,
    agentToolInput: parseAgentToolInput(toolName, o['tool_input']),
    agentToolResponseId: isRecord(response) ? clipped(response['agentId'], 200) : null,
    prompt: clipped(o['prompt'], MAX_PROMPT),
    backgroundTasks: parseBackgroundTasks(o['background_tasks']),
    sessionCrons: countCrons(o['session_crons']),
    toolInput: isRecord(o['tool_input']) ? o['tool_input'] : null,
    permissionSuggestions: Array.isArray(o['permission_suggestions']) ? (o['permission_suggestions'] as unknown[]) : null,
    cwd: str(o['cwd'])
  }
}

/** Lo que usamos del JSON de la status line. `undefined` = no vino (no se toca); `null` = vino vacío. */
export interface StatusPayload {
  sessionId: string | null
  transcriptPath: string | null
  model: string | null | undefined
  contextPercent: number | null | undefined
  /** `effort.level`. La doc: falta si el modelo no admite esfuerzo → null (solo si el JSON trae `model`). */
  effort: AgentEffort | null | undefined
  costUsd: number | null | undefined
  /** null si el JSON no traía `rate_limits`. */
  rateLimits: Omit<RateLimits, 'updatedAt'> | null
}

function clampPercent(n: number): number {
  return Math.min(100, Math.max(0, n))
}

/** `resets_at` en segundos epoch (la doc). Por si acaso, admite milisegundos o ISO. */
function epochSeconds(value: unknown): number | null {
  const n = finite(value)
  if (n !== null) return n > 1e12 ? Math.floor(n / 1000) : n
  if (typeof value === 'string') {
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? null : Math.floor(ms / 1000)
  }
  return null
}

function parseWindow(value: unknown): RateLimitWindow | null {
  if (!isRecord(value)) return null
  const used = finite(value['used_percentage'])
  const resetsAt = epochSeconds(value['resets_at'])
  if (used === null || resetsAt === null) return null
  return { usedPercentage: clampPercent(used), resetsAt }
}

export function parseStatusPayload(body: unknown): StatusPayload {
  const o = isRecord(body) ? body : {}

  let model: string | null | undefined
  if (isRecord(o['model'])) model = str(o['model']['display_name']) ?? str(o['model']['id'])

  let contextPercent: number | null | undefined
  if (isRecord(o['context_window']) && 'used_percentage' in o['context_window']) {
    const n = finite(o['context_window']['used_percentage'])
    contextPercent = n === null ? null : clampPercent(n)
  }

  let effort: AgentEffort | null | undefined
  if (isRecord(o['effort'])) {
    // Los de cualquier proveedor (Grok también manda `none` y `minimal`).
    const level = o['effort']['level']
    effort = (AGENT_EFFORT_LEVELS as readonly unknown[]).includes(level) ? (level as AgentEffort) : null
  } else if (isRecord(o['model'])) {
    effort = null
  }

  let costUsd: number | null | undefined
  if (isRecord(o['cost']) && 'total_cost_usd' in o['cost']) {
    const n = finite(o['cost']['total_cost_usd'])
    costUsd = n === null || n < 0 ? null : n
  }

  let rateLimits: StatusPayload['rateLimits'] = null
  if (isRecord(o['rate_limits'])) {
    rateLimits = {
      fiveHour: parseWindow(o['rate_limits']['five_hour']),
      sevenDay: parseWindow(o['rate_limits']['seven_day'])
    }
  }

  return {
    sessionId: isUuid(o['session_id']) ? (o['session_id'] as string) : null,
    transcriptPath: str(o['transcript_path']),
    model,
    contextPercent,
    effort,
    costUsd,
    rateLimits
  }
}
