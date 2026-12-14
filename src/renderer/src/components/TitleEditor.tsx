import { useRef } from 'react'
import { AGENT_TITLE_MAX } from '@renderer/lib/newAgent'

interface TitleEditorProps {
  initial: string
  /** Guardar (Enter o perder el foco). Quien lo usa decide si vacío o igual no cambia nada. */
  onCommit(title: string): void
  /** Esc. */
  onCancel(): void
  className?: string
}

/**
 * Entra a renombrar tras el clic que además muestra el agente o enfoca su panel: la terminal se lleva el
 * teclado en el frame siguiente (y el blur guardaría al instante), así que el campo se abre después.
 */
export function editAfterFocus(start: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(start))
}

/** Campo para renombrar un agente: Enter o perder el foco guarda, Esc cancela. */
export function TitleEditor({ initial, onCommit, onCancel, className = '' }: TitleEditorProps): React.JSX.Element {
  // Enter guarda y desmonta: el blur que llega después no debe guardar otra vez.
  const done = useRef(false)
  const finish = (save: boolean, value: string): void => {
    if (done.current) return
    done.current = true
    if (save) onCommit(value)
    else onCancel()
  }

  return (
    <input
      autoFocus
      defaultValue={initial}
      maxLength={AGENT_TITLE_MAX}
      spellCheck={false}
      aria-label="Nuevo título del agente"
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => finish(true, e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          finish(true, e.currentTarget.value)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          finish(false, e.currentTarget.value)
        }
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`min-w-0 rounded-[8px] border border-accent bg-fill-soft px-2 text-fg shadow-[0_0_0_3px_var(--color-accent-soft)] outline-none ${className}`}
    />
  )
}
