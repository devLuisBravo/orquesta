import { useState } from 'react'
import type { McpServerSummary, ProjectConfigOverview } from '@shared/config'
import {
  buildMcpServer,
  emptyMcpForm,
  mcpFormFromConfig,
  validateMcpForm,
  type McpFormValues
} from '@renderer/lib/settings/mcpForm'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { PlusIcon } from '../icons'
import { Modal, modalBody, modalForm } from '../dialogs/Modal'
import { Tooltip } from '../ui/Tooltip'
import { CodeTextarea } from './CodeTextarea'
import { PencilIcon, TrashIcon } from './icons'
import { RawFileEditor } from './RawFileEditor'
import {
  buttonClass,
  cardClass,
  ErrorList,
  Field,
  GroupTitle,
  iconButton,
  inputClass,
  Notice,
  SectionHeader,
  Segmented,
  smallButton,
  VIEW_MODES,
  type ViewMode
} from './ui'

type FormTarget = { kind: 'add' } | { kind: 'edit'; server: McpServerSummary; values: McpFormValues }

const KIND_LABEL: Record<McpServerSummary['kind'], string> = {
  stdio: 'stdio',
  http: 'http',
  sse: 'sse (obsoleto)',
  unknown: '¿?'
}

export function McpSection({
  projectPath,
  overview
}: {
  projectPath: string
  overview: ProjectConfigOverview
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const [mode, setMode] = useState<ViewMode>('form')
  const [form, setForm] = useState<FormTarget | null>(null)
  const { mcp } = overview
  const names = mcp.servers.map((s) => s.name)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="MCP"
        tip={
          <>
            Servidores MCP del proyecto. <span className="font-mono">.mcp.json</span> se versiona: los ve todo el
            equipo. Claude te pedirá aprobar los servidores del proyecto la primera vez.
          </>
        }
        subtitle={<span className="font-mono">.mcp.json</span>}
      >
        <Segmented label="Vista" value={mode} onChange={setMode} options={VIEW_MODES} />
      </SectionHeader>
      <div className={mode === 'form' ? 'min-h-0 flex-1 overflow-y-auto px-6 py-6' : 'hidden'}>
        <div className="flex max-w-4xl flex-col gap-5">
          {mcp.error && (
            <Notice tone="error">
              <code>.mcp.json</code>: {mcp.error} Corrígelo en la vista «JSON / texto crudo».
            </Notice>
          )}
          <GroupTitle title="Servidores">
            <button
              type="button"
              className={smallButton}
              disabled={mcp.error !== null}
              onClick={() => setForm({ kind: 'add' })}
            >
              <span className="flex items-center gap-1">
                <PlusIcon className="h-3 w-3" /> Añadir servidor
              </span>
            </button>
          </GroupTitle>
          {mcp.servers.length === 0 ? (
            <p className="text-dim">
              {mcp.exists ? (
                'No hay servidores.'
              ) : (
                <>
                  No existe <code>.mcp.json</code>: se creará al añadir uno.
                </>
              )}
            </p>
          ) : (
            <ul className={`overflow-hidden ${cardClass}`}>
              {mcp.servers.map((server) => {
                const values = mcpFormFromConfig(server.name, server.config)
                return (
                  <li
                    key={server.name}
                    className="flex items-center gap-3 border-b border-line/70 px-4 py-2 last:border-b-0 hover:bg-hover/50"
                  >
                    <span className="w-36 shrink-0 truncate font-mono text-fg">{server.name}</span>
                    <span className="w-24 shrink-0 text-[11px] text-dim">{KIND_LABEL[server.kind]}</span>
                    <Tooltip content={<span className="font-mono">{server.summary}</span>} maxWidth={420}>
                      <span className="min-w-0 flex-1 truncate font-mono text-muted select-text">{server.summary}</span>
                    </Tooltip>
                    {values ? (
                      <Tooltip content="Editar">
                        <button
                          type="button"
                          aria-label={`Editar ${server.name}`}
                          className={iconButton}
                          onClick={() => setForm({ kind: 'edit', server, values })}
                        >
                          <PencilIcon />
                        </button>
                      </Tooltip>
                    ) : (
                      <Tooltip content="El formulario no sabe editarlo: se cambia en la vista «JSON / texto crudo».">
                        <span className="shrink-0 text-[11px] text-dim">vista cruda</span>
                      </Tooltip>
                    )}
                    <Tooltip content="Borrar">
                      <button
                        type="button"
                        aria-label={`Borrar ${server.name}`}
                        className={`${iconButton} hover:text-danger`}
                        onClick={() =>
                          void requestSave(
                            projectPath,
                            { kind: 'mcpSet', name: server.name, server: null },
                            { title: `Borrar el servidor ${server.name}`, confirmLabel: 'Borrar', danger: true }
                          )
                        }
                      >
                        <TrashIcon />
                      </button>
                    </Tooltip>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
      <div className={mode === 'raw' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <RawFileEditor projectPath={projectPath} fileRef={{ kind: 'mcp' }} json />
      </div>
      {form && (
        <McpFormDialog projectPath={projectPath} target={form} takenNames={names} onClose={() => setForm(null)} />
      )}
    </div>
  )
}

function McpFormDialog({
  projectPath,
  target,
  takenNames,
  onClose
}: {
  projectPath: string
  target: FormTarget
  takenNames: string[]
  onClose(): void
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const editing = target.kind === 'edit' ? target.server : null
  const [values, setValues] = useState<McpFormValues>(() =>
    target.kind === 'edit' ? target.values : emptyMcpForm()
  )
  const [errors, setErrors] = useState<string[]>([])

  function update(patch: Partial<McpFormValues>): void {
    setValues((v) => ({ ...v, ...patch }))
  }

  async function submit(): Promise<void> {
    const previousName = editing?.name ?? null
    const problems = validateMcpForm(values, takenNames, previousName)
    setErrors(problems)
    if (problems.length > 0) return
    const name = values.name.trim()
    const outcome = await requestSave(
      projectPath,
      {
        kind: 'mcpSet',
        name,
        ...(previousName !== null && previousName !== name ? { previousName } : {}),
        server: buildMcpServer(values, editing?.config)
      },
      { title: editing ? `Guardar el servidor ${name}` : `Añadir el servidor ${name}` }
    )
    if (outcome !== 'cancelled') onClose()
  }

  return (
    <Modal
      title={editing ? 'Editar servidor MCP' : 'Nuevo servidor MCP'}
      subtitle={<span className="font-mono">.mcp.json</span>}
      onClose={onClose}
      width="w-[580px]"
    >
      <form
        className={modalForm}
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className={`flex flex-col gap-4 px-5 py-5 ${modalBody}`}>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Nombre">
              <input
                autoFocus
                className={`${inputClass} font-mono`}
                value={values.name}
                placeholder="github"
                onChange={(e) => update({ name: e.target.value })}
              />
            </Field>
            <Field label="Tipo">
              <select
                className={inputClass}
                value={values.type}
                onChange={(e) => update({ type: e.target.value === 'http' ? 'http' : 'stdio' })}
              >
                <option value="stdio">stdio (comando local)</option>
                <option value="http">http (remoto)</option>
              </select>
            </Field>
          </div>
          {values.type === 'stdio' ? (
            <>
              <Field label="Comando">
                <input
                  className={`${inputClass} font-mono`}
                  value={values.command}
                  placeholder="npx"
                  onChange={(e) => update({ command: e.target.value })}
                />
              </Field>
              <Field label="Argumentos" tip="Uno por línea.">
                <CodeTextarea
                  ariaLabel="Argumentos"
                  value={values.args}
                  onChange={(args) => update({ args })}
                  placeholder={'-y\n@modelcontextprotocol/server-github'}
                  minRows={3}
                />
              </Field>
              <Field
                label="Variables de entorno"
                tip={
                  <>
                    <span className="font-mono">CLAVE=valor</span>, una por línea. Se guardan en{' '}
                    <span className="font-mono">.mcp.json</span>, que se versiona.
                  </>
                }
                help={
                  <>
                    Se versiona: usa <span className="font-mono">{'${VAR}'}</span> para secretos.
                  </>
                }
              >
                <CodeTextarea
                  ariaLabel="Variables de entorno"
                  value={values.env}
                  onChange={(env) => update({ env })}
                  placeholder="GITHUB_TOKEN=${GITHUB_TOKEN}"
                  minRows={3}
                />
              </Field>
            </>
          ) : (
            <>
              <Field label="URL">
                <input
                  className={`${inputClass} font-mono`}
                  value={values.url}
                  placeholder="https://…/mcp"
                  onChange={(e) => update({ url: e.target.value })}
                />
              </Field>
              <Field
                label="Cabeceras"
                tip={
                  <>
                    <span className="font-mono">Nombre: valor</span>, una por línea. Se guardan en{' '}
                    <span className="font-mono">.mcp.json</span>, que se versiona.
                  </>
                }
                help={
                  <>
                    Se versiona: usa <span className="font-mono">{'${VAR}'}</span> para secretos.
                  </>
                }
              >
                <CodeTextarea
                  ariaLabel="Cabeceras"
                  value={values.headers}
                  onChange={(headers) => update({ headers })}
                  placeholder="Authorization: Bearer ${API_TOKEN}"
                  minRows={3}
                />
              </Field>
            </>
          )}
          <ErrorList errors={errors} />
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3.5">
          <button type="button" className={buttonClass.ghost} onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className={buttonClass.primary}>
            Vista previa…
          </button>
        </div>
      </form>
    </Modal>
  )
}
