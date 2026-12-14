// De lo que llega al servidor de hooks a los agentes: actividad, sesión, status line, tokens y límites.

import type { ProviderId } from '@shared/providers'
import type { RateLimits } from '@shared/types'
import type { HookEventName } from '../agents/activity'
import type { AgentHookEvent, AgentStatusUpdate } from '../agents/agentManager'
import { defaultProviderRegistry } from '../providers/registry'
import type { ProviderRegistry } from '../providers/registry'
import type { AccountLimits } from '../stats/accountLimits'
import type { HeldHookReply, HookRequest, HookServerHandlers } from './hookServer'
import { claudeTurnEvent } from './claudeTurn'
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
  /** Proveedor del agente vivo (sin `provider`, Claude); null si no está o es uno desconocido. */
  providerOf(id: string): ProviderId | null
  /** Sesión actual del agente (la de `-s` o la nueva tras `/clear`); null si no está. */
  sessionOf(id: string): string | null
  /**
   * Turno cancelado en la terminal sin ningún hook más (Grok: `StopCancelled`): reposo sin aviso. Con
   * `onlyIfWaiting`, solo si esperaba al usuario (`PermissionDenied`: si lo denegaron las reglas, sigue trabajando).
   */
  markInterrupted(id: string, onlyIfWaiting: boolean): void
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
  /** Adaptadores (los hooks por la URL los interpreta el del proveedor del agente). Omitido: el registro por defecto. */
  providers?: Pick<ProviderRegistry, 'get'>
  /**
   * Terminó un turno de un agente de un proveedor sin transcript que leer (Grok): sus tokens salen de su CLI
   * (`sessionUsage`). Omitido: sin tokens.
   */
  onTurnEnd?(agentId: string): void
  /**
   * Como mucho una status line por agente cada tanto (ms) en los proveedores que la mandan sin freno (Grok, 4-5 por
   * segundo durante un turno); la última siempre se aplica. Por defecto, `STATUS_THROTTLE_MS`. Claude va sin freno.
   */
  statusThrottleMs?: number
}

/** Ver `HookRouterDeps.statusThrottleMs`. */
export const STATUS_THROTTLE_MS = 1000

/** Eventos tras los que puede haber tokens nuevos en el transcript. */
const USAGE_EVENTS = new Set<HookEventName>(['Stop', 'SubagentStop', 'PostToolUse', 'PostToolUseFailure', 'StopFailure'])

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
      toolInput: payload.toolInput,
      turn: claudeTurnEvent(event, request.body)
    })
    if (payload.transcriptPath) deps.usage.track(id, payload.transcriptPath)
    if (USAGE_EVENTS.has(event)) deps.usage.refresh(id)
    return { id, payload }
  }

  const providers = (): Pick<ProviderRegistry, 'get'> => deps.providers ?? defaultProviderRegistry()

  /** Hook por la URL: lo interpreta el adaptador del proveedor del agente (Grok). Lo de otro agente o raro, fuera. */
  const applyUrlHook = (agentId: string, event: string, body: unknown): void => {
    const provider = deps.agents.providerOf(agentId)
    const session = deps.agents.sessionOf(agentId)
    if (!provider || !session) return
    const adapter = providers().get(provider)
    if (!adapter.mapHook) return
    const action = adapter.mapHook(event, body, session)
    switch (action.kind) {
      case 'hook':
        // Sin transcript de Claude: los tokens no salen de él (`onTurnEnd`).
        deps.agents.applyHook(agentId, action.hook)
        if (action.hook.event === 'Stop' || action.hook.event === 'StopFailure') deps.onTurnEnd?.(agentId)
        break
      case 'interrupted':
        deps.agents.markInterrupted(agentId, false)
        deps.onTurnEnd?.(agentId)
        break
      case 'denied':
        deps.agents.markInterrupted(agentId, true)
        break
      default:
        break
    }
  }

  const throttleMs = deps.statusThrottleMs ?? STATUS_THROTTLE_MS
  /** Status line pendiente por agente (solo los proveedores con freno). */
  const throttled = new Map<string, { last: number; timer: NodeJS.Timeout | null; pending: HookRequest | null }>()

  const onStatus = (request: HookRequest): void => {
    const status = parseStatusPayload(request.body)
    const id = agentFor(request, status.sessionId)
    // Sin agente no se sabe de qué cuenta son los límites: se ignoran.
    if (!id) return
    const provider = deps.agents.providerOf(id)
    if (provider && provider !== 'claude' && throttleMs > 0) {
      const slot = throttled.get(id) ?? { last: Number.NEGATIVE_INFINITY, timer: null, pending: null }
      throttled.set(id, slot)
      const wait = slot.last + throttleMs - Date.now()
      if (wait > 0) {
        slot.pending = request
        slot.timer ??= setTimeout(() => {
          slot.timer = null
          const next = slot.pending
          slot.pending = null
          if (!next) return
          slot.last = Date.now()
          applyStatus(id, parseStatusPayload(next.body), false)
        }, wait)
        slot.timer.unref?.()
        return
      }
      slot.last = Date.now()
      applyStatus(id, status, false)
      return
    }
    applyStatus(id, status, true)
  }

  /** Aplica una status line a su agente. `transcript`: los tokens salen del transcript (Claude). */
  const applyStatus = (id: string, status: ReturnType<typeof parseStatusPayload>, transcript: boolean): void => {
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
    if (transcript && status.transcriptPath) {
      deps.usage.track(id, status.transcriptPath)
      deps.usage.refresh(id)
    }
  }

  const handlers: HookServerHandlers = {
    onHook(event, request) {
      apply(event, request)
    },

    onStatus,

    onUrlHook(agentId, event, request) {
      applyUrlHook(agentId, event, request.body)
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
