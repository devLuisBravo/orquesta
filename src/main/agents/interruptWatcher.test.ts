import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveTranscript } from '../stats/transcriptUsage'
import { InterruptWatcher, parseInterruptLine } from './interruptWatcher'
import type { InterruptWatcherTimers } from './interruptWatcher'

const T0 = Date.parse('2026-12-07T10:00:00.000Z')
const at = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString()

const MARKER = '[Request interrupted by user]'
const TOOL_MARKER = '[Request interrupted by user for tool use]'

/** Entrada de interrupción como la escribe Claude Code hoy (bloque de texto), con lo que se pida encima. */
function interrupt(seconds: number, extra: Record<string, unknown> = {}, content: unknown = [{ type: 'text', text: MARKER }]): string {
  return `${JSON.stringify({
    parentUuid: 'p1',
    isSidechain: false,
    userType: 'external',
    type: 'user',
    message: { role: 'user', content },
    uuid: 'u1',
    timestamp: at(seconds),
    ...extra
  })}\n`
}

const assistant = (seconds: number): string =>
  `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hola' }] }, timestamp: at(seconds) })}\n`

/** Timers a mano: `fire` ejecuta el siguiente. */
function manualTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>()
  let n = 0
  const timers: InterruptWatcherTimers = {
    setTimeout: (fn, ms) => {
      const handle = ++n
      pending.set(handle, { fn, ms })
      return handle
    },
    clearTimeout: (handle) => {
      pending.delete(handle as number)
    }
  }
  const fire = (): void => {
    const next = [...pending][0]
    if (!next) throw new Error('No hay ningún timer pendiente')
    pending.delete(next[0])
    next[1].fn()
  }
  return { pending, timers, fire }
}

let dir = ''
let projects = ''
let transcript = ''

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orquesta-interrupt-'))
  projects = join(dir, '.claude', 'projects')
  await fs.mkdir(join(projects, 'C--dev-a'), { recursive: true })
  transcript = join(projects, 'C--dev-a', 'aaaaaaaa-2222-4333-8444-555555555555.jsonl')
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

function watcher() {
  let now = T0
  let interrupts = 0
  const t = manualTimers()
  const w = new InterruptWatcher({
    resolve: (path) => resolveTranscript(path, projects),
    onInterrupt: () => interrupts++,
    intervalMs: 2000,
    now: () => now,
    timers: t.timers
  })
  return {
    w,
    ...t,
    interrupts: () => interrupts,
    setNow: (seconds: number) => {
      now = T0 + seconds * 1000
    }
  }
}

describe('parseInterruptLine', () => {
  it('bloque de texto (lo de hoy) y string, con o sin «for tool use»', () => {
    expect(parseInterruptLine(interrupt(5))).toEqual({ at: T0 + 5000 })
    expect(parseInterruptLine(interrupt(5, {}, MARKER))).toEqual({ at: T0 + 5000 })
    expect(parseInterruptLine(interrupt(5, {}, [{ type: 'text', text: TOOL_MARKER }]))).toEqual({ at: T0 + 5000 })
    expect(parseInterruptLine(interrupt(5, {}, TOOL_MARKER))).toEqual({ at: T0 + 5000 })
    // Junto a otros bloques (p. ej. el resultado de la herramienta).
    expect(
      parseInterruptLine(interrupt(5, {}, [{ type: 'tool_result', tool_use_id: 't', content: 'x' }, { type: 'text', text: TOOL_MARKER }]))
    ).toEqual({ at: T0 + 5000 })
  })

  it('sin timestamp legible: at null', () => {
    expect(parseInterruptLine(interrupt(5, { timestamp: undefined }))).toEqual({ at: null })
    expect(parseInterruptLine(interrupt(5, { timestamp: 'ayer' }))).toEqual({ at: null })
  })

  it('no cuentan: subagentes, mensaje enviado al momento, otro rol o tipo, texto que solo lo menciona, JSON roto', () => {
    expect(parseInterruptLine(interrupt(5, { isSidechain: true, agentId: 'a1' }))).toBeNull()
    expect(parseInterruptLine(interrupt(5, { interruptedBySendNow: true }))).toBeNull()
    expect(parseInterruptLine(interrupt(5, { type: 'assistant' }))).toBeNull()
    expect(parseInterruptLine(interrupt(5, { message: { role: 'assistant', content: MARKER } }))).toBeNull()
    expect(parseInterruptLine(interrupt(5, {}, `¿Qué significa ${MARKER}?`))).toBeNull()
    expect(parseInterruptLine(interrupt(5, {}, [{ type: 'tool_result', content: MARKER }]))).toBeNull()
    expect(parseInterruptLine(interrupt(5).slice(0, 40))).toBeNull()
    expect(parseInterruptLine('null')).toBeNull()
  })
})

describe('InterruptWatcher', () => {
  it('la primera lectura solo fija el desplazamiento: las interrupciones viejas no cuentan', async () => {
    await fs.writeFile(transcript, assistant(-60) + interrupt(-30))
    const { w, interrupts } = watcher()
    w.setTranscript(transcript)
    w.start()
    await w.poll()
    await w.poll()
    expect(interrupts()).toBe(0)
    await fs.appendFile(transcript, assistant(3) + interrupt(5))
    await w.poll()
    expect(interrupts()).toBe(1)
    // Ya leída: no se repite.
    await w.poll()
    expect(interrupts()).toBe(1)
  })

  it('marcador en string (formato antiguo) también cuenta', async () => {
    await fs.writeFile(transcript, assistant(-60))
    const { w, interrupts } = watcher()
    w.setTranscript(transcript)
    w.start()
    await w.poll()
    await fs.appendFile(transcript, interrupt(5, {}, TOOL_MARKER))
    await w.poll()
    expect(interrupts()).toBe(1)
  })

  it('historia copiada con su fecha (escrita después de empezar) tampoco cuenta', async () => {
    await fs.writeFile(transcript, '')
    const { w, interrupts } = watcher()
    w.setTranscript(transcript)
    w.start()
    await w.poll()
    await fs.appendFile(transcript, interrupt(-3600) + assistant(-3500))
    await w.poll()
    expect(interrupts()).toBe(0)
  })

  it('línea partida entre dos lecturas', async () => {
    await fs.writeFile(transcript, assistant(-60))
    const { w, interrupts } = watcher()
    w.setTranscript(transcript)
    w.start()
    await w.poll()
    const line = interrupt(5)
    await fs.appendFile(transcript, line.slice(0, 50))
    await w.poll()
    expect(interrupts()).toBe(0)
    await fs.appendFile(transcript, line.slice(50))
    await w.poll()
    expect(interrupts()).toBe(1)
  })

  it('transcript que todavía no existe: lo que aparezca después cuenta', async () => {
    const { w, interrupts } = watcher()
    w.setTranscript(transcript)
    w.start()
    await w.poll()
    await w.poll()
    expect(interrupts()).toBe(0)
    await fs.writeFile(transcript, assistant(2) + interrupt(5))
    await w.poll()
    expect(interrupts()).toBe(1)
  })

  it('sin ruta todavía no lee; fuera de projects nunca', async () => {
    const outside = join(dir, 'fuera.jsonl')
    await fs.writeFile(outside, '')
    const { w, interrupts } = watcher()
    w.start()
    await w.poll()
    w.setTranscript(outside)
    await w.poll()
    await fs.appendFile(outside, interrupt(5))
    await w.poll()
    expect(interrupts()).toBe(0)
  })

  it('trabajo del principal después de la interrupción (prompt enviado ya): no cuenta', async () => {
    await fs.writeFile(transcript, '')
    const { w, interrupts, setNow } = watcher()
    w.setTranscript(transcript)
    w.start()
    await w.poll()
    await fs.appendFile(transcript, interrupt(5))
    setNow(6)
    w.noteWork()
    await w.poll()
    expect(interrupts()).toBe(0)
  })

  it('cada intervalo lee lo nuevo; al parar no quedan timers ni se lee', async () => {
    await fs.writeFile(transcript, '')
    const { w, interrupts, pending, fire } = watcher()
    w.setTranscript(transcript)
    w.start()
    expect(w.isActive).toBe(true)
    await w.poll()
    expect([...pending.values()].map((t) => t.ms)).toEqual([2000])
    await fs.appendFile(transcript, interrupt(5))
    fire()
    await w.poll()
    expect(interrupts()).toBe(1)
    expect(pending.size).toBe(1)

    w.stop()
    expect(w.isActive).toBe(false)
    expect(pending.size).toBe(0)
    await fs.appendFile(transcript, interrupt(8))
    await w.poll()
    expect(interrupts()).toBe(1)
    expect(pending.size).toBe(0)

    // Al volver a empezar se fija otra vez: lo escrito mientras estaba parada no cuenta.
    w.start()
    await w.poll()
    expect(interrupts()).toBe(1)
    expect(pending.size).toBe(1)
    w.stop()
  })

  it('parar con una lectura en curso: no avisa ni deja timer', async () => {
    await fs.writeFile(transcript, '')
    const { w, interrupts, pending, fire } = watcher()
    w.setTranscript(transcript)
    w.start()
    await w.poll()
    await fs.appendFile(transcript, interrupt(5))
    fire()
    w.stop()
    await w.poll()
    expect(interrupts()).toBe(0)
    expect(pending.size).toBe(0)
  })

  it('otro transcript (tras /clear): se vuelve a fijar en el nuevo', async () => {
    const next = join(projects, 'C--dev-a', 'bbbbbbbb-2222-4333-8444-555555555555.jsonl')
    await fs.writeFile(transcript, '')
    // Ya estaba al cambiar: no cuenta aunque su fecha sea posterior al inicio.
    await fs.writeFile(next, interrupt(3))
    const { w, interrupts } = watcher()
    w.setTranscript(transcript)
    w.start()
    await w.poll()
    w.setTranscript(next)
    await w.poll()
    expect(interrupts()).toBe(0)
    await fs.appendFile(next, interrupt(5))
    await w.poll()
    expect(interrupts()).toBe(1)
  })
})
