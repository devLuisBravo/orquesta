import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Tooltip } from './ui/Tooltip'

interface PopoverProps {
  /** Contenido del botón que abre el popover. */
  trigger: React.ReactNode
  /** Tooltip del botón (cerrado el panel): solo si el botón es un icono. */
  triggerTitle?: React.ReactNode
  /** Nombre accesible del panel. */
  label: string
  /** Contenido; como función, recibe `close` para cerrar el panel desde dentro. */
  children: React.ReactNode | ((close: () => void) => React.ReactNode)
  /**
   * `below` (por defecto): debajo del botón, alineado a la derecha.
   * `left` / `right`: a ese lado del botón, en una capa fija (no lo recorta un contenedor con scroll).
   */
  side?: 'below' | 'left' | 'right'
  /** Sustituye las clases del contenedor del botón (por defecto `relative`). */
  rootClassName?: string
  /** Sustituye las clases del botón. */
  triggerClassName?: string
  /** Sustituye ancho y relleno del panel (por defecto `w-72 p-3.5`). */
  panelClassName?: string
  /** Etiqueta accesible del botón si su contenido no basta. */
  triggerAriaLabel?: string
}

/** Cristal (flota encima de todo): el de los menús de `Select`. */
const PANEL_BASE = 'ui-glass rounded-menu text-[13px] leading-[18px] text-fg'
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
  triggerAriaLabel,
  rootClassName = 'relative'
}: PopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ top: number; left?: number; right?: number } | null>(null)
  const fixed = side !== 'below'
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
      if (side !== 'below' && !inside(e.target)) setOpen(false)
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
    if (!open && fixed && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect()
      const top = Math.max(MARGIN, Math.min(rect.top, window.innerHeight - LEFT_PANEL_MAX_HEIGHT - MARGIN))
      setPosition(
        side === 'left' ? { top, right: window.innerWidth - rect.left + MARGIN } : { top, left: rect.right + MARGIN }
      )
    }
    setOpen((v) => !v)
  }

  const close = (): void => setOpen(false)
  const content = typeof children === 'function' ? children(close) : children

  const panel =
    fixed ? (
      position &&
      createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label={label}
          className={`fixed z-40 flex flex-col overflow-hidden ${PANEL_BASE} ${panelClassName}`}
          style={{ top: position.top, left: position.left, right: position.right, maxHeight: LEFT_PANEL_MAX_HEIGHT }}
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
    <div ref={rootRef} className={rootClassName}>
      {/* El tooltip, solo con el panel cerrado: abierto, taparía el panel. A un lado, como el panel. */}
      <Tooltip content={open ? null : (triggerTitle ?? null)} side={side === 'below' ? 'bottom' : side}>
        <button
          ref={buttonRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={triggerAriaLabel}
          onClick={toggle}
          className={triggerClassName ?? `ui-btn ui-btn--text ${open ? 'bg-fill text-fg' : ''}`}
        >
          {trigger}
        </button>
      </Tooltip>
      {open && panel}
    </div>
  )
}
