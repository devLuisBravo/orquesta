import { describe, expect, it } from 'vitest'
import { EMPTY_LAYOUT, MAX_PANES, type Pane, type PaneLayout } from './panes'
import { mergeMemory, parseSavedUi, restorePosition, toSavedLayout, visibleLayout } from './uiMemory'

const a = (id: string): Pane => ({ kind: 'agent', id })
const s = (id: string): Pane => ({ kind: 'server', id })

function layout(panes: Pane[], focused = 0, maximized: number | null = null): PaneLayout {
  return { panes, focused, maximized }
}

describe('parseSavedUi', () => {
  it('ignora lo que no es JSON válido o no tiene forma', () => {
    expect(parseSavedUi(null)).toBeNull()
    expect(parseSavedUi('{no')).toBeNull()
    expect(parseSavedUi('[1,2]')).toBeNull()
    expect(parseSavedUi('"x"')).toBeNull()
  })

  it('lee lo guardado y descarta lo inválido por partes', () => {
    const raw = JSON.stringify({
      selectedProjectPath: 'C:\\repos\\a',
      rightTab: 'server',
      centerMode: 'agents',
      layouts: {
        ok: { panes: [a('1'), s('2'), a('1')], focused: 1, maximized: 7 },
        bad: { panes: [{ kind: 'x', id: '1' }] },
        empty: { panes: [] }
      },
      projectUsedAt: { 'c:/repos/a': 1700000000000, 'c:/repos/b': -3, 'c:/repos/c': 'x' }
    })
    expect(parseSavedUi(raw)).toEqual({
      selectedProjectPath: 'C:\\repos\\a',
      rightTab: 'server',
      centerMode: 'agents',
      layouts: { ok: { panes: [a('1'), s('2')], focused: 1, maximized: null } },
      projectUsedAt: { 'c:/repos/a': 1700000000000 }
    })
  })

  it('pone valores por defecto si faltan', () => {
    expect(parseSavedUi('{"rightTab":"otra","centerMode":"kanban"}')).toEqual({
      selectedProjectPath: null,
      rightTab: 'agents',
      centerMode: 'terminals',
      layouts: {},
      projectUsedAt: {}
    })
  })
})

describe('mergeMemory', () => {
  it('conserva los reservados en su sitio', () => {
    const memory = [a('1'), a('2'), a('3')]
    expect(mergeMemory([a('1'), a('3')], memory, () => true)).toBe(memory)
  })

  it('quita los que ya no se reservan y añade los nuevos visibles', () => {
    const memory = [a('1'), a('2'), a('3')]
    const keep = (p: Pane): boolean => p.id !== '3'
    expect(mergeMemory([a('1'), a('4')], memory, keep)).toEqual([a('1'), a('2'), a('4')])
  })

  it('un reservado sin nada delante va el primero', () => {
    expect(mergeMemory([a('2')], [a('1'), a('2')], () => true)).toEqual([a('1'), a('2')])
  })
})

describe('toSavedLayout y visibleLayout', () => {
  it('guarda el orden completo y recupera solo lo que existe, con su foco', () => {
    const saved = toSavedLayout(layout([a('1'), a('3')], 1), [a('1'), a('2'), a('3')])
    expect(saved).toEqual({ panes: [a('1'), a('2'), a('3')], focused: 2, maximized: null })
    const alive = new Set(['1', '3'])
    expect(visibleLayout(saved!, (p) => alive.has(p.id))).toEqual(layout([a('1'), a('3')], 1))
  })

  it('el foco en un reservado vuelve al primero', () => {
    const saved = { panes: [a('1'), a('2')], focused: 1, maximized: 1 }
    expect(visibleLayout(saved, (p) => p.id === '1')).toEqual(layout([a('1')], 0, null))
  })

  it('sin paneles no guarda nada', () => {
    expect(toSavedLayout(EMPTY_LAYOUT, [])).toBeNull()
  })
})

describe('restorePosition', () => {
  const memory = [a('1'), a('2'), s('x'), a('3')]

  it('vuelve a su sitio', () => {
    expect(restorePosition(layout([a('1'), s('x'), a('3')], 2), memory, a('2'))).toEqual(
      layout([a('1'), a('2'), s('x'), a('3')], 1)
    )
  })

  it('al principio si lo de delante no se ve', () => {
    expect(restorePosition(layout([a('3')]), memory, a('2'))).toEqual(layout([a('2'), a('3')], 0))
  })

  it('sin sitio guardado, al lado del foco', () => {
    expect(restorePosition(layout([a('1'), a('3')], 0), memory, a('9'))).toEqual(layout([a('1'), a('9'), a('3')], 1))
  })

  it('si ya está, solo le da el foco', () => {
    expect(restorePosition(layout([a('1'), a('2')], 0), memory, a('2'))).toEqual(layout([a('1'), a('2')], 1))
  })

  it('con el máximo de paneles, sustituye al del foco', () => {
    const full = layout(Array.from({ length: MAX_PANES }, (_, i) => a(`f${i}`)), 2)
    const next = restorePosition(full, [a('2'), ...full.panes], a('2'))
    expect(next.panes[2]).toEqual(a('2'))
    expect(next.panes).toHaveLength(MAX_PANES)
  })
})
