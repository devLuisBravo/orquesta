interface ModalProps {
  title: string
  subtitle?: React.ReactNode
  onClose(): void
  children: React.ReactNode
  width?: string
}

/**
 * Capa modal: Esc cierra, clic fuera cierra. El foco inicial lo decide el contenido. Cabe siempre en la ventana: a
 * 12 % del alto si hay sitio; si no, sube, y si aun así no cabe, su cuerpo (`modalBody`) se desplaza y el pie con los
 * botones queda a la vista. El contenido va como cuerpo y pie seguidos, o dentro de un `<form className={modalForm}>`.
 */
export function Modal({ title, subtitle, onClose, children, width = 'w-[460px]' }: ModalProps): React.JSX.Element {
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center bg-black/55 p-6 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      {/* Hueco de arriba (12 % del alto con el relleno): encoge antes que el diálogo. Los clics pasan a la capa. */}
      <div aria-hidden="true" className="pointer-events-none min-h-0 shrink basis-[calc(12vh_-_1.5rem)]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`${width} floating flex max-h-full max-w-[92vw] shrink-0 flex-col overflow-hidden rounded-lg border border-line bg-panel`}
      >
        <div className="accent-hairline shrink-0 border-b border-line px-4 py-3.5">
          <div className="text-[13px] font-medium tracking-wide text-fg">{title}</div>
          {subtitle && <div className="mt-0.5 truncate text-[11px] text-dim">{subtitle}</div>}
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
