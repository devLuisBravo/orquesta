import type { AgentAlertKind } from '@shared/types'

// Sonidos sintetizados con Web Audio: sin archivos. Suaves y cortos (< 600 ms).

let context: AudioContext | null = null

/** AudioContext perezoso; si el navegador lo dejó suspendido, se reanuda. */
function getContext(): AudioContext | null {
  try {
    context ??= new AudioContext()
    if (context.state === 'suspended') void context.resume().catch(() => undefined)
    return context
  } catch {
    return null
  }
}

interface Note {
  freq: number
  /** Inicio relativo, en segundos. */
  at: number
  /** Duración total, en segundos. */
  duration: number
  /** Ganancia de pico (antes del volumen). */
  gain: number
  type?: OscillatorType
  /** Frecuencia final (glissando), opcional. */
  endFreq?: number
  /** Ataque, en segundos. */
  attack?: number
}

function playNotes(notes: Note[], volume: number): void {
  const ctx = getContext()
  if (!ctx || volume <= 0) return
  const master = ctx.createGain()
  // Tope bajo: incluso al 100 % suena por debajo de una notificación del sistema.
  master.gain.value = Math.min(1, Math.max(0, volume)) * 0.35
  master.connect(ctx.destination)

  const t0 = ctx.currentTime + 0.01
  let end = t0
  for (const note of notes) {
    const start = t0 + note.at
    const stop = start + note.duration
    const attack = note.attack ?? 0.012
    const osc = ctx.createOscillator()
    osc.type = note.type ?? 'sine'
    osc.frequency.setValueAtTime(note.freq, start)
    if (note.endFreq) osc.frequency.exponentialRampToValueAtTime(note.endFreq, stop)

    const env = ctx.createGain()
    env.gain.setValueAtTime(0.0001, start)
    env.gain.linearRampToValueAtTime(note.gain, start + attack)
    env.gain.exponentialRampToValueAtTime(0.0001, stop)

    osc.connect(env)
    env.connect(master)
    osc.start(start)
    osc.stop(stop + 0.02)
    osc.onended = () => {
      osc.disconnect()
      env.disconnect()
    }
    end = Math.max(end, stop)
  }
  setTimeout(() => master.disconnect(), Math.ceil((end - ctx.currentTime + 0.1) * 1000))
}

const SOUNDS: Record<AgentAlertKind, Note[]> = {
  // "Atención": dos notas ascendentes (mi5 → la5), ~400 ms.
  attention: [
    { freq: 659.25, at: 0, duration: 0.17, gain: 0.7 },
    { freq: 880, at: 0.14, duration: 0.26, gain: 0.7 }
  ],
  // "Hecho": campanita (sol5 con parciales que se apagan antes), ~550 ms.
  done: [
    { freq: 783.99, at: 0, duration: 0.55, gain: 0.6, attack: 0.004 },
    { freq: 1567.98, at: 0, duration: 0.3, gain: 0.18, attack: 0.004 },
    { freq: 2163.8, at: 0, duration: 0.16, gain: 0.08, attack: 0.004 }
  ],
  // "Error": tono grave y corto que cae un poco, ~300 ms.
  error: [{ freq: 233.08, endFreq: 185, at: 0, duration: 0.3, gain: 0.6, type: 'triangle' }]
}

export function playSound(kind: AgentAlertKind, volume: number): void {
  playNotes(SOUNDS[kind], volume)
}
