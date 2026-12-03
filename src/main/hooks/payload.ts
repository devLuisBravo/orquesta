// Lectura defensiva de lo que llega al servidor de hooks: solo los campos que usamos, con tipos y topes.

import type { RateLimitWindow, RateLimits } from '@shared/types'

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

/** Campos comunes de un hook que nos interesan. */
export interface HookPayload {
  sessionId: string | null
  transcriptPath: string | null
  agentId: string | null
  notificationType: string | null
  toolName: string | null
  reason: string | null
}

export function parseHookPayload(body: unknown): HookPayload {
  const o = isRecord(body) ? body : {}
  return {
    sessionId: isUuid(o['session_id']) ? (o['session_id'] as string) : null,
    transcriptPath: str(o['transcript_path']),
    agentId: str(o['agent_id']),
    notificationType: str(o['notification_type']),
    toolName: str(o['tool_name']),
    reason: str(o['reason'])
  }
}

/** Lo que usamos del JSON de la status line. `undefined` = no vino (no se toca); `null` = vino vacío. */
export interface StatusPayload {
  sessionId: string | null
  transcriptPath: string | null
  model: string | null | undefined
  contextPercent: number | null | undefined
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
    costUsd,
    rateLimits
  }
}
