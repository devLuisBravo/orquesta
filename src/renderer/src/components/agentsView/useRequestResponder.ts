import { useState } from 'react'
import type { AgentRequest, AgentRequestResponse } from '@shared/types'
import { apiFor, errorMessage } from '@renderer/lib/api'

/** Envío de la respuesta: `stale` = main dijo que ya no se puede (respondida en la terminal o vencida). */
export type RequestPhase =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'sent' }
  | { kind: 'stale' }
  | { kind: 'error'; message: string }

/** Responde a la petición; true si main la aceptó (false si ya no se podía, se estaba enviando o falló). */
export type RequestRespond = (response: AgentRequestResponse) => Promise<boolean>

export interface RequestResponder {
  phase: RequestPhase
  /** Vencida o ya no se puede: solo queda la terminal. */
  expired: boolean
  /** Enviando (o enviada): botones y campos desactivados. */
  busy: boolean
  respond: RequestRespond
}

/** Manda la respuesta a main: true si la aceptó; false si ya no se podía (respondida en la terminal o vencida). */
export function respondTo(agentId: string, requestId: string, response: AgentRequestResponse): Promise<boolean> {
  const { api, id } = apiFor(agentId)
  return api.agents.respondRequest(id, requestId, response)
}

/**
 * Responder a lo que pide un agente (permiso, pregunta o plan) desde la app: una sola respuesta por petición, con su
 * estado (enviando, enviada, ya no se puede o error). Lo usan el minimodal de «Agentes» y la ficha de Foco. Monta el
 * componente con `key={request.id}`: una petición nueva empieza de cero.
 */
export function useRequestResponder(agentId: string, request: AgentRequest): RequestResponder {
  const [phase, setPhase] = useState<RequestPhase>({ kind: 'idle' })
  const expired = request.state === 'expired' || phase.kind === 'stale'
  const busy = phase.kind === 'sending' || phase.kind === 'sent'

  const respond: RequestRespond = async (response) => {
    if (busy || expired) return false
    setPhase({ kind: 'sending' })
    try {
      const ok = await respondTo(agentId, request.id, response)
      setPhase(ok ? { kind: 'sent' } : { kind: 'stale' })
      return ok
    } catch (err) {
      setPhase({ kind: 'error', message: errorMessage(err) })
      return false
    }
  }

  return { phase, expired, busy, respond }
}
