import { useState } from 'react'
import { useStore } from '@renderer/state/store'
import { errorMessage } from '@renderer/lib/api'
import { validateServerForm, type ServerFormValues } from '@renderer/lib/serverForm'
import { PlusIcon } from '../icons'
import { Button, IconButton } from '../ui/Button'
import { Field, Input } from '../ui/Field'
import { PathText } from '../ui/OneLine'
import { CloseSmall } from '../ui/UiIcons'
import { Modal, ModalFooter, modalBody, modalForm } from './Modal'

interface ServerFormDialogProps {
  /** Máquina del proyecto. */
  machineId: string
  projectPath: string
  projectName: string
  initial: ServerFormValues
  /** El servidor está en marcha: los cambios se aplican al reiniciarlo. */
  running: boolean
  onClose(): void
}

/** Alta o edición de un servidor de desarrollo. Main valida de verdad y sus errores se muestran aquí. */
export function ServerFormDialog({
  machineId,
  projectPath,
  projectName,
  initial,
  running,
  onClose
}: ServerFormDialogProps): React.JSX.Element {
  const saveServer = useStore((s) => s.saveServer)
  const [values, setValues] = useState<ServerFormValues>(initial)
  const [errors, setErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const editing = initial.id !== undefined

  function update(patch: Partial<ServerFormValues>): void {
    setValues((v) => ({ ...v, ...patch }))
  }

  function updateEnv(index: number, patch: Partial<{ key: string; value: string }>): void {
    setValues((v) => ({ ...v, env: v.env.map((row, i) => (i === index ? { ...row, ...patch } : row)) }))
  }

  async function submit(): Promise<void> {
    const result = validateServerForm(values, projectPath)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setSaving(true)
    setErrors([])
    try {
      await saveServer(machineId, result.input)
      onClose()
    } catch (err) {
      setErrors([errorMessage(err)])
      setSaving(false)
    }
  }

  return (
    <Modal
      title={editing ? 'Editar servidor' : 'Nuevo servidor'}
      subtitle={
        <span className="flex w-full min-w-0">
          <span className="shrink-0 whitespace-pre">{projectName} · </span>
          <PathText path={projectPath} />
        </span>
      }
      onClose={onClose}
      width="w-[520px]"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        className={modalForm}
      >
        <div className={`flex flex-col gap-4 px-6 pt-3 pb-2 ${modalBody}`}>
          <p className="dlg-note">Se guarda en Orquesta, no en el repo.</p>
          <Field label="Nombre">
            <Input autoFocus value={values.name} placeholder="web" onChange={(e) => update({ name: e.target.value })} />
          </Field>
          <Field label="Comando">
            <Input
              mono
              value={values.command}
              placeholder="npm run dev"
              spellCheck={false}
              onChange={(e) => update({ command: e.target.value })}
            />
          </Field>
          <div className="flex gap-3">
            <Field label="Subcarpeta" className="flex-1">
              <Input
                mono
                className="placeholder:font-sans"
                value={values.cwd}
                placeholder="(raíz del repositorio)"
                spellCheck={false}
                onChange={(e) => update({ cwd: e.target.value })}
              />
            </Field>
            <Field label="Puerto" className="w-28">
              <Input
                value={values.port}
                placeholder="auto"
                inputMode="numeric"
                onChange={(e) => update({ port: e.target.value })}
              />
            </Field>
          </div>

          <Field as="div" label="Variables de entorno">
            {values.env.map((row, index) => (
              <div key={index} className="flex items-center gap-1.5">
                <Input
                  mono
                  className="w-2/5"
                  value={row.key}
                  placeholder="CLAVE"
                  spellCheck={false}
                  aria-label={`Clave de la variable ${index + 1}`}
                  onChange={(e) => updateEnv(index, { key: e.target.value })}
                />
                <span className="text-dim">=</span>
                <Input
                  mono
                  className="flex-1"
                  value={row.value}
                  placeholder="valor"
                  spellCheck={false}
                  aria-label={`Valor de la variable ${index + 1}`}
                  onChange={(e) => updateEnv(index, { value: e.target.value })}
                />
                <IconButton
                  label={`Quitar variable ${row.key || index + 1}`}
                  tip="Quitar"
                  onClick={() => setValues((v) => ({ ...v, env: v.env.filter((_, i) => i !== index) }))}
                >
                  <CloseSmall />
                </IconButton>
              </div>
            ))}
            <Button
              size="sm"
              className="w-fit"
              onClick={() => setValues((v) => ({ ...v, env: [...v.env, { key: '', value: '' }] }))}
            >
              <PlusIcon className="size-3.5" />
              Añadir variable
            </Button>
          </Field>

          {running && <p className="dlg-box is-needs">Está en marcha: los cambios se aplican al reiniciarlo.</p>}

          {errors.length > 0 && (
            <ul className="dlg-box is-error select-text">
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          )}
        </div>

        <ModalFooter>
          <Button variant="text" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Guardando…' : 'Guardar'}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  )
}
