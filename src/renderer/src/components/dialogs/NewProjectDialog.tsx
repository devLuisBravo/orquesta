import { useState } from 'react'
import { PROJECT_NAME_MAX } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { errorMessage } from '@renderer/lib/api'
import { spaceKey } from '@renderer/lib/machines'
import { Button } from '../ui/Button'
import { Field, Input } from '../ui/Field'
import { PathText } from '../ui/OneLine'
import { Modal, ModalFooter, modalBody, modalForm } from './Modal'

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
    <Modal title="Nuevo repositorio" subtitle={`En ${space.name}`} onClose={onClose} width="w-[440px]">
      <form
        className={modalForm}
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className={`flex flex-col gap-2.5 px-6 pt-3 pb-2 ${modalBody}`}>
          <Field label="Nombre de la carpeta">
            <Input
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setError(null)
              }}
              placeholder="p. ej. mi-repo"
              maxLength={PROJECT_NAME_MAX}
              spellCheck={false}
            />
          </Field>
          {/* Si no cabe, se corta por el principio: lo que importa es dónde acaba. */}
          <PathText path={`${base}${trimmed}`} className="text-[12px] text-dim select-text">
            {base}
            <span className="text-fg">{trimmed || '…'}</span>
          </PathText>
          <p className="dlg-note">
            Se crea la carpeta y se ejecuta <span className="font-mono">git init</span>.
          </p>
          {error && <p className="dlg-box is-error select-text">{error}</p>}
        </div>
        <ModalFooter>
          <Button variant="text" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" disabled={!trimmed || busy}>
            {busy ? 'Creando…' : 'Crear'}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  )
}
