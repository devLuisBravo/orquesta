import {
  DEFAULT_ORCHESTRATOR_INSTRUCTIONS,
  MODEL_ALIASES,
  PERMISSION_MODES,
  type AgentDefaultsKey,
  type EffortLevel,
  type IsolationMode,
  type PermissionMode
} from '@shared/types'
import { SUBAGENT_MODELS } from '@shared/config'
import { MAX_CONCURRENT_RANGE, MAX_DEPTH_RANGE } from '@renderer/lib/agentDefaults'
import { PERMISSION_LABELS } from '@renderer/lib/format'
import { RestartIcon } from '../icons'
import { CodeTextarea } from '../settings/CodeTextarea'
import { buttonClass, EffortSelect, ErrorList, iconButton, inputBase, ModelPicker, Segmented, smallButton } from '../settings/ui'
import { Tooltip } from '../ui/Tooltip'
import { Block, SectionFrame, SettingRow } from './parts'
import type { AgentDefaultsDraft } from './useAgentDefaultsDraft'

const ISOLATION_OPTIONS: { value: IsolationMode; label: string }[] = [
  { value: 'auto', label: 'Automático' },
  { value: 'always', label: 'Siempre' },
  { value: 'never', label: 'Nunca' }
]

const ISOLATION_HELP =
  'Automático: solo si ya hay otro agente vivo en el mismo repo.\n' +
  'Siempre: cada agente nuevo trabaja en su propio worktree (si el repo tiene commits).\n' +
  'Nunca: todos trabajan en la carpeta del repo.'

const SUBAGENT_MODEL_ALIASES = SUBAGENT_MODELS.filter((m) => m !== 'inherit')

const FORM_ID = 'agent-defaults-form'

/** Ancho de los selectores de la sección. */
const FIELD = 'w-80 max-w-full'

function range(min: number, max: number): number[] {
  return Array.from({ length: max - min + 1 }, (_, i) => min + i)
}

/** Los controles de un bloque apagado: deshabilitados, pero su «?» sigue a mano. */
function Controls({ disabled, children }: { disabled: boolean; children: React.ReactNode }): React.JSX.Element {
  return (
    <fieldset disabled={disabled} className="contents">
      {children}
    </fieldset>
  )
}

/**
 * Por nivel, junto a cada campo: de dónde sale si se hereda («del space self»), «↺» si se fija aquí, o por qué no se
 * cambia (lo fija un settings.json). Nada sin niveles.
 */
function FieldOrigin({ draft, field }: { draft: AgentDefaultsDraft; field: AgentDefaultsKey }): React.JSX.Element | null {
  const state = draft.field?.(field)
  if (!state) return null
  if (state.locked) {
    return (
      <Tooltip content={state.lockedTip}>
        <span className="text-[11px] text-dim">{state.origin}</span>
      </Tooltip>
    )
  }
  if (state.resetTip) {
    return (
      <Tooltip content={state.resetTip}>
        <button
          type="button"
          aria-label={state.resetTip}
          className={iconButton}
          onClick={() => draft.reset?.(field)}
        >
          <RestartIcon className="size-3.5" />
        </button>
      </Tooltip>
    )
  }
  return state.origin ? <span className="text-[11px] text-dim">{state.origin}</span> : null
}

/** Lo fija un settings.json que manda: el control no se cambia aquí. */
const isLocked = (draft: AgentDefaultsDraft, field: AgentDefaultsKey): boolean => draft.field?.(field).locked === true

/**
 * «Nuevos agentes»: cómo nacen los agentes que se abren desde Orquesta. En Ajustes de la app (anfitrión sin niveles),
 * para cualquier proyecto; en los ajustes de la máquina, de un space o de un repo, con el origen de cada campo.
 */
export function AgentDefaultsSection({
  draft,
  subtitle = 'Se aplica a los agentes que abras desde ahora, en cualquier repositorio.'
}: {
  draft: AgentDefaultsDraft
  subtitle?: React.ReactNode
}): React.JSX.Element {
  const { form, update } = draft
  const off = !form.orchestrate
  // Con errores, el primero a la vista junto a «Guardar» (la lista completa queda al final del formulario).
  const [hint, hintTone] =
    draft.errors.length > 0
      ? [`No se guardó: ${draft.errors[0]}`, 'text-danger']
      : draft.dirty
        ? ['Cambios sin guardar', 'text-warn']
        : [draft.saved ? 'Guardado' : 'Sin cambios', 'text-dim']

  const footer = (
    <div className="flex items-center gap-2 border-t border-line bg-panel px-6 py-3 shadow-[inset_0_1px_0_0_rgb(255_255_255/0.04)]">
      <span className={`min-w-0 flex-1 truncate text-[11px] ${hintTone}`} aria-live="polite">
        {hint}
      </span>
      <button type="button" className={buttonClass.ghost} disabled={!draft.dirty} onClick={draft.discard}>
        Descartar
      </button>
      <button type="submit" form={FORM_ID} className={buttonClass.primary} disabled={draft.saving === true}>
        {draft.saving ? 'Guardando…' : 'Guardar'}
      </button>
    </div>
  )

  return (
    <SectionFrame title="Nuevos agentes" subtitle={subtitle} footer={footer}>
      <form
        id={FORM_ID}
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          draft.save()
        }}
      >
        <Block title="Agente">
          <SettingRow
            title="Modelo"
            tip={
              <>
                El modelo del agente (<code>--model</code>).
              </>
            }
          >
            <Controls disabled={isLocked(draft, 'model')}>
              <div className={FIELD}>
                <ModelPicker
                  ariaLabel="Modelo"
                  aliases={MODEL_ALIASES}
                  value={form.model}
                  onChange={(model) => update({ model })}
                  defaultLabel="El de Claude Code"
                />
              </div>
            </Controls>
            <FieldOrigin draft={draft} field="model" />
          </SettingRow>
          <SettingRow
            title="Esfuerzo"
            tip={
              <>
                Cuánto piensa antes de responder (<code>--effort</code>).
              </>
            }
          >
            <Controls disabled={isLocked(draft, 'effort')}>
              <div className={FIELD}>
                <EffortSelect
                  ariaLabel="Esfuerzo"
                  value={form.effort}
                  onChange={(effort) => update({ effort: effort as EffortLevel | '' })}
                  defaultLabel="El de Claude Code"
                />
              </div>
            </Controls>
            <FieldOrigin draft={draft} field="effort" />
          </SettingRow>
          <SettingRow
            title="Permisos"
            tip={
              <>
                Cómo pide permiso antes de actuar (<code>--permission-mode</code>).
              </>
            }
          >
            <select
              aria-label="Permisos"
              className={`${inputBase} ${FIELD}`}
              value={form.permissionMode}
              disabled={isLocked(draft, 'permissionMode')}
              onChange={(e) => update({ permissionMode: e.target.value as PermissionMode | '' })}
            >
              <option value="">El de Claude Code (según los settings del repo)</option>
              {PERMISSION_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {PERMISSION_LABELS[mode]}
                </option>
              ))}
            </select>
            <FieldOrigin draft={draft} field="permissionMode" />
          </SettingRow>
          <SettingRow title="Aislar en worktree" tip={ISOLATION_HELP}>
            <Segmented
              label="Aislar en worktree"
              options={ISOLATION_OPTIONS}
              value={form.isolation}
              onChange={(isolation) => update({ isolation })}
            />
            <FieldOrigin draft={draft} field="isolation" />
          </SettingRow>
        </Block>

        <Block
          title="Resumen al terminar"
          tip="El agente acaba sus respuestas con una línea de resumen que ves en su tarjeta."
          toggle={{ checked: form.summary, onChange: (summary) => update({ summary }) }}
          actions={<FieldOrigin draft={draft} field="summary" />}
        />

        <Block
          title="Modo orquestador"
          tip={
            <>
              El agente reparte el trabajo entre subagentes con estas instrucciones. Con el orquestador del repo (
              <code>--agent</code>), mandan las suyas.{'\n'}Si un repo tiene su propio orquestador o límites en{' '}
              <code>.claude/settings.json</code>, mandan los del repo.
            </>
          }
          toggle={{ checked: form.orchestrate, onChange: (orchestrate) => update({ orchestrate }) }}
          actions={<FieldOrigin draft={draft} field="orchestrate" />}
        >
          <SettingRow
            title="Instrucciones"
            disabled={off}
            tip={
              <>
                Se añaden al prompt de sistema del agente (<code>--append-system-prompt</code>).
              </>
            }
            tipBesideTitle
          >
            <Controls disabled={off}>
              <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
                <CodeTextarea
                  ariaLabel="Instrucciones del orquestador"
                  value={form.instructions}
                  onChange={(instructions) => update({ instructions })}
                  className="min-h-[150px]"
                />
                <span className="flex items-center gap-2.5">
                  <button
                    type="button"
                    className={smallButton}
                    disabled={form.instructions === DEFAULT_ORCHESTRATOR_INSTRUCTIONS}
                    onClick={() => update({ instructions: DEFAULT_ORCHESTRATOR_INSTRUCTIONS })}
                  >
                    Restaurar las de serie
                  </button>
                  <FieldOrigin draft={draft} field="instructions" />
                </span>
              </div>
            </Controls>
          </SettingRow>
          <SettingRow title="Subagentes a la vez" disabled={off} tip="Cuántos puede tener en marcha al mismo tiempo.">
            <Controls disabled={off}>
              <select
                aria-label="Subagentes a la vez"
                className={`${inputBase} w-44`}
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
              <FieldOrigin draft={draft} field="maxConcurrentSubagents" />
            </Controls>
          </SettingRow>
          <SettingRow
            title="Niveles de anidamiento"
            disabled={off}
            tip="Cuántos niveles de subagentes dentro de subagentes."
          >
            <Controls disabled={off}>
              <select
                aria-label="Niveles de anidamiento"
                className={`${inputBase} w-44`}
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
              <FieldOrigin draft={draft} field="maxSpawnDepth" />
            </Controls>
          </SettingRow>
          <SettingRow
            title="Modelo de los subagentes"
            disabled={off}
            tip="Para los subagentes que no fijan uno propio. Por defecto heredan el del agente."
          >
            <Controls disabled={off}>
              <div className={FIELD}>
                <ModelPicker
                  ariaLabel="Modelo de los subagentes"
                  aliases={SUBAGENT_MODEL_ALIASES}
                  value={form.subagentModel}
                  onChange={(subagentModel) => update({ subagentModel })}
                  defaultLabel="Heredan el del agente"
                />
              </div>
              <FieldOrigin draft={draft} field="subagentModel" />
            </Controls>
          </SettingRow>
        </Block>

        <ErrorList errors={draft.errors} />
      </form>
    </SectionFrame>
  )
}
