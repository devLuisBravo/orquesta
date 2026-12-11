// Tooltip propio (`components/ui/Tooltip.tsx`): dónde se pinta respecto a su ancla sin salirse de la ventana.
import type { Rect, Size } from './peek'

/** Lado del ancla donde se pinta el tooltip. */
export type TooltipSide = 'top' | 'bottom' | 'left' | 'right'

/** Separación entre el ancla y el tooltip. */
export const TOOLTIP_GAP = 6
/** Distancia mínima a los bordes de la ventana. */
export const TOOLTIP_MARGIN = 8

const OPPOSITE: Record<TooltipSide, TooltipSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }

/** `value` dentro de [min, max]; si no cabe (max < min), en `min`. */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

/**
 * Posición fija (`top`/`left` en px de la ventana) del tooltip junto a su ancla: en el lado pedido si cabe; si no, en
 * el contrario; si no cabe en ninguno, en el que tiene más sitio. Centrado con el ancla en el otro eje y siempre
 * dentro de la ventana, a `margin` de sus bordes. Devuelve también el lado elegido.
 */
export function placeTooltip(
  anchor: Rect,
  tip: Size,
  viewport: Size,
  side: TooltipSide = 'bottom',
  gap = TOOLTIP_GAP,
  margin = TOOLTIP_MARGIN
): { top: number; left: number; side: TooltipSide } {
  const vertical = side === 'top' || side === 'bottom'
  const size = vertical ? tip.height : tip.width
  const limit = vertical ? viewport.height : viewport.width
  /** Inicio del tooltip en el eje del lado (su `top` o su `left`). */
  const start = (s: TooltipSide): number => {
    switch (s) {
      case 'top':
        return anchor.top - gap - tip.height
      case 'bottom':
        return anchor.bottom + gap
      case 'left':
        return anchor.left - gap - tip.width
      case 'right':
        return anchor.right + gap
    }
  }
  /** Sitio libre a ese lado del ancla. */
  const room = (s: TooltipSide): number => {
    switch (s) {
      case 'top':
        return anchor.top - gap - margin
      case 'bottom':
        return limit - margin - anchor.bottom - gap
      case 'left':
        return anchor.left - gap - margin
      case 'right':
        return limit - margin - anchor.right - gap
    }
  }
  const other = OPPOSITE[side]
  const chosen = room(side) >= size ? side : room(other) >= size ? other : room(side) >= room(other) ? side : other
  const main = clamp(start(chosen), margin, limit - margin - size)

  if (vertical) {
    const center = (anchor.left + anchor.right) / 2
    const left = clamp(center - tip.width / 2, margin, viewport.width - margin - tip.width)
    return { top: Math.round(main), left: Math.round(left), side: chosen }
  }
  const center = (anchor.top + anchor.bottom) / 2
  const top = clamp(center - tip.height / 2, margin, viewport.height - margin - tip.height)
  return { top: Math.round(top), left: Math.round(main), side: chosen }
}
