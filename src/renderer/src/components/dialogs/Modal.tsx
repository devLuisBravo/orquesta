interface ModalProps {
  title: string
  subtitle?: string
  onClose(): void
  children: React.ReactNode
  width?: string
}

/** Capa modal: Esc cierra, clic fuera cierra. El foco inicial lo decide el contenido. */
export function Modal({ title, subtitle, onClose, children, width = 'w-[460px]' }: ModalProps): React.JSX.Element {
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 pt-[12vh] backdrop-blur-[2px]"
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
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`${width} floating max-w-[92vw] rounded-lg border border-line bg-panel`}
      >
        <div className="accent-hairline border-b border-line px-4 py-3.5">
          <div className="text-[13px] font-medium tracking-wide text-fg">{title}</div>
          {subtitle && <div className="mt-0.5 truncate text-[11px] text-dim">{subtitle}</div>}
        </div>
        {children}
      </div>
    </div>
  )
}

export const buttonClass = {
  primary:
    'rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-accent hover:bg-accent/25 disabled:cursor-not-allowed disabled:opacity-50',
  danger:
    'rounded border border-danger/50 bg-danger/15 px-3 py-1.5 text-danger hover:bg-danger/25 disabled:cursor-not-allowed disabled:opacity-50',
  ghost: 'rounded border border-line px-3 py-1.5 text-muted hover:bg-hover hover:text-fg'
}
