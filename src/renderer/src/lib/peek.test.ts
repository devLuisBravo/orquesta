import { describe, expect, it } from 'vitest'
import { PEEK_PREVIEW_CHARS, peekBody, peekStatusText, placePeek } from './peek'

const viewport = { width: 1200, height: 800 }
const panel = { width: 360, height: 200 }

describe('placePeek', () => {
  it('a la derecha del ancla, alineado con su borde de arriba', () => {
    const anchor = { top: 300, bottom: 324, left: 10, right: 250 }
    expect(placePeek(anchor, panel, viewport, 'right')).toEqual({ top: 300, left: 258 })
  })

  it('a la izquierda si se pide y cabe', () => {
    const anchor = { top: 100, bottom: 300, left: 900, right: 1190 }
    expect(placePeek(anchor, panel, viewport, 'left')).toEqual({ top: 100, left: 532 })
  })

  it('cambia de lado si no cabe en el pedido', () => {
    const right = { top: 100, bottom: 124, left: 900, right: 1000 }
    expect(placePeek(right, panel, viewport, 'right').left).toBe(900 - 8 - 360)
    const left = { top: 100, bottom: 124, left: 100, right: 200 }
    expect(placePeek(left, panel, viewport, 'left').left).toBe(208)
  })

  it('sube si no cabe por abajo, sin pasar del margen de arriba', () => {
    const anchor = { top: 760, bottom: 784, left: 10, right: 250 }
    expect(placePeek(anchor, panel, viewport, 'right').top).toBe(800 - 8 - 200)
    const tall = { width: 360, height: 900 }
    expect(placePeek(anchor, tall, viewport, 'right').top).toBe(8)
  })

  it('dentro de la ventana aunque no quepa en ningún lado', () => {
    const narrow = { width: 400, height: 800 }
    const anchor = { top: 10, bottom: 34, left: 50, right: 350 }
    expect(placePeek(anchor, panel, narrow, 'right').left).toBe(400 - 8 - 360)
  })
})

const base = {
  status: 'running' as const,
  activity: 'done' as const,
  summary: null,
  lastMessage: null,
  waiting: null
}

describe('peekBody', () => {
  it('terminado con resumen: el resumen y el mensaje completo aparte', () => {
    const body = peekBody('done', { ...base, summary: 'Arreglado el build', lastMessage: '## Hecho\nTodo bien' })
    expect(body).toEqual({
      kind: 'summary',
      text: 'Arreglado el build',
      fullMessage: '## Hecho\nTodo bien',
      includesSummary: false
    })
  })

  it('resumen que es el principio del mensaje: lo dice, para no repetirlo al desplegar', () => {
    const body = peekBody('done', {
      ...base,
      summary: 'Arreglado el build.',
      lastMessage: '**Arreglado** el build.\n\nCambié la config de vite y los tests pasan.'
    })
    expect(body).toMatchObject({ kind: 'summary', includesSummary: true })
  })

  it('mensaje igual al resumen: sin «Ver mensaje completo»', () => {
    const body = peekBody('done', { ...base, summary: 'Arreglado el build.', lastMessage: '  Arreglado   el build.\n' })
    expect(body).toEqual({ kind: 'summary', text: 'Arreglado el build.', fullMessage: null, includesSummary: false })
  })

  it('con resumen, también visto o esperando: el resumen, no el mensaje entero', () => {
    for (const state of ['seen', 'waiting'] as const) {
      const body = peekBody(state, { ...base, summary: 'Arreglado el build', lastMessage: '## Hecho\nTodo bien' })
      expect(body).toMatchObject({ kind: 'summary', text: 'Arreglado el build' })
    }
  })

  it('sin resumen: el último mensaje recortado y si hay más', () => {
    const short = peekBody('needs-input', { ...base, activity: 'needs-input', lastMessage: '¿Sigo con **esto**?' })
    expect(short).toEqual({ kind: 'message', preview: '¿Sigo con esto?', full: '¿Sigo con **esto**?', long: false })
    const longText = 'palabra '.repeat(80)
    const long = peekBody('working', { ...base, activity: 'working', lastMessage: longText })
    expect(long.kind).toBe('message')
    if (long.kind === 'message') {
      expect(long.long).toBe(true)
      expect(long.preview.length).toBeLessThanOrEqual(PEEK_PREVIEW_CHARS + 1)
      expect(long.preview.endsWith('…')).toBe(true)
    }
  })

  it('sin nada que leer: la línea del estado', () => {
    expect(peekBody('working', { ...base, activity: 'working', lastMessage: '  ' })).toEqual({
      kind: 'status',
      text: 'Trabajando…'
    })
  })
})

describe('peekStatusText', () => {
  it('dice a qué espera', () => {
    const tasks = [
      { type: 'subagent', description: null },
      { type: 'subagent', description: null }
    ]
    expect(peekStatusText('waiting', { tasks, crons: 0, goal: false })).toBe('Esperando a 2 subagentes')
    expect(peekStatusText('waiting', { tasks: [], crons: 1, goal: true })).toBe(
      'Esperando a una tarea programada, su objetivo'
    )
    expect(peekStatusText('waiting', null)).toBe('Esperando…')
  })

  it('una línea para cada estado', () => {
    expect(peekStatusText('needs-input')).toMatch(/Te necesita/)
    expect(peekStatusText('seen')).toBe('Terminó sin dejar mensaje')
    expect(peekStatusText('failed')).toBe('Terminó con un error')
    expect(peekStatusText('idle')).toBe('Esperando un encargo')
  })
})
