import { describe, expect, it } from 'vitest'
import type { DictationStatus } from '@shared/dictation'
import {
  applyDictationStatus,
  DICTATION_TRACK_IDLE,
  settleVoice,
  takeTranscript,
  voiceVia,
  startedNewTurn,
  stopsVoice,
  toggleVoice,
  VOICE_IDLE,
  VOICE_MAX_MS,
  VOICE_SWITCH_GAP_MS
} from './voice'

describe('startedNewTurn', () => {
  it('de un turno terminado a trabajando: se envió un prompt', () => {
    expect(startedNewTurn('done', 'working')).toBe(true)
    expect(startedNewTurn('idle', 'working')).toBe(true)
    expect(startedNewTurn('failed', 'working')).toBe(true)
    expect(startedNewTurn('waiting', 'working')).toBe(true)
  })

  it('dentro del mismo turno o sin cambio, no', () => {
    expect(startedNewTurn('needs-input', 'working')).toBe(false)
    expect(startedNewTurn('working', 'working')).toBe(false)
    expect(startedNewTurn('working', 'done')).toBe(false)
    expect(startedNewTurn(undefined, 'working')).toBe(false)
  })
})

describe('stopsVoice', () => {
  it('Space, Enter, Esc y Ctrl+C paran el dictado, también con el protocolo de kitty', () => {
    for (const key of [' ', '\r', '\x1b', '\x03', '\x1b[32u', '\x1b[13u', '\x1b[27u', '\x1b[99;5u']) {
      expect(stopsVoice(key)).toBe(true)
    }
  })

  it('texto pegado con espacios también', () => {
    expect(stopsVoice('hola que tal')).toBe(true)
  })

  it('las respuestas de la terminal y el foco no (cambiar de ventana no corta)', () => {
    for (const data of ['\x1b[I', '\x1b[O', '\x1b[12;40R', '\x1b[?62;22c', '\x1b[?1u', '\x1b]11;rgb:0000/0000/0000\x1b\\']) {
      expect(stopsVoice(data)).toBe(false)
    }
  })

  it('una letra suelta no', () => {
    expect(stopsVoice('a')).toBe(false)
  })
})

describe('toggleVoice', () => {
  it('empieza con un toque', () => {
    expect(toggleVoice(VOICE_IDLE, 'a', 1000)).toEqual({
      next: { recordingAgentId: 'a', recordingSince: 1000 },
      steps: [{ kind: 'tap', agentId: 'a' }]
    })
  })

  it('otro clic en el mismo para y envía', () => {
    const { next } = toggleVoice(VOICE_IDLE, 'a', 1000)
    expect(toggleVoice(next, 'a', 2000)).toEqual({ next: VOICE_IDLE, steps: [{ kind: 'tap', agentId: 'a' }] })
  })

  it('cambiar de agente: para el que graba, espera y empieza el nuevo', () => {
    const { next } = toggleVoice(VOICE_IDLE, 'a', 1000)
    expect(toggleVoice(next, 'b', 2000)).toEqual({
      next: { recordingAgentId: 'b', recordingSince: 2000 },
      steps: [
        { kind: 'tap', agentId: 'a' },
        { kind: 'wait', ms: VOICE_SWITCH_GAP_MS },
        { kind: 'tap', agentId: 'b' }
      ]
    })
  })
})

describe('settleVoice', () => {
  const recording = { recordingAgentId: 'a', recordingSince: 0 }
  it('sigue grabando si el agente vive y no han pasado 10 min', () => {
    expect(settleVoice(recording, new Set(['a']), VOICE_MAX_MS - 1)).toBe(recording)
    expect(settleVoice(VOICE_IDLE, new Set(), 0)).toBe(VOICE_IDLE)
  })

  it('a los 10 min o si el agente deja de estar vivo, a reposo', () => {
    expect(settleVoice(recording, new Set(['a']), VOICE_MAX_MS)).toEqual(VOICE_IDLE)
    expect(settleVoice(recording, new Set(['b']), 10)).toEqual(VOICE_IDLE)
  })
})

describe('voiceVia', () => {
  it('un agente de esta máquina graba en su terminal; uno de otra, con el dictado local', () => {
    expect(voiceVia('local|a', 'local')).toBe('pty')
    expect(voiceVia('torre|a', 'local')).toBe('dictation')
  })

  it('sin saber la máquina local o sin máquina en la clave, como siempre', () => {
    expect(voiceVia('torre|a', '')).toBe('pty')
    expect(voiceVia('a', 'local')).toBe('pty')
  })
})

describe('toggleVoice con el dictado local', () => {
  const via = (id: string): 'pty' | 'dictation' => (id.startsWith('torre|') ? 'dictation' : 'pty')

  it('un agente remoto empieza y para con el dictado local', () => {
    const { next, steps } = toggleVoice(VOICE_IDLE, 'torre|a', 1000, via)
    expect(steps).toEqual([{ kind: 'dictate', action: 'start', agentId: 'torre|a' }])
    expect(toggleVoice(next, 'torre|a', 2000, via)).toEqual({
      next: VOICE_IDLE,
      steps: [{ kind: 'dictate', action: 'stop', agentId: 'torre|a' }]
    })
  })

  it('cambiar de agente en cualquier combinación: para el que graba, espera y empieza el otro', () => {
    const cases: [string, string][] = [
      ['torre|a', 'torre|b'],
      ['torre|a', 'local|b'],
      ['local|a', 'torre|b']
    ]
    for (const [from, to] of cases) {
      const { next } = toggleVoice(VOICE_IDLE, from, 1000, via)
      const stop = via(from) === 'dictation' ? { kind: 'dictate', action: 'stop', agentId: from } : { kind: 'tap', agentId: from }
      const start = via(to) === 'dictation' ? { kind: 'dictate', action: 'start', agentId: to } : { kind: 'tap', agentId: to }
      expect(toggleVoice(next, to, 2000, via)).toEqual({
        next: { recordingAgentId: to, recordingSince: 2000 },
        steps: [stop, { kind: 'wait', ms: VOICE_SWITCH_GAP_MS }, start]
      })
    }
  })
})

describe('applyDictationStatus', () => {
  const status = (phase: DictationStatus['phase'], extra: Partial<DictationStatus> = {}): DictationStatus => ({
    phase,
    reason: null,
    error: null,
    message: null,
    ...extra
  })
  const armed = { ...DICTATION_TRACK_IDLE, armed: 'torre|a' }
  const recording = { ...DICTATION_TRACK_IDLE, recording: 'torre|a' }

  it('arrancando, sigue esperando hasta grabar (también con el `ready` justo antes)', () => {
    for (const phase of ['starting', 'ready', 'idle'] as const) {
      expect(applyDictationStatus(armed, status(phase))).toEqual({ track: armed, stopped: null, notice: null })
    }
    expect(applyDictationStatus(armed, status('ready', { error: 'no-text', message: 'viejo' })).notice).toBeNull()
    expect(applyDictationStatus(armed, status('recording'))).toEqual({ track: recording, stopped: null, notice: null })
  })

  it('al transcribir, el botón para y el texto irá a ese agente; el mismo estado dos veces no cambia nada', () => {
    const first = applyDictationStatus(recording, status('transcribing'))
    expect(first).toEqual({ track: { ...DICTATION_TRACK_IDLE, target: 'torre|a' }, stopped: 'torre|a', notice: null })
    expect(applyDictationStatus(first.track, status('transcribing'))).toEqual({ track: first.track, stopped: null, notice: null })
    expect(applyDictationStatus(recording, status('recording')).track).toBe(recording)
  })

  it('no disponible: a reposo con su mensaje (y sin aviso si nadie dictaba)', () => {
    const message = 'Inicia sesión en una cuenta de Claude para dictar.'
    expect(applyDictationStatus(armed, status('unavailable', { reason: 'not-logged-in', message }))).toEqual({
      track: DICTATION_TRACK_IDLE,
      stopped: 'torre|a',
      notice: message
    })
    expect(applyDictationStatus(DICTATION_TRACK_IDLE, status('unavailable', { message })).notice).toBeNull()
  })

  it('error tras transcribir o al grabar: aviso con su mensaje', () => {
    const target = { ...DICTATION_TRACK_IDLE, target: 'torre|a' }
    expect(applyDictationStatus(target, status('ready', { error: 'no-speech', message: 'No se entendió nada.' }))).toEqual({
      track: DICTATION_TRACK_IDLE,
      stopped: null,
      notice: 'No se entendió nada.'
    })
    // Sin error, el texto aún puede llegar: se sigue esperando.
    expect(applyDictationStatus(target, status('ready')).track).toBe(target)
    expect(applyDictationStatus(recording, status('ready', { error: 'microphone', message: 'Sin micro.' }))).toEqual({
      track: DICTATION_TRACK_IDLE,
      stopped: 'torre|a',
      notice: 'Sin micro.'
    })
  })

  it('cancelado (vuelve a `ready` sin error): a reposo sin aviso; la sesión se cae: a reposo con aviso', () => {
    expect(applyDictationStatus(recording, status('ready'))).toEqual({ track: DICTATION_TRACK_IDLE, stopped: 'torre|a', notice: null })
    const dropped = applyDictationStatus(recording, status('starting'))
    expect(dropped.stopped).toBe('torre|a')
    expect(dropped.notice).not.toBeNull()
  })

  it('pedir grabar mientras aún transcribe no se toma como una grabación', () => {
    expect(applyDictationStatus(armed, status('transcribing')).track).toBe(armed)
  })
})

describe('takeTranscript', () => {
  it('va al agente que se transcribía o, si el estado no llegó aún, al que grababa', () => {
    expect(takeTranscript({ ...DICTATION_TRACK_IDLE, target: 'torre|a' })).toEqual({ track: DICTATION_TRACK_IDLE, agentId: 'torre|a' })
    expect(takeTranscript({ ...DICTATION_TRACK_IDLE, recording: 'torre|b' })).toEqual({ track: DICTATION_TRACK_IDLE, agentId: 'torre|b' })
    expect(takeTranscript(DICTATION_TRACK_IDLE)).toEqual({ track: DICTATION_TRACK_IDLE, agentId: null })
  })
})
