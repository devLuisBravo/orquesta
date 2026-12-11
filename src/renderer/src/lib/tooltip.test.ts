import { describe, expect, it } from 'vitest'
import { placeTooltip } from './tooltip'

const viewport = { width: 1100, height: 700 }
const tip = { width: 200, height: 40 }

describe('placeTooltip', () => {
  it('debajo del ancla y centrado con ella', () => {
    const anchor = { top: 100, bottom: 120, left: 400, right: 440 }
    expect(placeTooltip(anchor, tip, viewport)).toEqual({ top: 126, left: 320, side: 'bottom' })
  })

  it('encima si se pide y cabe', () => {
    const anchor = { top: 100, bottom: 120, left: 400, right: 440 }
    expect(placeTooltip(anchor, tip, viewport, 'top')).toEqual({ top: 54, left: 320, side: 'top' })
  })

  it('pasa al lado contrario si no cabe en el pedido', () => {
    const low = { top: 670, bottom: 690, left: 400, right: 440 }
    expect(placeTooltip(low, tip, viewport, 'bottom')).toMatchObject({ top: 670 - 6 - 40, side: 'top' })
    const high = { top: 10, bottom: 30, left: 400, right: 440 }
    expect(placeTooltip(high, tip, viewport, 'top')).toMatchObject({ top: 36, side: 'bottom' })
  })

  it('no se sale por los lados: se arrima al margen', () => {
    const atLeft = { top: 100, bottom: 120, left: 0, right: 20 }
    expect(placeTooltip(atLeft, tip, viewport).left).toBe(8)
    const atRight = { top: 100, bottom: 120, left: 1080, right: 1100 }
    expect(placeTooltip(atRight, tip, viewport).left).toBe(1100 - 8 - 200)
  })

  it('sin sitio arriba ni abajo: en el lado con más sitio y dentro de la ventana', () => {
    const tall = { width: 200, height: 400 }
    const anchor = { top: 250, bottom: 450, left: 400, right: 440 }
    const placed = placeTooltip(anchor, tall, viewport, 'top')
    expect(placed.side).toBe('top')
    expect(placed.top).toBe(8)
    const lower = { top: 200, bottom: 280, left: 400, right: 440 }
    const below = placeTooltip(lower, tall, viewport, 'top')
    expect(below.side).toBe('bottom')
    expect(below.top + tall.height).toBeLessThanOrEqual(700 - 8)
  })

  it('a la derecha o a la izquierda, centrado en vertical; cambia de lado si no cabe', () => {
    const anchor = { top: 300, bottom: 320, left: 200, right: 360 }
    expect(placeTooltip(anchor, tip, viewport, 'right')).toEqual({ top: 290, left: 366, side: 'right' })
    const nearRight = { top: 300, bottom: 320, left: 900, right: 1000 }
    expect(placeTooltip(nearRight, tip, viewport, 'right')).toMatchObject({ left: 900 - 6 - 200, side: 'left' })
    const top = { top: 0, bottom: 10, left: 200, right: 360 }
    expect(placeTooltip(top, tip, viewport, 'left').top).toBe(8)
  })

  it('más ancho que la ventana: pegado al margen izquierdo', () => {
    const anchor = { top: 100, bottom: 120, left: 50, right: 90 }
    expect(placeTooltip(anchor, { width: 1200, height: 40 }, viewport).left).toBe(8)
  })
})
