import { useState } from 'react'
import type { HookEntry, ProjectConfigOverview, SettingsScope } from '@shared/config'
import { HOOK_EVENT_NAMES } from '@shared/config'
import {
  buildCommandHook,
  emptyHookForm,
  groupByEvent,
  hookFormFromEntry,
  hookSummary,
  isCommandHook,
  validateHookForm,
  type HookFormValues
} from '@renderer/lib/settings/hookForm'
import { scopeFileName } from '@renderer/lib/settings/sections'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { PlusIcon } from '../icons'
import { Modal, modalBody, modalForm } from '../dialogs/Modal'
import { CodeTextarea } from './CodeTextarea'
import { PauseIcon, PencilIcon, PlayIcon, TrashIcon } from './icons'
import { SCOPE_OPTIONS } from './LimitsSection'
import { RawFileEditor } from './RawFileEditor'
import {
  buttonClass,
  cardClass,
  headerGradient,
  ErrorList,
  Field,
  iconButton,
  inputClass,
  Notice,
  SectionHeader,
  Segmented,
  smallButton,
  VIEW_MODES,
  type ViewMode
} from './ui'

type FormTarget = { kind: 'add' } | { kind: 'edit'; entry: HookEntry }

export function HooksSection({
  projectPath,
  overview
}: {
  projectPath: string
  overview: ProjectConfigOverview
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const [scope, setScope] = useState<SettingsScope>('shared')
  const [mode, setMode] = useState<ViewMode>('form')
  const [form, setForm] = useState<FormTarget | null>(null)
  const settingsError = overview.settings.find((s) => s.scope === scope)?.error ?? null
  const hooks = overview.hooks.filter((h) => h.scope === scope)
  const groups = groupByEvent(hooks)
  const disabled = overview.disabledHooks
  const file = `.claude/${scopeFileName(scope)}`

  function locate(entry: HookEntry): { scope: SettingsScope; event: string; groupIndex: number; hookIndex: number } {
    return { scope: entry.scope, event: entry.event, groupIndex: entry.groupIndex, hookIndex: entry.hookIndex }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader title="Hooks" subtitle="Comandos que Claude ejecuta en momentos concretos de la sesión.">
        <Segmented label="Ámbito" value={scope} onChange={setScope} options={SCOPE_OPTIONS} />
        <Segmented label="Vista" value={mode} onChange={setMode} options={VIEW_MODES} />
      </SectionHeader>
      <div className={mode === 'form' ? 'min-h-0 flex-1 overflow-y-auto px-6 py-6' : 'hidden'}>
        <div className="flex max-w-4xl flex-col gap-5">
          <Notice>Los hooks de Orquesta no aparecen aquí: van aparte, en la sesión, y no tocan los archivos del repo.</Notice>
          {settingsError && (
            <Notice tone="error">
              <code>{file}</code>: {settingsError} Corrígelo en la vista «JSON / texto crudo».
            </Notice>
          )}
          <div className="flex items-center gap-2">
            <span className="section-label flex-1">
              Activos en <span className="font-mono normal-case tracking-normal">{file}</span>
            </span>
            <button
              type="button"
              className={smallButton}
              disabled={settingsError !== null}
              onClick={() => setForm({ kind: 'add' })}
            >
              <span className="flex items-center gap-1">
                <PlusIcon className="h-3 w-3" /> Añadir hook
              </span>
            </button>
          </div>
          {groups.length === 0 && <p className="text-dim">No hay hooks en este ámbito.</p>}
          {groups.map((group) => (
            <section key={group.event} aria-label={group.event} className={`overflow-hidden ${cardClass}`}>
              <h3 className={`border-b border-line/70 px-4 py-2 tracking-wide text-fg ${headerGradient}`}>{group.event}</h3>
              <ul>
                {group.items.map((entry) => {
                  const command = isCommandHook(entry.hook)
                  return (
                    <li
                      key={`${entry.groupIndex}-${entry.hookIndex}`}
                      className="flex items-center gap-3 border-b border-line/70 px-4 py-2 last:border-b-0 hover:bg-hover/50"
                    >
                      <span
                        className={`w-28 shrink-0 truncate text-[11px] text-dim ${entry.matcher ? 'font-mono' : ''}`}
                        title={entry.matcher}
                      >
                        {entry.matcher || 'todos'}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-fg select-text" title={hookSummary(entry.hook)}>
                        {hookSummary(entry.hook)}
                      </span>
                      <HookFlags hook={entry.hook} />
                      {command ? (
                        <span className="flex shrink-0 gap-0.5">
                          <button
                            type="button"
                            aria-label="Editar hook"
                            title="Editar"
                            className={iconButton}
                            onClick={() => setForm({ kind: 'edit', entry })}
                          >
                            <PencilIcon />
                          </button>
                          <button
                            type="button"
                            aria-label="Desactivar hook"
                            title="Desactivar (se guarda una copia en Orquesta)"
                            className={iconButton}
                            onClick={() =>
                              void requestSave(
                                projectPath,
                                { kind: 'hookDisable', ...locate(entry) },
                                { title: `Desactivar hook de ${entry.event}`, confirmLabel: 'Desactivar' }
                              )
                            }
                          >
                            <PauseIcon />
                          </button>
                          <button
                            type="button"
                            aria-label="Borrar hook"
                            title="Borrar"
                            className={`${iconButton} hover:text-danger`}
                            onClick={() =>
                              void requestSave(
                                projectPath,
                                { kind: 'hookDelete', ...locate(entry) },
                                { title: `Borrar hook de ${entry.event}`, confirmLabel: 'Borrar', danger: true }
                              )
                            }
                          >
                            <TrashIcon />
                          </button>
                        </span>
                      ) : (
                        <span className="shrink-0 text-[11px] text-dim">solo lectura</span>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}

          <span className="section-label mt-3">Desactivados</span>
          {disabled.length === 0 ? (
            <p className="text-dim">Ninguno. Al desactivar un hook, se quita del archivo y su copia queda aquí.</p>
          ) : (
            <ul className={`overflow-hidden ${cardClass}`}>
              {disabled.map((d) => (
                <li key={d.id} className="flex items-center gap-3 border-b border-line/70 px-4 py-2 last:border-b-0 hover:bg-hover/50">
                  <span className="w-36 shrink-0 truncate text-[11px] text-dim">
                    {d.event} · {d.scope === 'shared' ? 'compartido' : 'solo yo'}
                  </span>
                  <span className={`w-24 shrink-0 truncate text-[11px] text-dim ${d.matcher ? 'font-mono' : ''}`}>
                    {d.matcher || 'todos'}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-muted select-text">{hookSummary(d.hook)}</span>
                  <button
                    type="button"
                    aria-label="Reactivar hook"
                    title="Reactivar"
                    className={iconButton}
                    onClick={() =>
                      void requestSave(
                        projectPath,
                        { kind: 'hookEnable', disabledId: d.id },
                        { title: `Reactivar hook de ${d.event}`, confirmLabel: 'Reactivar' }
                      )
                    }
                  >
                    <PlayIcon />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className={mode === 'raw' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <RawFileEditor key={scope} projectPath={projectPath} fileRef={{ kind: 'settings', scope }} json />
      </div>
      {form && (
        <HookFormDialog
          projectPath={projectPath}
          scope={scope}
          target={form}
          onClose={() => setForm(null)}
        />
      )}
    </div>
  )
}

function HookFlags({ hook }: { hook: Record<string, unknown> }): React.JSX.Element {
  const flags: string[] = []
  if (typeof hook.timeout === 'number') flags.push(`${hook.timeout} s`)
  if (hook.async === true) flags.push('async')
  if (hook.shell === 'powershell' || hook.shell === 'bash') flags.push(hook.shell)
  return <span className="shrink-0 text-[11px] text-dim">{flags.join(' · ')}</span>
}

function HookFormDialog({
  projectPath,
  scope,
  target,
  onClose
}: {
  projectPath: string
  scope: SettingsScope
  target: FormTarget
  onClose(): void
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const editing = target.kind === 'edit' ? target.entry : null
  const [values, setValues] = useState<HookFormValues>(() => (editing ? hookFormFromEntry(editing) : emptyHookForm()))
  const [errors, setErrors] = useState<string[]>([])

  function update(patch: Partial<HookFormValues>): void {
    setValues((v) => ({ ...v, ...patch }))
  }

  async function submit(): Promise<void> {
    const problems = validateHookForm(values)
    setErrors(problems)
    if (problems.length > 0) return
    const hook = buildCommandHook(values, editing?.hook)
    const outcome = await requestSave(
      projectPath,
      editing
        ? {
            kind: 'hookUpdate',
            scope: editing.scope,
            event: editing.event,
            groupIndex: editing.groupIndex,
            hookIndex: editing.hookIndex,
            matcher: values.matcher.trim(),
            hook
          }
        : { kind: 'hookAdd', scope, event: values.event, matcher: values.matcher.trim(), hook },
      { title: editing ? `Guardar hook de ${editing.event}` : `Añadir hook a ${values.event}` }
    )
    if (outcome !== 'cancelled') onClose()
  }

  return (
    <Modal
      title={editing ? 'Editar hook' : 'Nuevo hook'}
      subtitle={<span className="font-mono">.claude/{scopeFileName(editing?.scope ?? scope)}</span>}
      onClose={onClose}
      width="w-[560px]"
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
            <Field label="Evento">
              <select
                className={inputClass}
                value={values.event}
                disabled={editing !== null}
                onChange={(e) => update({ event: e.target.value })}
              >
                {HOOK_EVENT_NAMES.map((ev) => (
                  <option key={ev} value={ev}>
                    {ev}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Matcher" help="Herramienta o patrón (Edit|Write). Vacío = todos.">
              <input
                className={`${inputClass} font-mono`}
                value={values.matcher}
                placeholder="Edit|Write"
                onChange={(e) => update({ matcher: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Comando" help="Se ejecuta en la shell; recibe el evento en JSON por la entrada estándar.">
            <CodeTextarea
              ariaLabel="Comando"
              value={values.command}
              onChange={(command) => update({ command })}
              minRows={3}
            />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Timeout (segundos)" help="Vacío = el de Claude Code.">
              <input
                type="number"
                min={1}
                step={1}
                className={inputClass}
                value={values.timeout}
                onChange={(e) => update({ timeout: e.target.value })}
              />
            </Field>
            <label className="flex items-center gap-2 self-center text-muted">
              <input type="checkbox" checked={values.async} onChange={(e) => update({ async: e.target.checked })} />
              async (no espera a que termine)
            </label>
          </div>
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
