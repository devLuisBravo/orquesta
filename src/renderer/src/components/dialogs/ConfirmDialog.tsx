import { useStore } from '@renderer/state/store'
import { Button } from '../ui/Button'
import { Modal, ModalFooter, modalBody } from './Modal'

/** Confirmación genérica (quitar space, cerrar agente). Se abre con `askConfirm` del store. */
export function ConfirmDialog(): React.JSX.Element | null {
  const confirm = useStore((s) => s.confirm)
  const resolveConfirm = useStore((s) => s.resolveConfirm)
  if (!confirm) return null

  return (
    <Modal title={confirm.title} onClose={() => resolveConfirm(false)} width="w-[440px]">
      <p className={`px-6 pt-2 pb-2 text-base text-muted select-text ${modalBody}`}>{confirm.message}</p>
      <ModalFooter>
        <Button variant="text" onClick={() => resolveConfirm(false)}>
          Cancelar
        </Button>
        <Button
          autoFocus
          variant={confirm.danger ? 'secondary' : 'primary'}
          danger={confirm.danger}
          onClick={() => resolveConfirm(true)}
        >
          {confirm.confirmLabel}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
