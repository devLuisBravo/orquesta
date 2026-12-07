// De lo que llega al servidor de hooks a los agentes: actividad, sesión, status line, tokens y límites.

import type { RateLimits } from '@shared/types'
import type { HookEventName } from '../agents/activity'
import type { AgentHookEvent, AgentStatusUpdate } from '../agents/agentManager'
import type { AccountLimits } from '../stats/accountLimits'
import type { HeldHookReply, HookRequest, HookServerHandlers } from './hookServer'
import { parseHookPayload, parseStatusPayload } from './payload'
import type { HookPayload } from './payload'

/** Lo que el router necesita del `AgentManager`. */
export interface HookTarget {
  resolveAgentId(agentHeader: string | null, sessionId: string | null): string | null
  applyHook(id: string, hook: AgentHookEvent): void
  applyStatus(id: string, status: AgentStatusUpdate): void
  /** Parte estimada del límite de 5 h de un agente. */
  setLimitShare(id: string, percent: number | null): void
  /** Cuenta del agente (la 1 si su registro es anterior a las cuentas). */
  accountOf(id: string): string
}

/**
 * Peticiones que se responden desde la app (`PermissionRequest`). `open` decide si se retiene (null = 204 ya) y
 * devuelve la respuesta del usuario cuando la haya. Nunca decide por su cuenta.
 */
export interface RequestSink {
  open(agentId: string, payload: HookPayload, signal: AbortSignal): Promise<HeldHookReply> | HeldHookReply
}

/** Lo que el router necesita del `UsageTracker`. */
export interface UsageSink {
  track(agentId: string, transcriptPath: string): void
  refresh(agentId: string): void
}

export interface HookRouterDeps {
  agents: HookTarget
  usage: UsageSink
  /** Límites y reparto de 5 h por cuenta. Llegar por la status line pausa la consulta de `/usage` de esa cuenta. */
  limits: AccountLimits
  /** Cambiaron los límites visibles de una cuenta. */
  emitRateLimits(accountId: string, limits: RateLimits): void
  /** Omitido: `PermissionRequest` responde 204 al momento, como los demás. */
  requests?: RequestSink
}

/** Eventos tras los que puede haber tokens nuevos en el transcript. */
const USAGE_EVENTS = new Set<HookEventName>(['Stop', 'SubagentStop', 'PostToolUse', 'StopFailure'])

export function createHookRouter(deps: HookRouterDeps): HookServerHandlers {
  const agentFor = (request: HookRequest, sessionId: string | null): string | null =>
    deps.agents.resolveAgentId(request.agentHeader?.trim() || null, sessionId)

  /** Aplica un hook a su agente (actividad, sesión, subagentes y tokens). null si no es de ningún agente. */
  const apply = (event: HookEventName, request: HookRequest): { id: string; payload: HookPayload } | null => {
    const payload = parseHookPayload(request.body)
    const id = agentFor(request, payload.sessionId)
    if (!id) return null
    deps.agents.applyHook(id, {
      event,
      sessionId: payload.sessionId,
      agentId: payload.agentId,
      notificationType: payload.notificationType,
      toolName: payload.toolName,
      reason: payload.reason,
      agentType: payload.agentType,
      transcriptPath: payload.transcriptPath,
      agentTranscriptPath: payload.agentTranscriptPath,
      lastAssistantMessage: payload.lastAssistantMessage,
      toolUseId: payload.toolUseId,
      toolSummary: payload.toolSummary,
      agentToolInput: payload.agentToolInput,
      agentToolResponseId: payload.agentToolResponseId,
      prompt: payload.prompt,
      backgroundTasks: payload.backgroundTasks,
      sessionCrons: payload.sessionCrons,
      toolInput: payload.toolInput
    })
    if (payload.transcriptPath) deps.usage.track(id, payload.transcriptPath)
    if (USAGE_EVENTS.has(event)) deps.usage.refresh(id)
    return { id, payload }
  }

  const handlers: HookServerHandlers = {
    onHook(event, request) {
      apply(event, request)
    },

    onStatus(request) {
      const status = parseStatusPayload(request.body)
      const id = agentFor(request, status.sessionId)
      // Sin agente no se sabe de qué cuenta son los límites: se ignoran.
      if (!id) return
      const accountId = deps.agents.accountOf(id)
      const share = deps.limits.share(accountId)
      // Primero el coste del agente y luego la ventana de 5 h, que reparte la subida entre los costes pendientes.
      share.observeCost(id, status.costUsd)
      if (status.rateLimits) {
        deps.limits.markStatusLine(accountId)
        for (const changed of share.observeFiveHour(status.rateLimits.fiveHour)) {
          deps.agents.setLimitShare(changed, share.share(changed))
        }
        if (deps.limits.update(accountId, status.rateLimits)) deps.emitRateLimits(accountId, deps.limits.get(accountId))
      }
      deps.agents.applyStatus(id, {
        sessionId: status.sessionId,
        model: status.model,
        contextPercent: status.contextPercent,
        effort: status.effort,
        costUsd: status.costUsd
      })
      if (status.transcriptPath) {
        deps.usage.track(id, status.transcriptPath)
        deps.usage.refresh(id)
      }
    }
  }

  const requests = deps.requests
  if (requests) {
    handlers.onHeldHook = (event, request, signal) => {
      const applied = apply(event, request)
      if (!applied || event !== 'PermissionRequest' || !applied.payload.toolName) return null
      return requests.open(applied.id, applied.payload, signal)
    }
  }
  return handlers
}
