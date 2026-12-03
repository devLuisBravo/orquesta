// De lo que llega al servidor de hooks a los agentes: actividad, sesión, status line, tokens y límites.

import type { RateLimits } from '@shared/types'
import type { HookEventName } from '../agents/activity'
import type { AgentHookEvent, AgentStatusUpdate } from '../agents/agentManager'
import type { LimitShare } from '../stats/limitShare'
import type { RateLimitsState } from '../stats/rateLimits'
import type { HookRequest, HookServerHandlers } from './hookServer'
import { parseHookPayload, parseStatusPayload } from './payload'

/** Lo que el router necesita del `AgentManager`. */
export interface HookTarget {
  resolveAgentId(agentHeader: string | null, sessionId: string | null): string | null
  applyHook(id: string, hook: AgentHookEvent): void
  applyStatus(id: string, status: AgentStatusUpdate): void
  /** Parte estimada del límite de 5 h de un agente. */
  setLimitShare(id: string, percent: number | null): void
}

/** Lo que el router necesita del `UsageTracker`. */
export interface UsageSink {
  track(agentId: string, transcriptPath: string): void
  refresh(agentId: string): void
}

export interface HookRouterDeps {
  agents: HookTarget
  usage: UsageSink
  rateLimits: RateLimitsState
  /** Reparto del límite de 5 h entre agentes. */
  limitShare: LimitShare
  emitRateLimits(limits: RateLimits): void
  /** Llegaron límites por la status line (aunque no cambien): pausa la consulta periódica de `/usage`. */
  onStatusRateLimits?(): void
}

/** Eventos tras los que puede haber tokens nuevos en el transcript. */
const USAGE_EVENTS = new Set<HookEventName>(['Stop', 'SubagentStop', 'PostToolUse', 'StopFailure'])

export function createHookRouter(deps: HookRouterDeps): HookServerHandlers {
  const agentFor = (request: HookRequest, sessionId: string | null): string | null =>
    deps.agents.resolveAgentId(request.agentHeader?.trim() || null, sessionId)

  return {
    onHook(event, request) {
      const payload = parseHookPayload(request.body)
      const id = agentFor(request, payload.sessionId)
      if (!id) return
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
        sessionCrons: payload.sessionCrons
      })
      if (payload.transcriptPath) deps.usage.track(id, payload.transcriptPath)
      if (USAGE_EVENTS.has(event)) deps.usage.refresh(id)
    },

    onStatus(request) {
      const status = parseStatusPayload(request.body)
      const id = agentFor(request, status.sessionId)
      // Primero el coste del agente y luego la ventana de 5 h, que reparte la subida entre los costes pendientes.
      if (id) deps.limitShare.observeCost(id, status.costUsd)
      if (status.rateLimits) {
        deps.onStatusRateLimits?.()
        for (const changed of deps.limitShare.observeFiveHour(status.rateLimits.fiveHour)) {
          deps.agents.setLimitShare(changed, deps.limitShare.share(changed))
        }
        if (deps.rateLimits.update(status.rateLimits)) deps.emitRateLimits(deps.rateLimits.get())
      }
      if (!id) return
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
}
