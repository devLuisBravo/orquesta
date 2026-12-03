// De lo que llega al servidor de hooks a los agentes: actividad, sesión, status line, tokens y límites.

import type { RateLimits } from '@shared/types'
import type { HookEventName } from '../agents/activity'
import type { AgentHookEvent, AgentStatusUpdate } from '../agents/agentManager'
import type { RateLimitsState } from '../stats/rateLimits'
import type { HookRequest, HookServerHandlers } from './hookServer'
import { parseHookPayload, parseStatusPayload } from './payload'

/** Lo que el router necesita del `AgentManager`. */
export interface HookTarget {
  resolveAgentId(agentHeader: string | null, sessionId: string | null): string | null
  applyHook(id: string, hook: AgentHookEvent): void
  applyStatus(id: string, status: AgentStatusUpdate): void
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
  emitRateLimits(limits: RateLimits): void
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
        reason: payload.reason
      })
      if (payload.transcriptPath) deps.usage.track(id, payload.transcriptPath)
      if (USAGE_EVENTS.has(event)) deps.usage.refresh(id)
    },

    onStatus(request) {
      const status = parseStatusPayload(request.body)
      if (status.rateLimits && deps.rateLimits.update(status.rateLimits)) {
        deps.emitRateLimits(deps.rateLimits.get())
      }
      const id = agentFor(request, status.sessionId)
      if (!id) return
      deps.agents.applyStatus(id, {
        sessionId: status.sessionId,
        model: status.model,
        contextPercent: status.contextPercent,
        costUsd: status.costUsd
      })
      if (status.transcriptPath) {
        deps.usage.track(id, status.transcriptPath)
        deps.usage.refresh(id)
      }
    }
  }
}
