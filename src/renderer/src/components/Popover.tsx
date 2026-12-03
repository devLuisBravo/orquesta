import { useEffect, useRef, useState } from 'react'

interface PopoverProps {
  /** Contenido del botón que abre el popover. */
  trigger: React.ReactNode
  triggerTitle: string
  /** Nombre accesible del panel. */
  label: string
  children: React.ReactNode
}

/** Botón con un panel desplegable alineado a la derecha. Se cierra con Esc o con un clic fuera. */
export function Popover({ trigger, triggerTitle, label, children }: PopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onMouseDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setOpen(false)
        buttonRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1.5 rounded px-2 py-1 hover:bg-hover hover:text-fg ${
          open ? 'bg-hover text-fg' : ''
        }`}
        title={triggerTitle}
      >
        {trigger}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={label}
          className="absolute top-full right-0 z-40 mt-1 w-64 rounded-md border border-line bg-panel p-3 text-fg shadow-2xl shadow-black/60"
        >
          {children}
        </div>
      )}
    </div>
  )
}
