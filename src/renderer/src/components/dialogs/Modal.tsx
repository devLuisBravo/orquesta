import { useEffect, useRef, useState } from 'react'
import { OneLine } from '../ui/OneLine'
import { HelpTip } from '../ui/Tooltip'

interface ModalProps {
  title: string
  /** Una línea bajo el título (si no cabe, entera en un tooltip). */
  subtitle?: React.ReactNode
  /** Explicación del diálogo, en un «?» junto al título. */
  tip?: React.ReactNode
  onClose(): void
  children: React.ReactNode
  width?: string
}

/** El elemento con el foco, si es uno de la página (no `<body>`). */
function focusedElement(): HTMLElement | null {
  const active = document.activeElement
  return active instanceof HTMLElement && active !== document.body ? active : null
}

/**
 * Capa modal: Esc cierra, clic fuera cierra. El foco inicial lo decide el contenido (`autoFocus`); si no lo pide
 * nadie, va al propio diálogo, para que Esc llegue aquí. Al cerrarse, el foco vuelve a donde estaba. Esc dentro de
 * un tooltip lo cierra a él y no al diálogo (el tooltip lo detiene antes). Cabe siempre en la ventana: a 12 % del
 * alto si hay sitio; si no, sube, y si aun así no cabe, su cuerpo (`modalBody`) se desplaza y el pie con los botones
 * queda a la vista. El contenido va como cuerpo y pie seguidos, o dentro de un `<form className={modalForm}>`.
 */
export function Modal({ title, subtitle, tip, onClose, children, width = 'w-[460px]' }: ModalProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  // Lo que tenía el foco al abrir: se lee al pintar, antes de que un `autoFocus` del contenido lo mueva.
  const [opener] = useState(focusedElement)

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true })
    return () => {
      // Solo si el foco se quedó dentro (o se perdió): si ya está en otro sitio (otro diálogo), no se le quita.
      const active = focusedElement()
      if (opener?.isConnected && (active === null || dialog?.contains(active) || !active.isConnected)) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [opener])

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center bg-black/55 p-6 pt-[var(--modal-inset-top)] backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      {/* Hueco de arriba (12 % del alto con el relleno): encoge antes que el diálogo. Los clics pasan a la capa. El
          relleno de arriba deja libres los botones nativos de la barra de título (Windows). */}
      <div aria-hidden="true" className="pointer-events-none min-h-0 shrink basis-[calc(12vh_-_var(--modal-inset-top))]" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`${width} floating flex max-h-full max-w-[92vw] shrink-0 flex-col overflow-hidden rounded-lg border border-line bg-panel outline-none`}
      >
        <div className="accent-hairline shrink-0 border-b border-line px-4 py-3.5">
          <div className="flex items-center gap-2">
            <div className="min-w-0 text-[13px] font-medium tracking-wide text-fg">{title}</div>
            {tip && <HelpTip label={`Más información: ${title}`}>{tip}</HelpTip>}
          </div>
          {subtitle && <OneLine className="mt-0.5 text-[11px] text-dim">{subtitle}</OneLine>}
        </div>
        <div className="flex min-h-0 flex-col overflow-y-auto">{children}</div>
      </div>
    </div>
  )
}

/** Cuerpo de un `Modal`: si no cabe en la ventana, se desplaza él y el pie que lo sigue queda a la vista. */
export const modalBody = 'min-h-0 overflow-y-auto'

/** `<form>` que envuelve el cuerpo (`modalBody`) y el pie de un `Modal`. */
export const modalForm = 'flex min-h-0 flex-col'

export const buttonClass = {
  primary:
    'rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-accent hover:bg-accent/25 disabled:cursor-not-allowed disabled:opacity-50',
  danger:
    'rounded border border-danger/50 bg-danger/15 px-3 py-1.5 text-danger hover:bg-danger/25 disabled:cursor-not-allowed disabled:opacity-50',
  ghost: 'rounded border border-line px-3 py-1.5 text-muted hover:bg-hover hover:text-fg'
}
