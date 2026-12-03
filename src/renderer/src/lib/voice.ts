// Dictado por voz de un agente (modo `tap` de Claude Code): un toque de Space con el cuadro vacío
// empieza a grabar y otro para y envía. Solo graba un agente a la vez.

import type { AgentActivity } from '@shared/types'

/** Claude para solo a los 10 min: a partir de ahí el botón vuelve a reposo. */
export const VOICE_MAX_MS = 10 * 60 * 1000
/** Pausa entre parar un agente y empezar en otro. */
export const VOICE_SWITCH_GAP_MS = 400

export const VOICE_TOOLTIP =
  'Dictar (clic para empezar, clic para enviar). El cuadro de texto del agente tiene que estar vacío. Hacen falta al menos 3 palabras para que se envíe solo'

export interface VoiceState {
  recordingAgentId: string | null
  /** Epoch ms en que empezó a grabar. */
  recordingSince: number | null
}

export const VOICE_IDLE: VoiceState = { recordingAgentId: null, recordingSince: null }

/** Un paso a ejecutar: un toque de Space en un agente o una espera. */
export type VoiceStep = { kind: 'tap'; agentId: string } | { kind: 'wait'; ms: number }

/** Clic en el micrófono de `agentId`: empezar, parar o cambiar de agente. */
export function toggleVoice(state: VoiceState, agentId: string, now: number): { next: VoiceState; steps: VoiceStep[] } {
  const current = state.recordingAgentId
  if (current === agentId) return { next: VOICE_IDLE, steps: [{ kind: 'tap', agentId }] }
  const next: VoiceState = { recordingAgentId: agentId, recordingSince: now }
  if (current === null) return { next, steps: [{ kind: 'tap', agentId }] }
  return {
    next,
    steps: [
      { kind: 'tap', agentId: current },
      { kind: 'wait', ms: VOICE_SWITCH_GAP_MS },
      { kind: 'tap', agentId }
    ]
  }
}

/**
 * Teclas con las que se para, envía o cancela el dictado a mano desde la terminal: Space, Enter, Esc o
 * Ctrl+C (también como las manda el protocolo de teclado de kitty, que Claude activa mientras graba), o
 * texto escrito o pegado. Las respuestas de la terminal (foco, posición del cursor…) no cuentan: empiezan
 * por ESC y no están en la lista, así que cambiar de ventana o de panel no corta nada.
 */
const STOP_KEYS = new Set([' ', '\r', '\x1b', '\x03', '\x1b[32u', '\x1b[13u', '\x1b[27u', '\x1b[99;5u'])

export function stopsVoice(data: string): boolean {
  if (STOP_KEYS.has(data)) return true
  return !data.startsWith('\x1b') && data.includes(' ')
}

/**
 * ¿El agente que graba acaba de empezar un turno nuevo? El dictado termina enviando el prompt: si se envió
 * desde la terminal o de otra forma, el botón vuelve a reposo. Solo desde un turno terminado (también
 * «esperando»: el turno acabó aunque quede trabajo en segundo plano): pasar de «necesita permiso» a
 * «trabajando» es el mismo turno y el dictado puede seguir.
 */
export function startedNewTurn(prev: AgentActivity | undefined, next: AgentActivity | undefined): boolean {
  return next === 'working' && (prev === 'idle' || prev === 'done' || prev === 'failed' || prev === 'waiting')
}

/**
 * Reposo sin tocar nada (Claude ya paró solo, o el agente ya no está vivo): pasados los 10 min o si el
 * agente que graba no está entre los vivos. Devuelve el mismo objeto si no cambia.
 */
export function settleVoice(state: VoiceState, aliveIds: ReadonlySet<string>, now: number): VoiceState {
  if (state.recordingAgentId === null) return state
  if (!aliveIds.has(state.recordingAgentId)) return VOICE_IDLE
  if (state.recordingSince !== null && now - state.recordingSince >= VOICE_MAX_MS) return VOICE_IDLE
  return state
}
