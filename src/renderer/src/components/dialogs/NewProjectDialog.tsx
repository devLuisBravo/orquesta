import { useState } from 'react'
import { PROJECT_NAME_MAX } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { errorMessage } from '@renderer/lib/api'
import { spaceKey } from '@renderer/lib/machines'
import { buttonClass, inputClass } from '../settings/ui'
import { PathText } from '../ui/OneLine'
import { Modal, modalBody, modalForm } from './Modal'

const fieldClass = inputClass

/** «Nuevo repositorio»: carpeta nueva dentro del space activo con `git init`. El nombre lo valida main. */
export function NewProjectDialog({ onClose }: { onClose(): void }): React.JSX.Element | null {
  const space = useStore((s) => s.spaces.find((sp) => spaceKey(sp) === s.activeSpaceKey) ?? null)
  const windows = useStore((s) => (space ? s.windowsOf(space.machineId) : s.isWindows()))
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
    <Modal title="Nuevo repositorio" subtitle={`En ${space.name}`} onClose={onClose} width="w-[420px]">
      <form
        className={modalForm}
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className={`flex flex-col gap-2.5 px-5 py-5 ${modalBody}`}>
          <label className="flex flex-col gap-1.5">
            <span className="text-[11px] text-muted">Nombre de la carpeta</span>
            <input
              autoFocus
              className={fieldClass}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setError(null)
              }}
              placeholder="p. ej. mi-repo"
              maxLength={PROJECT_NAME_MAX}
              spellCheck={false}
            />
          </label>
          {/* Si no cabe, se corta por el principio: lo que importa es dónde acaba. */}
          <PathText path={`${base}${trimmed}`} className="text-[11px] text-dim select-text">
            {base}
            <span className="text-muted">{trimmed || '…'}</span>
          </PathText>
          <p className="text-[11px] text-dim">
            Se crea la carpeta y se ejecuta <span className="font-mono">git init</span>.
          </p>
          {error && <p className="text-danger select-text">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3.5">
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
