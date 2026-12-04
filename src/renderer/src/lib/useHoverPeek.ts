import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export const PEEK_OPEN_DELAY_MS = 150
export const PEEK_CLOSE_DELAY_MS = 200

interface OpenPeek<K> {
  key: K
  /** Lo que lo abrió (fila, chip): cuenta como «dentro» y recibe el foco al cerrar con Esc. */
  trigger: HTMLElement
  /** Abierto con clic: no se cierra al sacar el ratón. */
  pinned: boolean
}

export interface HoverPeek<K> {
  open: OpenPeek<K> | null
  panelRef: React.RefObject<HTMLDivElement | null>
  /** El ratón entra en un disparador: abre (o cambia a) `key` tras el retardo. */
  hoverIn(key: K, trigger: HTMLElement): void
  /** El ratón sale del disparador o del panel: cierra tras el retardo (salvo fijado o `keepOpen`). */
  hoverOut(): void
  /** Foco con teclado en un disparador: abre ya. */
  focusIn(key: K, trigger: HTMLElement): void
  /** Abre ya; con `pin`, no se cierra al sacar el ratón. */
  show(key: K, trigger: HTMLElement, pin?: boolean): void
  hide(): void
  /** El ratón entra en el panel: anula el cierre pendiente. */
  cancelClose(): void
}

/**
 * Panel flotante que se abre al pasar el ratón con un retardo corto y se cierra con otro al salir, para
 * poder llevar el ratón del disparador al panel. Uno abierto a la vez por hook. Se cierra con Esc, con un
 * clic o un scroll fuera y al cambiar el tamaño de la ventana. `keepOpen(key)` lo deja abierto al sacar
 * el ratón (p. ej. mientras graba voz para ese agente). Las funciones son estables.
 */
export function useHoverPeek<K>({ keepOpen }: { keepOpen?: (key: K) => boolean } = {}): HoverPeek<K> {
  const [open, setOpen] = useState<OpenPeek<K> | null>(null)
  const openRef = useRef<OpenPeek<K> | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Clave que se abrirá cuando venza el retardo (para no reiniciarlo al moverse dentro de la fila). */
  const pendingKey = useRef<{ key: K } | null>(null)
  const keepOpenRef = useRef(keepOpen)
  /** Al devolver el foco con Esc no se vuelve a abrir. */
  const suppressFocus = useRef(false)

  useEffect(() => {
    keepOpenRef.current = keepOpen
  })

  const set = useCallback((next: OpenPeek<K> | null) => {
    openRef.current = next
    setOpen(next)
  }, [])

  const clearTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
    pendingKey.current = null
  }, [])

  const show = useCallback(
    (key: K, trigger: HTMLElement, pin = false) => {
      clearTimer()
      set({ key, trigger, pinned: pin })
    },
    [clearTimer, set]
  )

  const hide = useCallback(() => {
    clearTimer()
    set(null)
  }, [clearTimer, set])

  const hoverIn = useCallback(
    (key: K, trigger: HTMLElement) => {
      const current = openRef.current
      if (current && Object.is(current.key, key)) {
        clearTimer()
        return
      }
      if (pendingKey.current && Object.is(pendingKey.current.key, key)) return
      clearTimer()
      pendingKey.current = { key }
      timer.current = setTimeout(() => show(key, trigger), PEEK_OPEN_DELAY_MS)
    },
    [clearTimer, show]
  )

  const hoverOut = useCallback(() => {
    clearTimer()
    const current = openRef.current
    if (!current || current.pinned || keepOpenRef.current?.(current.key)) return
    timer.current = setTimeout(hide, PEEK_CLOSE_DELAY_MS)
  }, [clearTimer, hide])

  const focusIn = useCallback(
    (key: K, trigger: HTMLElement) => {
      if (suppressFocus.current) return
      show(key, trigger)
    },
    [show]
  )

  useEffect(() => clearTimer, [clearTimer])

  const isOpen = open !== null
  useEffect(() => {
    if (!isOpen) return
    const inside = (target: EventTarget | null): boolean =>
      target instanceof Node &&
      ((openRef.current?.trigger.contains(target) ?? false) || (panelRef.current?.contains(target) ?? false))
    const onMouseDown = (e: MouseEvent): void => {
      if (!inside(e.target)) hide()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      const trigger = openRef.current?.trigger
      const hadFocus = inside(document.activeElement)
      hide()
      if (trigger && hadFocus) {
        suppressFocus.current = true
        trigger.focus()
        suppressFocus.current = false
      }
    }
    const onScroll = (e: Event): void => {
      if (!inside(e.target)) hide()
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', hide)
    }
  }, [isOpen, hide])

  return useMemo(
    () => ({ open, panelRef, hoverIn, hoverOut, focusIn, show, hide, cancelClose: clearTimer }),
    [open, hoverIn, hoverOut, focusIn, show, hide, clearTimer]
  )
}
