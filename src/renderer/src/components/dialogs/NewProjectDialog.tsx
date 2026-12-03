import { useState } from 'react'
import { PROJECT_NAME_MAX } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { errorMessage } from '@renderer/lib/api'
import { buttonClass, Modal } from './Modal'

const fieldClass =
  'w-full rounded border border-line bg-bg px-2 py-1.5 text-fg outline-none placeholder:text-dim focus:border-accent/60'

/** «Crear proyecto»: carpeta nueva dentro del space activo con `git init`. El nombre lo valida main. */
export function NewProjectDialog({ onClose }: { onClose(): void }): React.JSX.Element | null {
  const space = useStore((s) => s.spaces.find((sp) => sp.id === s.activeSpaceId) ?? null)
  const windows = useStore((s) => s.isWindows())
  const createProject = useStore((s) => s.createProject)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (!space) return null
  const trimmed = name.trim()
  const sep = windows ? '\\' : '/'
  const base = space.path.endsWith(sep) ? space.path : `${space.path}${sep}`

  async function submit(): Promise<void> {
    if (!trimmed || busy) return
    setBusy(true)
    setError(null)
    try {
      await createProject(trimmed)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Modal title="Crear proyecto" subtitle={`En ${space.name}`} onClose={onClose} width="w-[420px]">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="flex flex-col gap-2 px-4 py-4">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-muted">Nombre de la carpeta</span>
            <input
              autoFocus
              className={fieldClass}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setError(null)
              }}
              placeholder="p. ej. mi-proyecto"
              maxLength={PROJECT_NAME_MAX}
              spellCheck={false}
            />
          </label>
          <p className="truncate text-[11px] text-dim select-text" title={`${base}${trimmed}`}>
            {base}
            <span className="text-muted">{trimmed || '…'}</span>
          </p>
          <p className="text-[11px] text-dim">Se crea la carpeta y se ejecuta git init.</p>
          {error && <p className="text-danger select-text">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
          <button type="button" className={buttonClass.ghost} onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className={buttonClass.primary} disabled={!trimmed || busy}>
            {busy ? 'Creando…' : 'Crear'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
