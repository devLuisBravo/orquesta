import { useState } from 'react'
import {
  DEFAULT_ORCHESTRATOR_INSTRUCTIONS,
  MODEL_ALIASES,
  PERMISSION_MODES,
  type EffortLevel,
  type IsolationMode,
  type PermissionMode
} from '@shared/types'
import { SUBAGENT_MODELS } from '@shared/config'
import { useStore } from '@renderer/state/store'
import {
  defaultsFromForm,
  formFromDefaults,
  MAX_CONCURRENT_RANGE,
  MAX_DEPTH_RANGE,
  validateDefaultsForm,
  type AgentDefaultsForm
} from '@renderer/lib/agentDefaults'
import { PERMISSION_LABELS } from '@renderer/lib/format'
import { CodeTextarea } from '../settings/CodeTextarea'
import { buttonClass, Card, cardClass, EffortSelect, ErrorList, Field, FieldGroup, headerGradient, inputClass, ModelPicker, Notice, Segmented, smallButton } from '../settings/ui'
import { Modal } from './Modal'

const ISOLATION_OPTIONS: { value: IsolationMode; label: string }[] = [
  { value: 'auto', label: 'Automático' },
  { value: 'always', label: 'Siempre' },
  { value: 'never', label: 'Nunca' }
]

const ISOLATION_HELP: Record<IsolationMode, string> = {
  auto: 'Solo si ya hay otro agente vivo en el mismo repo.',
  always: 'Cada agente nuevo trabaja en su propio worktree (si el repo tiene commits).',
  never: 'Todos trabajan en la carpeta del repo.'
}

const SUBAGENT_MODEL_ALIASES = SUBAGENT_MODELS.filter((m) => m !== 'inherit')

function range(min: number, max: number): number[] {
  return Array.from({ length: max - min + 1 }, (_, i) => min + i)
}

/** ⚙ app → Agentes nuevos: cómo nacen los agentes que se abren desde Orquesta, en cualquier proyecto. */
export function AgentDefaultsDialog(): React.JSX.Element | null {
  const open = useStore((s) => s.agentDefaultsOpen)
  if (!open) return null
  return <AgentDefaultsDialogContent />
}

function AgentDefaultsDialogContent(): React.JSX.Element {
  const setOpen = useStore((s) => s.setAgentDefaultsOpen)
  const updateSettings = useStore((s) => s.updateSettings)
  const [form, setForm] = useState<AgentDefaultsForm>(() =>
    formFromDefaults(useStore.getState().settings.agentDefaults)
  )
  const [errors, setErrors] = useState<string[]>([])
  const close = (): void => setOpen(false)

  function update(patch: Partial<AgentDefaultsForm>): void {
    setForm((f) => ({ ...f, ...patch }))
  }

  function save(): void {
    const problems = validateDefaultsForm(form)
    setErrors(problems)
    if (problems.length > 0) return
    updateSettings({ agentDefaults: defaultsFromForm(form) })
    close()
  }

  return (
    <Modal title="Agentes nuevos" subtitle="Cómo nacen los agentes que abres en Orquesta" onClose={close} width="w-[640px]">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <div className="flex max-h-[68vh] flex-col gap-5 overflow-y-auto px-5 py-5">
          <Notice>
            Se aplica a los agentes que abras desde ahora, en cualquier repositorio. Si un repo tiene su propio
            orquestador o límites en <code>.claude/settings.json</code>, mandan los del repo.
          </Notice>

          <Card title="Agente" help="Modelo, esfuerzo, permisos y aislamiento.">
            <div className="grid grid-cols-2 gap-4">
              <FieldGroup label="Modelo" help="El modelo del agente (--model).">
                <ModelPicker
                  ariaLabel="Modelo"
                  aliases={MODEL_ALIASES}
                  value={form.model}
                  onChange={(model) => update({ model })}
                  defaultLabel="El de Claude Code"
                />
              </FieldGroup>
              <Field label="Esfuerzo" help="Cuánto piensa antes de responder (--effort).">
                <EffortSelect
                  value={form.effort}
                  onChange={(effort) => update({ effort: effort as EffortLevel | '' })}
                  defaultLabel="El de Claude Code"
                />
              </Field>
            </div>

            <Field label="Permisos" help="Cómo pide permiso antes de actuar (--permission-mode).">
              <select
                className={inputClass}
                value={form.permissionMode}
                onChange={(e) => update({ permissionMode: e.target.value as PermissionMode | '' })}
              >
                <option value="">El de Claude Code (según los settings del repo)</option>
                {PERMISSION_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {PERMISSION_LABELS[mode]}
                  </option>
                ))}
              </select>
            </Field>

            <FieldGroup label="Aislar en worktree" help={ISOLATION_HELP[form.isolation]}>
              <div className="self-start">
                <Segmented
                  label="Aislar en worktree"
                  options={ISOLATION_OPTIONS}
                  value={form.isolation}
                  onChange={(isolation) => update({ isolation })}
                />
              </div>
            </FieldGroup>
          </Card>

          <label className={`flex cursor-pointer items-start gap-2.5 px-4 py-3.5 ${cardClass} ${headerGradient}`}>
            <input
              type="checkbox"
              role="switch"
              className="mt-0.5"
              checked={form.summary}
              onChange={(e) => update({ summary: e.target.checked })}
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-fg">Resumen al terminar</span>
              <span className="text-[11px] leading-snug text-dim">
                El agente acaba sus respuestas con una línea de resumen que ves en su tarjeta.
              </span>
            </span>
          </label>

          <div className={`flex flex-col ${cardClass}`}>
            <label
              className={`flex cursor-pointer items-start gap-2.5 rounded-t-lg border-b border-line/70 px-4 py-3.5 ${headerGradient}`}
            >
              <input
                type="checkbox"
                role="switch"
                className="mt-0.5"
                checked={form.orchestrate}
                onChange={(e) => update({ orchestrate: e.target.checked })}
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-fg">Modo orquestador</span>
                <span className="text-[11px] leading-snug text-dim">
                  El agente reparte el trabajo entre subagentes con estas instrucciones. Con el orquestador del repo
                  (--agent), mandan las suyas.
                </span>
              </span>
            </label>

            <fieldset disabled={!form.orchestrate} className="flex flex-col gap-4 p-4 disabled:opacity-50">
              <Field
                label="Instrucciones"
                help="Se añaden al prompt de sistema del agente (--append-system-prompt)."
              >
                <CodeTextarea
                  ariaLabel="Instrucciones del orquestador"
                  value={form.instructions}
                  onChange={(instructions) => update({ instructions })}
                  className="min-h-[180px]"
                />
              </Field>
              <div>
                <button
                  type="button"
                  className={smallButton}
                  disabled={form.instructions === DEFAULT_ORCHESTRATOR_INSTRUCTIONS}
                  onClick={() => update({ instructions: DEFAULT_ORCHESTRATOR_INSTRUCTIONS })}
                >
                  Restaurar las de serie
                </button>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <Field label="Subagentes a la vez" help="Cuántos puede tener en marcha al mismo tiempo.">
                  <select
                    className={inputClass}
                    value={form.maxConcurrentSubagents}
                    onChange={(e) => update({ maxConcurrentSubagents: e.target.value })}
                  >
                    <option value="">Sin límite propio</option>
                    {range(MAX_CONCURRENT_RANGE.min, MAX_CONCURRENT_RANGE.max).map((n) => (
                      <option key={n} value={String(n)}>
                        {n}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Niveles de anidamiento" help="Cuántos niveles de subagentes dentro de subagentes.">
                  <select
                    className={inputClass}
                    value={form.maxSpawnDepth}
                    onChange={(e) => update({ maxSpawnDepth: e.target.value })}
                  >
                    <option value="">El de Claude</option>
                    {range(MAX_DEPTH_RANGE.min, MAX_DEPTH_RANGE.max).map((n) => (
                      <option key={n} value={String(n)}>
                        {n}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <FieldGroup
                label="Modelo de los subagentes"
                help="Para los subagentes que no fijan uno propio. Por defecto heredan el del agente."
              >
                <ModelPicker
                  ariaLabel="Modelo de los subagentes"
                  aliases={SUBAGENT_MODEL_ALIASES}
                  value={form.subagentModel}
                  onChange={(subagentModel) => update({ subagentModel })}
                  defaultLabel="Heredan el del agente"
                />
              </FieldGroup>
            </fieldset>
          </div>

          <ErrorList errors={errors} />
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5">
          <button type="button" className={buttonClass.ghost} onClick={close}>
            Cancelar
          </button>
          <button type="submit" className={buttonClass.primary}>
            Guardar
          </button>
        </div>
      </form>
    </Modal>
  )
}
