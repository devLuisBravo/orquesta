import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

interface PopoverProps {
  /** Contenido del botón que abre el popover. */
  trigger: React.ReactNode
  triggerTitle: string
  /** Nombre accesible del panel. */
  label: string
  /** Contenido; como función, recibe `close` para cerrar el panel desde dentro. */
  children: React.ReactNode | ((close: () => void) => React.ReactNode)
  /**
   * `below` (por defecto): debajo del botón, alineado a la derecha.
   * `left`: a la izquierda del botón, en una capa fija (no lo recorta un contenedor con scroll).
   */
  side?: 'below' | 'left'
  /** Sustituye las clases del botón. */
  triggerClassName?: string
  /** Sustituye ancho y relleno del panel (por defecto `w-72 p-3.5`). */
  panelClassName?: string
  /** Etiqueta accesible del botón si su contenido no basta. */
  triggerAriaLabel?: string
}

const PANEL_BASE = 'floating rounded-lg border border-line bg-panel text-fg'
const LEFT_PANEL_MAX_HEIGHT = 380
const MARGIN = 8

/** Botón con un panel desplegable. Se cierra con Esc o con un clic fuera. */
export function Popover({
  trigger,
  triggerTitle,
  label,
  children,
  side = 'below',
  triggerClassName,
  panelClassName = 'w-72 p-3.5',
  triggerAriaLabel
}: PopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const inside = (target: EventTarget | null): boolean =>
      target instanceof Node &&
      ((rootRef.current?.contains(target) ?? false) || (panelRef.current?.contains(target) ?? false))
    const onMouseDown = (e: MouseEvent): void => {
      if (!inside(e.target)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setOpen(false)
        buttonRef.current?.focus()
      }
    }
    // En la capa fija, un scroll fuera del panel la dejaría descolocada: se cierra.
    const onScroll = (e: Event): void => {
      if (side === 'left' && !inside(e.target)) setOpen(false)
    }
    const onResize = (): void => setOpen(false)
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, side])

  function toggle(): void {
    if (!open && side === 'left' && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect()
      const top = Math.max(MARGIN, Math.min(rect.top, window.innerHeight - LEFT_PANEL_MAX_HEIGHT - MARGIN))
      setPosition({ top, right: window.innerWidth - rect.left + MARGIN })
    }
    setOpen((v) => !v)
  }

  const close = (): void => setOpen(false)
  const content = typeof children === 'function' ? children(close) : children

  const panel =
    side === 'left' ? (
      position &&
      createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label={label}
          className={`fixed z-40 flex flex-col overflow-hidden ${PANEL_BASE} ${panelClassName}`}
          style={{ top: position.top, right: position.right, maxHeight: LEFT_PANEL_MAX_HEIGHT }}
        >
          {content}
        </div>,
        document.body
      )
    ) : (
      <div
        ref={panelRef}
        role="dialog"
        aria-label={label}
        className={`absolute top-full right-0 z-40 mt-1.5 ${PANEL_BASE} ${panelClassName}`}
      >
        {content}
      </div>
    )

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={triggerAriaLabel}
        onClick={toggle}
        className={
          triggerClassName ??
          `flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-hover hover:text-fg ${open ? 'edge-lit bg-hover text-fg' : ''}`
        }
        title={triggerTitle}
      >
        {trigger}
      </button>
      {open && panel}
    </div>
  )
}
