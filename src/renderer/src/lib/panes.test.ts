import { describe, expect, it } from 'vitest'
import {
  closePane,
  EMPTY_LAYOUT,
  focusPane,
  gridShape,
  MAX_PANES,
  openBeside,
  paneRects,
  prunePanes,
  showInFocused,
  toggleMaximize,
  type Pane,
  type PaneLayout
} from './panes'

const a = (id: string): Pane => ({ kind: 'agent', id })
const s = (id: string): Pane => ({ kind: 'server', id })

function layout(ids: string[], focused = 0, maximized: number | null = null): PaneLayout {
  return { panes: ids.map(a), focused, maximized }
}

describe('showInFocused', () => {
  it('crea el primer panel', () => {
    expect(showInFocused(EMPTY_LAYOUT, a('1'))).toEqual(layout(['1']))
  })

  it('sustituye al panel con foco', () => {
    expect(showInFocused(layout(['1', '2'], 1), a('3'))).toEqual(layout(['1', '3'], 1))
  })

  it('si ya está en un panel, solo le da el foco', () => {
    expect(showInFocused(layout(['1', '2'], 0), a('2'))).toEqual(layout(['1', '2'], 1))
  })

  it('agente y servidor con el mismo id son paneles distintos', () => {
    expect(showInFocused(layout(['x']), s('x')).panes).toEqual([s('x')])
  })

  it('con un panel maximizado, lo maximizado sigue al foco', () => {
    expect(showInFocused(layout(['1', '2'], 0, 0), a('2'))).toEqual(layout(['1', '2'], 1, 1))
  })
})

describe('openBeside', () => {
  it('abre un panel nuevo después del que tiene el foco', () => {
    expect(openBeside(layout(['1', '2'], 0), a('3'))).toEqual(layout(['1', '3', '2'], 1))
  })

  it('en vacío, crea el primero', () => {
    expect(openBeside(EMPTY_LAYOUT, a('1'))).toEqual(layout(['1']))
  })

  it('no duplica: si ya está, le da el foco', () => {
    expect(openBeside(layout(['1', '2'], 0), a('2'))).toEqual(layout(['1', '2'], 1))
  })

  it(`con ${MAX_PANES} abiertos, sustituye al que tiene el foco`, () => {
    const full = layout(['1', '2', '3', '4', '5', '6'], 2)
    expect(openBeside(full, a('7'))).toEqual(layout(['1', '2', '7', '4', '5', '6'], 2))
  })

  it('quita el maximizado', () => {
    expect(openBeside(layout(['1'], 0, 0), a('2')).maximized).toBeNull()
  })
})

describe('closePane', () => {
  it('ajusta el foco si cierra uno anterior', () => {
    expect(closePane(layout(['1', '2', '3'], 2), 0)).toEqual(layout(['2', '3'], 1))
  })

  it('al cerrar el que tiene el foco, pasa al siguiente (o al último)', () => {
    expect(closePane(layout(['1', '2', '3'], 1), 1)).toEqual(layout(['1', '3'], 1))
    expect(closePane(layout(['1', '2', '3'], 2), 2)).toEqual(layout(['1', '2'], 1))
  })

  it('el último panel deja la rejilla vacía', () => {
    expect(closePane(layout(['1']), 0)).toEqual(EMPTY_LAYOUT)
  })

  it('cerrar el maximizado restaura la rejilla', () => {
    expect(closePane(layout(['1', '2'], 1, 1), 1).maximized).toBeNull()
  })

  it('índice fuera de rango: nada', () => {
    const l = layout(['1'])
    expect(closePane(l, 3)).toBe(l)
  })
})

describe('focusPane y toggleMaximize', () => {
  it('da el foco', () => {
    expect(focusPane(layout(['1', '2']), 1).focused).toBe(1)
  })

  it('maximiza y restaura', () => {
    const max = toggleMaximize(layout(['1', '2']), 1)
    expect(max).toEqual(layout(['1', '2'], 1, 1))
    expect(toggleMaximize(max, 1)).toEqual(layout(['1', '2'], 1, null))
  })
})

describe('prunePanes', () => {
  it('quita los paneles de lo que ya no existe', () => {
    expect(prunePanes(layout(['1', '2', '3'], 2), (p) => p.id !== '2')).toEqual(layout(['1', '3'], 1))
  })

  it('sin cambios, el mismo objeto', () => {
    const l = layout(['1'])
    expect(prunePanes(l, () => true)).toBe(l)
  })
})

describe('rejilla', () => {
  it('distribución según el número de paneles', () => {
    expect(gridShape(1)).toEqual({ cols: 1, rows: 1 })
    expect(gridShape(2)).toEqual({ cols: 2, rows: 1 })
    expect(gridShape(3)).toEqual({ cols: 3, rows: 1 })
    expect(gridShape(4)).toEqual({ cols: 2, rows: 2 })
    expect(gridShape(5)).toEqual({ cols: 3, rows: 2 })
    expect(gridShape(6)).toEqual({ cols: 3, rows: 2 })
  })

  it('rectángulos de 2×2', () => {
    expect(paneRects(4, null)).toEqual([
      { left: 0, top: 0, width: 0.5, height: 0.5 },
      { left: 0.5, top: 0, width: 0.5, height: 0.5 },
      { left: 0, top: 0.5, width: 0.5, height: 0.5 },
      { left: 0.5, top: 0.5, width: 0.5, height: 0.5 }
    ])
  })

  it('con uno maximizado, solo ese y ocupa todo', () => {
    expect(paneRects(3, 1)).toEqual([null, { left: 0, top: 0, width: 1, height: 1 }, null])
  })
})
