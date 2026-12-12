import { useState } from 'react'
import { useStore } from '@renderer/state/store'
import { errorMessage } from '@renderer/lib/api'
import { validateServerForm, type ServerFormValues } from '@renderer/lib/serverForm'
import { CloseIcon, PlusIcon } from '../icons'
import { buttonClass, inputBase, inputClass } from '../settings/ui'
import { PathText } from '../ui/OneLine'
import { Tooltip } from '../ui/Tooltip'
import { Modal, modalBody, modalForm } from './Modal'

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
      tip="Se guarda en la configuración de Orquesta de este equipo, no en el repo."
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
        <div className={`flex flex-col gap-4 px-5 py-5 ${modalBody}`}>
          <label className="flex flex-col gap-1.5">
            <span className="text-muted">Nombre</span>
            <input
              autoFocus
              className={inputClass}
              value={values.name}
              placeholder="web"
              onChange={(e) => update({ name: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-muted">Comando</span>
            <input
              className={`${inputClass} font-mono`}
              value={values.command}
              placeholder="npm run dev"
              spellCheck={false}
              onChange={(e) => update({ command: e.target.value })}
            />
          </label>
          <div className="flex gap-3">
            <label className="flex flex-1 flex-col gap-1.5">
              <span className="text-muted">Subcarpeta</span>
              <input
                className={`${inputClass} font-mono placeholder:font-sans`}
                value={values.cwd}
                placeholder="(raíz del repositorio)"
                spellCheck={false}
                onChange={(e) => update({ cwd: e.target.value })}
              />
            </label>
            <label className="flex w-28 flex-col gap-1.5">
              <span className="text-muted">Puerto</span>
              <input
                className={inputClass}
                value={values.port}
                placeholder="auto"
                inputMode="numeric"
                onChange={(e) => update({ port: e.target.value })}
              />
            </label>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-muted">Variables de entorno</span>
            {values.env.map((row, index) => (
              <div key={index} className="flex items-center gap-1.5">
                <input
                  className={`${inputBase} w-2/5 font-mono`}
                  value={row.key}
                  placeholder="CLAVE"
                  spellCheck={false}
                  aria-label={`Clave de la variable ${index + 1}`}
                  onChange={(e) => updateEnv(index, { key: e.target.value })}
                />
                <span className="text-dim">=</span>
                <input
                  className={`${inputBase} min-w-0 flex-1 font-mono`}
                  value={row.value}
                  placeholder="valor"
                  spellCheck={false}
                  aria-label={`Valor de la variable ${index + 1}`}
                  onChange={(e) => updateEnv(index, { value: e.target.value })}
                />
                <Tooltip content="Quitar variable">
                  <button
                    type="button"
                    onClick={() => setValues((v) => ({ ...v, env: v.env.filter((_, i) => i !== index) }))}
                    className="rounded-md p-1 text-dim hover:bg-hover hover:text-danger"
                    aria-label={`Quitar variable ${row.key || index + 1}`}
                  >
                    <CloseIcon className="size-3" />
                  </button>
                </Tooltip>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setValues((v) => ({ ...v, env: [...v.env, { key: '', value: '' }] }))}
              className="flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5 text-muted hover:bg-hover hover:text-fg"
            >
              <PlusIcon className="size-3" />
              Añadir variable
            </button>
          </div>

          {running && <p className="text-[11px] text-warn">Está en marcha: los cambios se aplican al reiniciarlo.</p>}

          {errors.length > 0 && (
            <ul className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-danger select-text">
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-line px-5 py-3.5">
          <button type="button" className={buttonClass.ghost} onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className={buttonClass.primary} disabled={saving}>
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
