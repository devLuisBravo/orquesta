import { useState } from 'react'
import type { CascadeView, ConfigLevel } from '@shared/cascade'
import type { ConfigOverview, HookEntry, SettingsScope } from '@shared/config'
import { HOOK_EVENT_NAMES } from '@shared/config'
import { inheritedIn, inheritedKey, inheritedState, type InheritedOf } from '@renderer/lib/settings/inherited'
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
import { Switch } from '../appSettings/parts'
import { Tooltip } from '../ui/Tooltip'
import { CodeTextarea } from './CodeTextarea'
import { PauseIcon, PencilIcon, PlayIcon, TrashIcon } from './icons'
import { InheritedActions, InheritedNote } from './Inherited'
import { levelScopeOptions, ScopeFile } from './LimitsSection'
import { RawFileEditor } from './RawFileEditor'
import {
  buttonClass,
  cardClass,
  headerGradient,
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

const HOOKS_HELP =
  'Comandos que Claude ejecuta en momentos concretos de la sesión. Los hooks de Orquesta no aparecen aquí: van aparte, en la sesión, y no tocan los archivos del repo.'

/** Añadir, editar o «Cambiar solo aquí» (una copia del heredado, que deja de usarse aquí al guardarla). */
type FormTarget = { kind: 'add' } | { kind: 'edit'; entry: HookEntry } | { kind: 'copy'; item: InheritedOf<'hooks'> }

const HOOKS_LEVEL_HELP: Record<ConfigLevel['kind'], string> = {
  repo: HOOKS_HELP,
  space:
    'Comandos que Claude ejecuta en momentos concretos de la sesión, en todos los repos de este space. Se suman a los de cada repo.',
  machine:
    'Comandos que Claude ejecuta en momentos concretos de la sesión, en todos los agentes de esta máquina. Se suman a los de cada space y cada repo.'
}

export function HooksSection({
  level,
  overview,
  cascade
}: {
  level: ConfigLevel
  overview: ConfigOverview
  cascade: CascadeView | null
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const scopeOptions = levelScopeOptions(level.kind)
  const [pickedScope, setScope] = useState<SettingsScope>('shared')
  const scope = scopeOptions.some((o) => o.value === pickedScope) ? pickedScope : 'shared'
  const [mode, setMode] = useState<ViewMode>('form')
  const [form, setForm] = useState<FormTarget | null>(null)
  const settingsError = overview.settings.find((s) => s.scope === scope)?.error ?? null
  const hooks = overview.hooks.filter((h) => h.scope === scope)
  const groups = groupByEvent(hooks)
  const inherited = inheritedIn(cascade, 'hooks')
  const inheritedGroups = groupByEvent(inherited.map((item) => ({ event: item.hook.event, item })))
  const disabled = overview.disabledHooks
  const file = `.claude/${scopeFileName(scope)}`

  function locate(entry: HookEntry): { scope: SettingsScope; event: string; groupIndex: number; hookIndex: number } {
    return { scope: entry.scope, event: entry.event, groupIndex: entry.groupIndex, hookIndex: entry.hookIndex }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader title="Hooks" tip={HOOKS_LEVEL_HELP[level.kind]} subtitle={<ScopeFile scope={scope} />}>
        {scopeOptions.length > 1 && <Segmented label="Ámbito" value={scope} onChange={setScope} options={scopeOptions} />}
        <Segmented label="Vista" value={mode} onChange={setMode} options={VIEW_MODES} />
      </SectionHeader>
      <div className={mode === 'form' ? 'min-h-0 flex-1 overflow-y-auto px-6 py-6' : 'hidden'}>
        <div className="flex max-w-4xl flex-col gap-5">
          {settingsError && (
            <Notice tone="error">
              <code>{file}</code>: {settingsError} Corrígelo en la vista «JSON / texto crudo».
            </Notice>
          )}
          <GroupTitle
            title="Activos"
            detail={
              <>
                en <span className="font-mono">{file}</span>
              </>
            }
          >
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
          </GroupTitle>
          {groups.length === 0 && <p className="text-dim">No hay hooks en este ámbito.</p>}
          {groups.map((group) => (
            <section key={group.event} aria-label={group.event} className={`overflow-hidden ${cardClass}`}>
              <h3 className={`border-b border-line/70 px-4 py-2 font-mono text-fg ${headerGradient}`}>{group.event}</h3>
              <ul>
                {group.items.map((entry) => {
                  const command = isCommandHook(entry.hook)
                  return (
                    <li
                      key={`${entry.groupIndex}-${entry.hookIndex}`}
                      className="flex items-center gap-3 border-b border-line/70 px-4 py-2 last:border-b-0 hover:bg-hover/50"
                    >
                      <Tooltip content={entry.matcher ? `Matcher: ${entry.matcher}` : 'Matcher vacío: todas las herramientas'}>
                        <span
                          className={`w-24 shrink-0 truncate text-[11px] text-dim ${entry.matcher ? 'font-mono' : ''}`}
                        >
                          {entry.matcher || 'todos'}
                        </span>
                      </Tooltip>
                      <Tooltip content={<span className="font-mono">{hookSummary(entry.hook)}</span>} maxWidth={420}>
                        <span className="min-w-0 flex-1 truncate font-mono text-fg select-text">
                          {hookSummary(entry.hook)}
                        </span>
                      </Tooltip>
                      <HookFlags hook={entry.hook} />
                      {command ? (
                        <span className="flex shrink-0 gap-0.5">
                          <Tooltip content="Editar">
                            <button
                              type="button"
                              aria-label="Editar hook"
                              className={iconButton}
                              onClick={() => setForm({ kind: 'edit', entry })}
                            >
                              <PencilIcon />
                            </button>
                          </Tooltip>
                          <Tooltip content="Desactivar: se quita del archivo y se guarda una copia en Orquesta">
                            <button
                              type="button"
                              aria-label="Desactivar hook"
                              className={iconButton}
                              onClick={() =>
                                void requestSave(
                                  level,
                                  { kind: 'hookDisable', ...locate(entry) },
                                  { title: `Desactivar hook de ${entry.event}`, confirmLabel: 'Desactivar' }
                                )
                              }
                            >
                              <PauseIcon />
                            </button>
                          </Tooltip>
                          <Tooltip content="Borrar">
                            <button
                              type="button"
                              aria-label="Borrar hook"
                              className={`${iconButton} hover:text-danger`}
                              onClick={() =>
                                void requestSave(
                                  level,
                                  { kind: 'hookDelete', ...locate(entry) },
                                  { title: `Borrar hook de ${entry.event}`, confirmLabel: 'Borrar', danger: true }
                                )
                              }
                            >
                              <TrashIcon />
                            </button>
                          </Tooltip>
                        </span>
                      ) : (
                        <Tooltip content="Este hook no es un comando: se edita en la vista «JSON / texto crudo».">
                          <span className="shrink-0 text-[11px] text-dim">solo lectura</span>
                        </Tooltip>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}

          {inheritedGroups.length > 0 && (
            <>
              <div className="mt-2">
                <GroupTitle
                  title="Heredados"
                  tip="De los niveles de encima: se suman a los de aquí. Se editan en su nivel; aquí puedes dejar de usarlos o cambiarlos solo aquí."
                />
              </div>
              {inheritedGroups.map((group) => (
                <section
                  key={group.event}
                  aria-label={`${group.event} (heredados)`}
                  className={`overflow-hidden opacity-80 ${cardClass}`}
                >
                  <h3 className={`border-b border-line/70 px-4 py-2 font-mono text-muted ${headerGradient}`}>{group.event}</h3>
                  <ul>
                    {group.items.map(({ item }) => {
                      const struck = inheritedState(item) !== 'used'
                      return (
                        <li
                          key={inheritedKey(item)}
                          className="flex items-center gap-3 border-b border-line/70 px-4 py-2 last:border-b-0 hover:bg-hover/50"
                        >
                          <span
                            className={`w-24 shrink-0 truncate text-[11px] text-dim ${item.hook.matcher ? 'font-mono' : ''}`}
                          >
                            {item.hook.matcher || 'todos'}
                          </span>
                          <Tooltip content={<span className="font-mono">{hookSummary(item.hook.hook)}</span>} maxWidth={420}>
                            <span
                              className={`min-w-0 flex-1 truncate font-mono text-muted select-text ${struck ? 'line-through decoration-dim' : ''}`}
                            >
                              {hookSummary(item.hook.hook)}
                            </span>
                          </Tooltip>
                          <InheritedNote item={item} level={level} />
                          <InheritedActions
                            item={item}
                            level={level}
                            onCopyHere={() => setForm({ kind: 'copy', item })}
                          />
                        </li>
                      )
                    })}
                  </ul>
                </section>
              ))}
            </>
          )}

          <div className="mt-2">
            <GroupTitle
              title="Desactivados"
              tip="Al desactivar un hook, se quita del archivo y su copia queda aquí, en Orquesta, para reactivarlo."
            />
          </div>
          {disabled.length === 0 ? (
            <p className="text-dim">Ninguno.</p>
          ) : (
            <ul className={`overflow-hidden ${cardClass}`}>
              {disabled.map((d) => (
                <li key={d.id} className="flex items-center gap-3 border-b border-line/70 px-4 py-2 last:border-b-0 hover:bg-hover/50">
                  <span className="w-36 shrink-0 truncate text-[11px] text-dim">
                    <span className="font-mono">{d.event}</span> · {d.scope === 'shared' ? 'compartido' : 'solo yo'}
                  </span>
                  <span className={`w-24 shrink-0 truncate text-[11px] text-dim ${d.matcher ? 'font-mono' : ''}`}>
                    {d.matcher || 'todos'}
                  </span>
                  <Tooltip content={<span className="font-mono">{hookSummary(d.hook)}</span>} maxWidth={420}>
                    <span className="min-w-0 flex-1 truncate font-mono text-muted select-text">{hookSummary(d.hook)}</span>
                  </Tooltip>
                  <Tooltip content="Reactivar">
                    <button
                      type="button"
                      aria-label="Reactivar hook"
                      className={iconButton}
                      onClick={() =>
                        void requestSave(
                          level,
                          { kind: 'hookEnable', disabledId: d.id },
                          { title: `Reactivar hook de ${d.event}`, confirmLabel: 'Reactivar' }
                        )
                      }
                    >
                      <PlayIcon />
                    </button>
                  </Tooltip>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className={mode === 'raw' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <RawFileEditor key={scope} level={level} fileRef={{ kind: 'settings', scope }} json />
      </div>
      {form && (
        <HookFormDialog
          level={level}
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
  return <span className="shrink-0 font-mono text-[11px] text-dim">{flags.join(' · ')}</span>
}

function HookFormDialog({
  level,
  scope,
  target,
  onClose
}: {
  level: ConfigLevel
  scope: SettingsScope
  target: FormTarget
  onClose(): void
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const setOptOut = useSettingsStore((s) => s.setOptOut)
  const editing = target.kind === 'edit' ? target.entry : null
  const copying = target.kind === 'copy' ? target.item : null
  const [values, setValues] = useState<HookFormValues>(() =>
    editing ? hookFormFromEntry(editing) : copying ? hookFormFromEntry(copying.hook) : emptyHookForm()
  )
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
      level,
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
    // La copia manda aquí: el heredado deja de usarse en este nivel (si no, se ejecutarían los dos).
    if (outcome === 'applied' && copying && level.kind !== 'machine') {
      await setOptOut(level, 'hooks', copying.name, true)
    }
    if (outcome !== 'cancelled') onClose()
  }

  return (
    <Modal
      title={editing ? 'Editar hook' : copying ? 'Cambiar solo aquí' : 'Nuevo hook'}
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
                className={`${inputClass} font-mono`}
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
            <Field
              label="Matcher"
              tip={
                <>
                  Herramienta o patrón (<span className="font-mono">Edit|Write</span>). Vacío = todos.
                </>
              }
            >
              <input
                className={`${inputClass} font-mono`}
                value={values.matcher}
                placeholder="Edit|Write"
                onChange={(e) => update({ matcher: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Comando" tip="Se ejecuta en la shell; recibe el evento en JSON por la entrada estándar.">
            <CodeTextarea
              ariaLabel="Comando"
              value={values.command}
              onChange={(command) => update({ command })}
              minRows={3}
            />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Timeout (segundos)" tip="Vacío = el de Claude Code.">
              <input
                type="number"
                min={1}
                step={1}
                className={inputClass}
                value={values.timeout}
                onChange={(e) => update({ timeout: e.target.value })}
              />
            </Field>
            <div className="flex items-end pb-1.5">
              <Switch label="async (no espera a que termine)" checked={values.async} onChange={(async) => update({ async })}>
                <span className="text-muted">
                  <span className="font-mono">async</span> (no espera a que termine)
                </span>
              </Switch>
            </div>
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
