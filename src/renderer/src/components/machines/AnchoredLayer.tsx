// Capa anclada a un elemento (el «⋯» de una máquina, el selector de icono): en un portal por encima de todo, sin
// animación, dentro de la ventana. Se cierra con Esc y con un clic fuera, y devuelve el foco.
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

/** Separación con el ancla y distancia mínima a los bordes de la ventana. */
const GAP = 4
const MARGIN = 8

/**
 * Posición fija de la capa: debajo del ancla (o encima si no cabe), alineada por su inicio (`start`) o por su final
 * (`end`), y siempre dentro de la ventana.
 */
export function placeLayer(
  anchor: { top: number; bottom: number; left: number; right: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  align: 'start' | 'end'
): { top: number; left: number } {
  const below = anchor.bottom + GAP
  const above = anchor.top - GAP - size.height
  const top =
    below + size.height <= viewport.height - MARGIN || above < MARGIN
      ? Math.min(below, Math.max(MARGIN, viewport.height - MARGIN - size.height))
      : above
  const wanted = align === 'start' ? anchor.left : anchor.right - size.width
  const left = Math.max(MARGIN, Math.min(wanted, viewport.width - MARGIN - size.width))
  return { top: Math.round(top), left: Math.round(left) }
}

/** Elementos a los que llega Tab dentro de la capa. */
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex]:not([tabindex="-1"])')
  ).filter((el) => !el.matches(':disabled') && el.tabIndex >= 0 && el.getClientRects().length > 0)
}

/**
 * La capa: `role` `dialog` (Tab da la vuelta dentro) o `menu` (Tab la cierra y sigue). Al abrirse, el foco va a
 * `initialFocus` (un selector dentro de la capa) o al primer elemento; al cerrarse, a `returnFocus` (por defecto, el
 * ancla). Las teclas no siguen hasta el diálogo de debajo (su Esc lo cerraría).
 */
export function AnchoredLayer({
  anchor,
  role,
  label,
  align = 'start',
  initialFocus,
  returnFocus,
  className = '',
  onClose,
  onKeyDown,
  children
}: {
  anchor: HTMLElement
  role: 'dialog' | 'menu'
  label: string
  align?: 'start' | 'end'
  initialFocus?: string
  returnFocus?: HTMLElement | null
  className?: string
  onClose(): void
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void
  children: React.ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const close = useEffectEvent(() => onClose())

  // Se coloca en el DOM directamente, antes de pintar: así ya es visible cuando el foco entra (en una capa oculta
  // no entraría y Esc acabaría en el modal de debajo).
  useLayoutEffect(() => {
    const layer = ref.current
    if (!layer) return
    const place = (): void => {
      if (!anchor.isConnected) return
      const next = placeLayer(
        anchor.getBoundingClientRect(),
        { width: layer.offsetWidth, height: layer.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        align
      )
      layer.style.top = `${next.top}px`
      layer.style.left = `${next.left}px`
      layer.style.visibility = 'visible'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(layer)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [anchor, align])

  // Foco al abrir (solo entonces) y, al cerrar, de vuelta a quien la abrió.
  const focusOnOpen = useRef({ initialFocus, back: returnFocus ?? anchor })
  useEffect(() => {
    const layer = ref.current
    const { initialFocus: selector, back } = focusOnOpen.current
    const target = (selector ? layer?.querySelector<HTMLElement>(selector) : null) ?? (layer && focusables(layer)[0])
    target?.focus({ preventScroll: true })
    return () => {
      // Si la acción elegida ya llevó el foco a otro sitio (p. ej. el campo de renombrar), se queda allí.
      const active = document.activeElement
      const lost = active === null || active === document.body || (layer?.contains(active) ?? false)
      if (lost && back.isConnected) back.focus({ preventScroll: true })
    }
  }, [])

  // Un clic fuera (que no sea en el ancla: su propio clic la cierra) la cierra.
  useEffect(() => {
    const onMouseDown = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (ref.current?.contains(target) || anchor.contains(target)) return
      close()
    }
    document.addEventListener('mousedown', onMouseDown, true)
    return () => document.removeEventListener('mousedown', onMouseDown, true)
  }, [anchor])

  return createPortal(
    <div
      ref={ref}
      role={role}
      aria-label={label}
      tabIndex={-1}
      className={`floating fixed z-[70] rounded-lg border border-line bg-panel text-fg outline-none ${className}`}
      style={{ top: 0, left: 0, visibility: 'hidden' }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        } else if (event.key === 'Tab') {
          const layer = ref.current
          if (role === 'menu' || !layer) {
            onClose()
          } else {
            const items = focusables(layer)
            const index = items.indexOf(document.activeElement as HTMLElement)
            const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length
            event.preventDefault()
            items[next]?.focus()
          }
        }
        // Nada sigue hasta el modal de ajustes (Esc lo cerraría; Tab lo llevaría a su primer control).
        event.stopPropagation()
      }}
    >
      {children}
    </div>,
    document.body
  )
}
