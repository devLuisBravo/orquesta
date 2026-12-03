import { describe, expect, it } from 'vitest'
import {
  settleVoice,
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
