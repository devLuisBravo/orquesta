import { useEffect, useEffectEvent, type RefObject } from 'react'

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'

/** Elementos a los que llega Tab dentro de `root`: habilitados y visibles. */
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.matches(':disabled') && el.tabIndex >= 0 && el.getClientRects().length > 0
  )
}

/** Tab / Mayús+Tab sin salir de `root`. */
function cycle(root: HTMLElement, event: { shiftKey: boolean; preventDefault(): void }): void {
  const items = focusables(root)
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement
  const inside = active instanceof Node && root.contains(active) && active !== root
  if (!first || !last) {
    event.preventDefault()
    root.focus()
  } else if (event.shiftKey && (active === first || !inside)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (active === last || !inside)) {
    event.preventDefault()
    first.focus()
  }
}

/**
 * Foco de un diálogo modal (que necesita `tabIndex={-1}`): al montarse lo lleva al diálogo y al desmontarse
 * lo devuelve a donde estaba; Tab y Mayús+Tab no salen de él y Esc llama a `onEscape`. Devuelve el
 * `onKeyDown` del diálogo. Si el foco se pierde (un botón que se deshabilita al pulsarlo lo manda a
 * `<body>`), Esc y Tab siguen funcionando.
 */
export function useDialogFocus(
  ref: RefObject<HTMLElement | null>,
  onEscape: () => void
): (event: React.KeyboardEvent) => void {
  const escapeLost = useEffectEvent(onEscape)

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    ref.current?.focus({ preventScroll: true })
    const onLostKey = (event: KeyboardEvent): void => {
      const root = ref.current
      if (!root || (document.activeElement !== null && document.activeElement !== document.body)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        escapeLost()
      } else if (event.key === 'Tab') {
        cycle(root, event)
      }
    }
    document.addEventListener('keydown', onLostKey)
    return () => {
      document.removeEventListener('keydown', onLostKey)
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [ref])

  return (event) => {
    const root = ref.current
    if (!root) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onEscape()
    } else if (event.key === 'Tab') {
      cycle(root, event)
    }
  }
}
