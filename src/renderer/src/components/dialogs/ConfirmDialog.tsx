import { useStore } from '@renderer/state/store'
import { buttonClass, Modal, modalBody } from './Modal'

/** Confirmación genérica (quitar space, cerrar agente). Se abre con `askConfirm` del store. */
export function ConfirmDialog(): React.JSX.Element | null {
  const confirm = useStore((s) => s.confirm)
  const resolveConfirm = useStore((s) => s.resolveConfirm)
  if (!confirm) return null

  return (
    <Modal title={confirm.title} onClose={() => resolveConfirm(false)} width="w-[420px]">
      <p className={`px-4 py-4 leading-relaxed text-muted select-text ${modalBody}`}>{confirm.message}</p>
      <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
        <button type="button" className={buttonClass.ghost} onClick={() => resolveConfirm(false)}>
          Cancelar
        </button>
        <button
          type="button"
          autoFocus
          className={confirm.danger ? buttonClass.danger : buttonClass.primary}
          onClick={() => resolveConfirm(true)}
        >
          {confirm.confirmLabel}
        </button>
      </div>
    </Modal>
  )
}
