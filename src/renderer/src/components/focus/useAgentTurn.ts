// Lo que Foco sabe del turno de un agente: qué pediste, qué hizo, qué hace ahora, si falló y su línea de tiempo. Sale
// del resumen del turno (`runtime.turn`, `@shared/turn`) y, si aún no lo hay (anfitrión anterior o sin prompt todavía),
// de lo de siempre: resumen del hook `Stop`, último mensaje y lo que le mandaste desde Foco.
import type { AgentRuntimeState } from '@shared/types'
import type { TurnDigest } from '@shared/turn'
import { peekBody, peekStatusText } from '@renderer/lib/peek'
import { seenState } from '@renderer/lib/agentState'
import { didFacts, didSummary, failureText } from '@renderer/lib/turnText'
import { useFocusStore } from '@renderer/state/focusStore'
import { useStore } from '@renderer/state/store'
import type { FocusSubject } from '@renderer/lib/focus'

export interface AgentTurnView {
  digest: TurnDigest | null
  /** Lo último que le pediste; null si no se sabe. */
  asked: string | null
  /** El encargo lo mandó otro agente: su nombre («Le pidió api-auth»); null si fuiste tú. */
  askedFrom: string | null
  /** Correcciones que mandaste después dentro del mismo encargo. */
  followUps: string[]
  /** Qué hizo, en una línea; null si no se sabe («—»). */
  did: string | null
  /** Hechos de «Más» (archivos, comandos, tests…). */
  facts: string[]
  /** El mensaje completo del agente (en «Más»); null si no hay más que ver. */
  didFull: string | null
  /** Qué hace ahora (trabajando), en una línea. */
  now: string
  /** «Falló»: una línea y el detalle; null si no falló. */
  failure: { text: string; detail: string | null } | null
  /** Subagentes en marcha. */
  runningSubagents: number
}

function runningSubagents(runtime: AgentRuntimeState): number {
  return runtime.subagents.filter((s) => s.status === 'running').length
}

export function useAgentTurn(subject: FocusSubject): AgentTurnView {
  const sentAsked = useFocusStore((s) => s.asked[subject.key] ?? null)
  const fresh = useFocusStore((s) => s.digests[subject.key] ?? null)
  const seenSince = useStore((s) => s.seenDone[subject.key])
  const runtime = subject.runtime
  if (!runtime) {
    return {
      digest: null,
      asked: sentAsked,
      askedFrom: null,
      followUps: [],
      did: null,
      facts: [],
      didFull: null,
      now: 'Dormido',
      failure: null,
      runningSubagents: 0
    }
  }
  // Lo más nuevo: el de `agent:turn` (con Foco abierto) o el que llega con el agente.
  const own = runtime.turn ?? null
  const digest = fresh && (!own || fresh.turn > own.turn || (fresh.turn === own.turn && fresh.rev > own.rev)) ? fresh : own
  const state = seenState(runtime, seenSince)
  const body = peekBody(state, runtime)
  const fallbackDid = body.kind === 'summary' ? body.text : body.kind === 'message' ? body.preview : null
  const full = body.kind === 'summary' ? body.fullMessage : body.kind === 'message' && body.long ? body.full : null
  const summary = digest ? didSummary(digest) : null
  const failure = digest?.failure ? { text: failureText(digest.failure), detail: digest.failure.detail } : null
  return {
    digest,
    asked: digest?.asked?.text ?? sentAsked,
    askedFrom: digest?.asked?.from ?? null,
    followUps: digest?.asked?.followUps ?? [],
    did: summary ?? fallbackDid,
    facts: digest ? didFacts(digest) : [],
    // Con el recuento arriba, en «Más» va lo que dijo el agente (su resumen o el mensaje entero).
    didFull: summary ? (full ?? fallbackDid) : full,
    now: digest?.current ?? digest?.pendingPermission ?? peekStatusText(state, runtime.waiting),
    failure,
    runningSubagents: digest ? digest.subagents.running : runningSubagents(runtime)
  }
}
