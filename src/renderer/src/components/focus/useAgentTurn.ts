// Lo que Foco sabe del turno de un agente: qué pediste, qué hizo, qué hace ahora y su línea de tiempo. Hoy sale de lo
// que ya hay en el store (resumen del hook `Stop`, último mensaje, subagentes y lo que le mandaste desde Foco); cuando
// llegue la línea de tiempo del turno (`src/shared/turn.ts`), se completa desde aquí sin tocar la ficha.
import type { AgentRuntimeState } from '@shared/types'
import { peekBody, peekStatusText } from '@renderer/lib/peek'
import { seenState } from '@renderer/lib/agentState'
import { useFocusStore } from '@renderer/state/focusStore'
import { useStore } from '@renderer/state/store'
import type { FocusSubject } from '@renderer/lib/focus'

export interface TurnTimelineItem {
  at: string
  text: string
}

export interface AgentTurnView {
  /** Lo último que le pediste; null si no se sabe. */
  asked: string | null
  /** Qué hizo, en una o dos frases; null si no se sabe («—»). */
  did: string | null
  /** El detalle de «Más»: mensaje completo; null si no hay más que ver. */
  didFull: string | null
  /** Línea de tiempo del turno (vacía mientras no haya datos). */
  timeline: TurnTimelineItem[]
  /** Qué hace ahora (trabajando), en una línea. */
  now: string
  /** Subagentes en marcha. */
  runningSubagents: number
}

function runningSubagents(runtime: AgentRuntimeState | null): number {
  return runtime ? runtime.subagents.filter((s) => s.status === 'running').length : 0
}

export function useAgentTurn(subject: FocusSubject): AgentTurnView {
  const asked = useFocusStore((s) => s.asked[subject.key] ?? null)
  const seenSince = useStore((s) => s.seenDone[subject.key])
  const runtime = subject.runtime
  if (!runtime) {
    return { asked, did: null, didFull: null, timeline: [], now: 'Dormido', runningSubagents: 0 }
  }
  const state = seenState(runtime, seenSince)
  const body = peekBody(state, runtime)
  const did = body.kind === 'summary' ? body.text : body.kind === 'message' ? body.preview : null
  const didFull = body.kind === 'summary' ? body.fullMessage : body.kind === 'message' && body.long ? body.full : null
  return {
    asked,
    did,
    didFull,
    timeline: [],
    now: peekStatusText(state, runtime.waiting),
    runningSubagents: runningSubagents(runtime)
  }
}
