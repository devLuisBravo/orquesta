import { useRef, useState } from 'react'
import { MACHINE_NAME_MAX } from '@shared/types'
import { MACHINE_NAME_EMPTY_MESSAGE } from '@renderer/lib/remoteMachines'
import { inputBase } from '../settings/ui'

/**
 * Campo para cambiar el nombre de una máquina (con el texto ya seleccionado). Enter guarda, pero un nombre vacío no:
 * el campo se queda abierto y lo avisa. Esc cancela. Salir del campo guarda, o cancela si está vacío. `onDone` recibe
 * el borrador (o null si se cancela) una sola vez.
 */
export function MachineNameInput({
  name,
  className = '',
  onDone
}: {
  name: string
  className?: string
  onDone(draft: string | null): void
}): React.JSX.Element {
  const [draft, setDraft] = useState(name)
  const [empty, setEmpty] = useState(false)
  const finished = useRef(false)

  function finish(value: string | null): void {
    if (finished.current) return
    finished.current = true
    onDone(value)
  }

  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <input
        className={`${inputBase} w-full py-0.5 text-[13px] ${empty ? 'border-danger' : ''} ${className}`}
        aria-label={`Nuevo nombre de ${name}`}
        aria-invalid={empty}
        autoFocus
        value={draft}
        maxLength={MACHINE_NAME_MAX}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setDraft(e.target.value)
          setEmpty(false)
        }}
        onBlur={() => finish(draft.trim() === '' ? null : draft)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (draft.trim() === '') setEmpty(true)
            else e.currentTarget.blur()
          } else if (e.key === 'Escape') {
            // Que no cierre los ajustes.
            e.stopPropagation()
            finish(null)
          }
        }}
      />
      {empty && (
        <span role="alert" className="text-[11px] text-danger">
          {MACHINE_NAME_EMPTY_MESSAGE}
        </span>
      )}
    </span>
  )
}
