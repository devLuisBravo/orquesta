// Tooltip propio (sustituye al `title=` nativo): sin animación ni retraso, con el ratón y con el teclado.
import { cloneElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { placeTooltip, type TooltipSide } from '@renderer/lib/tooltip'

/** Props del elemento que lleva el tooltip; las que ya tenga se conservan (los manejadores se encadenan). */
interface TriggerProps {
  ref?: React.Ref<HTMLElement>
  onMouseEnter?: React.MouseEventHandler<HTMLElement>
  onMouseLeave?: React.MouseEventHandler<HTMLElement>
  onMouseDown?: React.MouseEventHandler<HTMLElement>
  onFocus?: React.FocusEventHandler<HTMLElement>
  onBlur?: React.FocusEventHandler<HTMLElement>
  'aria-describedby'?: string
}

export interface TooltipProps {
  /** Lo que explica. Admite varias líneas (`\n`); vacío o null: sin tooltip, el hijo se pinta tal cual. */
  content: React.ReactNode
  /** Lado preferido del elemento (por defecto, debajo). Si no cabe, el contrario; nunca se sale de la ventana. */
  side?: TooltipSide
  /** Ancho máximo en px (por defecto 280): el texto largo parte en varias líneas. */
  maxWidth?: number
  /** Un clic en el elemento cierra el tooltip (por defecto). `false` lo deja abierto (el «?» de `HelpTip`). */
  closeOnClick?: boolean
  /**
   * Un solo elemento que pase sus props y su `ref` a un elemento del DOM (un `<button>`, un `<span>`…). Si está
   * deshabilitado no recibe ni el ratón ni el foco: envuélvelo en un `<span>`. Sin `title=`: saldrían los dos.
   */
  children: React.ReactElement<TriggerProps>
}

/** Solo un tooltip abierto a la vez: al abrirse uno, avisa y se cierran los demás. */
const openedBus = new EventTarget()

function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value)
  else if (ref) ref.current = value
}

/**
 * Envuelve un elemento y le pone un tooltip: aparece al pasar el ratón y al llegar con el teclado (foco visible),
 * y se cierra al salir, al perder el foco, con un clic o con Esc. Se pinta en un portal por encima de todo (también
 * de modales y popovers) y se recoloca para no salirse de la ventana. `role="tooltip"` y `aria-describedby`.
 *
 * ```tsx
 * <Tooltip content="Cerrar el panel. El agente sigue abierto.">
 *   <button type="button" aria-label="Cerrar panel">…</button>
 * </Tooltip>
 * ```
 */
export function Tooltip({
  content,
  side = 'bottom',
  maxWidth = 280,
  closeOnClick = true,
  children
}: TooltipProps): React.JSX.Element {
  const id = useId()
  // Abierto mientras el ratón está encima o el foco del teclado dentro, salvo que se haya cerrado (Esc, un clic u
  // otro tooltip) hasta la próxima entrada.
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [trigger, setTrigger] = useState<HTMLElement | null>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const childProps = children.props
  const childRef = childProps.ref
  const empty = content === null || content === undefined || content === false || content === ''
  const open = (hovered || focused) && !dismissed && !empty

  const triggerRef = useCallback(
    (node: HTMLElement | null) => {
      setTrigger(node)
      assignRef(childRef, node)
    },
    [childRef]
  )

  // Abierto: cierra los demás, y se cierra si se abre otro o con Esc (si el foco está en su elemento, Esc no sigue:
  // no cierra a la vez el diálogo de debajo; con el foco en otro sitio, p. ej. una terminal, sigue su camino).
  useEffect(() => {
    if (!open) return
    openedBus.dispatchEvent(new CustomEvent<string>('open', { detail: id }))
    const onOpened = (event: Event): void => {
      if ((event as CustomEvent<string>).detail !== id) setDismissed(true)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (trigger && event.target instanceof Node && trigger.contains(event.target)) {
        event.preventDefault()
        event.stopPropagation()
      }
      setDismissed(true)
    }
    openedBus.addEventListener('open', onOpened)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      openedBus.removeEventListener('open', onOpened)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, id, trigger])

  // Se mide ya pintado (invisible) y se coloca junto a su elemento; se recoloca si cambia de tamaño, con el scroll
  // de lo que lo contiene y al cambiar el tamaño de la ventana.
  useLayoutEffect(() => {
    if (!open || !trigger) return
    const tip = tipRef.current
    if (!tip) return
    const place = (): void => {
      if (!trigger.isConnected) return
      const next = placeTooltip(
        trigger.getBoundingClientRect(),
        { width: tip.offsetWidth, height: tip.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        side
      )
      setPosition((prev) => (prev && prev.top === next.top && prev.left === next.left ? prev : { top: next.top, left: next.left }))
    }
    const onScroll = (event: Event): void => {
      if (event.target instanceof Node && event.target.contains(trigger)) place()
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(tip)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [open, side, trigger])

  const describedBy = [childProps['aria-describedby'], open ? id : null].filter(Boolean).join(' ')
  const element = cloneElement(children, {
    ref: triggerRef,
    'aria-describedby': describedBy || undefined,
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => {
      childProps.onMouseEnter?.(event)
      setHovered(true)
      setDismissed(false)
    },
    onMouseLeave: (event: React.MouseEvent<HTMLElement>) => {
      childProps.onMouseLeave?.(event)
      setHovered(false)
    },
    onMouseDown: (event: React.MouseEvent<HTMLElement>) => {
      childProps.onMouseDown?.(event)
      if (closeOnClick) setDismissed(true)
    },
    onFocus: (event: React.FocusEvent<HTMLElement>) => {
      childProps.onFocus?.(event)
      // Solo con el foco del teclado: un clic también enfoca, y el foco que vuelve al cerrar un diálogo con el
      // ratón no debe abrirlo.
      if (event.target instanceof Element && event.target.matches(':focus-visible')) {
        setFocused(true)
        setDismissed(false)
      }
    },
    onBlur: (event: React.FocusEvent<HTMLElement>) => {
      childProps.onBlur?.(event)
      setFocused(false)
    }
  })

  return (
    <>
      {element}
      {open &&
        createPortal(
          <div
            ref={tipRef}
            id={id}
            role="tooltip"
            className="tooltip pointer-events-none fixed z-[100] px-2.5 py-1.5 text-[12px] leading-[1.45] whitespace-pre-line [overflow-wrap:anywhere]"
            style={{
              top: position?.top ?? 0,
              left: position?.left ?? 0,
              maxWidth: `min(${maxWidth}px, calc(100vw - 16px))`,
              visibility: position ? 'visible' : 'hidden'
            }}
          >
            {content}
          </div>,
          document.body
        )}
    </>
  )
}

/** Icono «?» de `HelpTip`: 18 px, redondo y discreto, con la cifra a 12 px. */
const HELP_TIP_CLASS =
  'inline-flex size-[18px] shrink-0 cursor-help items-center justify-center rounded-full bg-fill text-[12px] leading-none font-semibold text-muted hover:bg-fill-hover hover:text-fg'

/**
 * «?» pequeño con una explicación en tooltip (ratón, foco con Tab y Esc para cerrarlo). Para la ayuda que no hace
 * falta ver siempre: junto a una etiqueta o un título.
 *
 * ```tsx
 * <span className="flex items-center gap-1.5">
 *   Arrancar con el sistema
 *   <HelpTip label="Más información: Arrancar con el sistema">Al iniciar sesión, Orquesta arranca…</HelpTip>
 * </span>
 * ```
 */
export function HelpTip({
  children,
  label = 'Más información',
  side,
  maxWidth,
  className = ''
}: {
  /** La explicación (texto o contenido; admite `\n`). */
  children: React.ReactNode
  /** Nombre accesible del botón «?». */
  label?: string
  side?: TooltipSide
  maxWidth?: number
  className?: string
}): React.JSX.Element {
  return (
    <Tooltip content={children} side={side} maxWidth={maxWidth} closeOnClick={false}>
      <button type="button" aria-label={label} className={`${HELP_TIP_CLASS} ${className}`}>
        ?
      </button>
    </Tooltip>
  )
}
