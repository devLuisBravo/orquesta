// Dictado por voz de un agente (modo `tap` de Claude Code): un toque de Space con el cuadro vacío
// empieza a grabar y otro para y envía. Solo graba un agente a la vez.
// Un agente de otra máquina no graba con su micro: el dictado local (`window.orquesta.dictation`) graba con el de
// este equipo y su texto se le envía como «Responder con texto».

import type { DictationStatus } from '@shared/dictation'
import type { AgentActivity } from '@shared/types'
import { parseMachineKey } from './machineKey'

/** Claude para solo a los 10 min: a partir de ahí el botón vuelve a reposo. */
export const VOICE_MAX_MS = 10 * 60 * 1000
/** Pausa entre parar un agente y empezar en otro. */
export const VOICE_SWITCH_GAP_MS = 400

export const VOICE_TOOLTIP =
  'Dictar'
/** Tooltip del micro de un agente de otra máquina. */
export const VOICE_TOOLTIP_REMOTE = 'Dictar con el micrófono de este equipo'
/** Ayuda junto al micro de un agente de otra máquina. */
export const VOICE_REMOTE_HELP = 'El micro graba con el micrófono de este equipo y envía el texto al agente.'
/** Como mucho, lo que se espera a que el dictado local acabe de transcribir antes de volver a grabar. */
export const DICTATION_SETTLE_MS = 8000

/**
 * Cómo graba el micro de un agente: `pty` (Space en su terminal, con el micro de su máquina) o `dictation` (el
 * dictado local, para un agente de otra máquina).
 */
export type VoiceVia = 'pty' | 'dictation'

export function voiceVia(agentId: string, localMachineId: string): VoiceVia {
  const parts = parseMachineKey(agentId)
  return parts !== null && localMachineId !== '' && parts.machineId !== localMachineId ? 'dictation' : 'pty'
}

export interface VoiceState {
  recordingAgentId: string | null
  /** Epoch ms en que empezó a grabar. */
  recordingSince: number | null
}

export const VOICE_IDLE: VoiceState = { recordingAgentId: null, recordingSince: null }

/**
 * Un paso a ejecutar: un toque de Space en la terminal de un agente, empezar o parar el dictado local para un agente
 * de otra máquina (su texto irá a ese agente), o una espera.
 */
export type VoiceStep =
  | { kind: 'tap'; agentId: string }
  | { kind: 'dictate'; action: 'start' | 'stop'; agentId: string }
  | { kind: 'wait'; ms: number }

function stepFor(agentId: string, action: 'start' | 'stop', via: (agentId: string) => VoiceVia): VoiceStep {
  return via(agentId) === 'dictation' ? { kind: 'dictate', action, agentId } : { kind: 'tap', agentId }
}

/**
 * Clic en el micrófono de `agentId`: empezar, parar o cambiar de agente (parar el que graba, con su texto para él, y
 * empezar en el otro). `via` dice cómo graba cada agente (por defecto, todos en su terminal).
 */
export function toggleVoice(
  state: VoiceState,
  agentId: string,
  now: number,
  via: (agentId: string) => VoiceVia = () => 'pty'
): { next: VoiceState; steps: VoiceStep[] } {
  const current = state.recordingAgentId
  if (current === agentId) return { next: VOICE_IDLE, steps: [stepFor(agentId, 'stop', via)] }
  const next: VoiceState = { recordingAgentId: agentId, recordingSince: now }
  if (current === null) return { next, steps: [stepFor(agentId, 'start', via)] }
  return {
    next,
    steps: [stepFor(current, 'stop', via), { kind: 'wait', ms: VOICE_SWITCH_GAP_MS }, stepFor(agentId, 'start', via)]
  }
}

/**
 * Seguimiento del dictado local en esta ventana: a qué agente se le pidió grabar (`armed`, aún arrancando), para
 * cuál graba (`recording`) y a cuál irá el texto que se está transcribiendo (`target`).
 */
export interface DictationTrack {
  armed: string | null
  recording: string | null
  target: string | null
}

export const DICTATION_TRACK_IDLE: DictationTrack = { armed: null, recording: null, target: null }

export interface DictationUpdate {
  track: DictationTrack
  /** El agente cuyo botón deja de grabar (null si ninguno). */
  stopped: string | null
  /** Aviso para la interfaz (`message` del estado), si algo salió mal mientras se dictaba. */
  notice: string | null
}

const FALLBACK_DICTATION_NOTICE = 'No se pudo dictar con el micrófono de este equipo.'

/**
 * Nuevo estado del dictado local (de `onState` o de lo que devuelven `tap`/`prepare`). El botón sigue a la fase:
 * `recording` lo deja grabando; `transcribing` lo para (el texto irá a ese agente); `unavailable`, o volver a `ready`
 * con `error` tras grabar, lo para con un aviso. Mientras arranca (`armed`) se esperan `starting` y `ready`.
 * Aplicar el mismo estado dos veces no cambia nada. Devuelve el mismo `track` si no cambia.
 */
export function applyDictationStatus(track: DictationTrack, status: DictationStatus): DictationUpdate {
  const active = track.armed ?? track.recording ?? track.target
  const none: DictationUpdate = { track, stopped: null, notice: null }
  switch (status.phase) {
    case 'unavailable':
      if (active === null) return none
      return {
        track: DICTATION_TRACK_IDLE,
        stopped: track.armed ?? track.recording,
        notice: status.message ?? FALLBACK_DICTATION_NOTICE
      }
    case 'recording':
      if (track.armed === null) return none
      return { track: { ...track, armed: null, recording: track.armed }, stopped: null, notice: null }
    case 'transcribing': {
      // Solo tras grabar: si se pidió grabar mientras aún transcribía, ese toque no contó (lo ve quien lo pidió).
      const agent = track.recording
      if (agent === null) return none
      return { track: { armed: null, recording: null, target: agent }, stopped: agent, notice: null }
    }
    case 'ready':
    case 'idle': {
      // Arrancando: `ready` llega justo antes de empezar a grabar (o con un error viejo); se sigue esperando.
      if (track.recording !== null) {
        // Paró sin transcribir (cancelado, o falló al grabar).
        return {
          track: { ...track, recording: null },
          stopped: track.recording,
          notice: status.error ? (status.message ?? FALLBACK_DICTATION_NOTICE) : null
        }
      }
      if (track.target !== null && status.error) {
        return { track: { ...track, target: null }, stopped: null, notice: status.message ?? FALLBACK_DICTATION_NOTICE }
      }
      return none
    }
    case 'starting':
      // La sesión se cayó mientras grababa y se rehace: esa grabación se perdió.
      if (track.recording === null) return none
      return {
        track: { ...track, recording: null },
        stopped: track.recording,
        notice: status.message ?? FALLBACK_DICTATION_NOTICE
      }
  }
}

/**
 * A qué agente va una transcripción: al que se estaba transcribiendo o, si el estado aún no llegó, al que grababa.
 * Null si no era de nadie.
 */
export function takeTranscript(track: DictationTrack): { track: DictationTrack; agentId: string | null } {
  if (track.target !== null) return { track: { ...track, target: null }, agentId: track.target }
  if (track.recording !== null) return { track: { ...track, recording: null }, agentId: track.recording }
  return { track, agentId: null }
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
