import { useState } from 'react'
import { useStore } from '@renderer/state/store'
import { Button } from '../ui/Button'
import { Modal, ModalFooter, modalBody } from './Modal'

/**
 * Confirmación genérica (quitar space, cerrar agente). Se abre con `askConfirm` del store; con `checkbox`, lleva una
 * casilla desmarcada (p. ej. «Cerrar también los 2 agentes que creó») y su valor vuelve con `askConfirmCheck`.
 */
export function ConfirmDialog(): React.JSX.Element | null {
  const confirm = useStore((s) => s.confirm)
  if (!confirm) return null
  // Una confirmación nueva empieza con la casilla desmarcada.
  return <ConfirmDialogContent key={`${confirm.title}|${confirm.message}|${confirm.checkbox ?? ''}`} />
}

function ConfirmDialogContent(): React.JSX.Element | null {
  const confirm = useStore((s) => s.confirm)
  const resolveConfirm = useStore((s) => s.resolveConfirm)
  const [checked, setChecked] = useState(false)
  if (!confirm) return null

  return (
    <Modal title={confirm.title} onClose={() => resolveConfirm(false)} width="w-[440px]">
      <p className={`px-6 pt-2 pb-2 text-base text-muted select-text ${modalBody}`}>{confirm.message}</p>
      {confirm.checkbox && (
        <label className="dlg-check px-6 pb-2">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>{confirm.checkbox}</span>
        </label>
      )}
      <ModalFooter>
        <Button variant="text" onClick={() => resolveConfirm(false)}>
          Cancelar
        </Button>
        <Button
          autoFocus
          variant={confirm.danger ? 'secondary' : 'primary'}
          danger={confirm.danger}
          onClick={() => resolveConfirm(true, checked)}
        >
          {confirm.confirmLabel}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
