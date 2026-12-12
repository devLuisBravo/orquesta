import { useEffect, useState } from 'react'
import { LEVEL_SETTINGS_SCOPES, type ConfigLevel, type ConfigLevelKind } from '@shared/cascade'
import type { ConfigFileSnapshot, SettingsScope } from '@shared/config'
import { SUBAGENT_MODELS } from '@shared/config'
import {
  limitsChanges,
  limitsFromSettings,
  MAX_CONCURRENT_RANGE,
  MAX_DEPTH_RANGE,
  validateLimits,
  type LimitsFormValues
} from '@renderer/lib/settings/limitsForm'
import { sameValues } from '@renderer/lib/settings/agentForm'
import { parseJsonObject } from '@renderer/lib/settings/text'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { scopeFileName } from '@renderer/lib/settings/sections'
import { Block, SettingRow, Switch } from '../appSettings/parts'
import { RawFileEditor } from './RawFileEditor'
import { useConfigFile } from './useConfigFile'
import {
  EffortSelect,
  ErrorList,
  ExternalChangeBanner,
  inputBase,
  Loading,
  ModelPicker,
  Notice,
  SaveBar,
  SectionHeader,
  Segmented,
  VIEW_MODES,
  type SegmentOption,
  type ViewMode
} from './ui'

/** Ámbito de `.claude/settings*.json`: etiqueta corta y el archivo en su tooltip (y en el subtítulo). */
export const SCOPE_OPTIONS: SegmentOption<SettingsScope>[] = [
  {
    value: 'shared',
    label: 'Compartido',
    tip: (
      <>
        <span className="font-mono">.claude/settings.json</span>: se versiona, lo usa todo el equipo.
      </>
    )
  },
  {
    value: 'local',
    label: 'Solo yo',
    tip: (
      <>
        <span className="font-mono">.claude/settings.local.json</span>: solo en este equipo, no se versiona.
      </>
    )
  }
]

/** Los ámbitos de un nivel: fuera del repo, solo el compartido (no hay «Solo yo»). */
export function levelScopeOptions(kind: ConfigLevelKind): SegmentOption<SettingsScope>[] {
  return SCOPE_OPTIONS.filter((o) => LEVEL_SETTINGS_SCOPES[kind].includes(o.value))
}

/** El archivo del ámbito, en mono (subtítulo de Límites y Hooks). */
export function ScopeFile({ scope }: { scope: SettingsScope }): React.JSX.Element {
  return <span className="font-mono">.claude/{scopeFileName(scope)}</span>
}

const SESSION_MODELS = SUBAGENT_MODELS.filter((m) => m !== 'inherit')

/** «Límites y modelo»: el settings del repo (en el space y la máquina, lo mismo va en «Nuevos agentes»). */
export function LimitsSection({ level }: { level: ConfigLevel }): React.JSX.Element {
  const [scope, setScope] = useState<SettingsScope>('shared')
  const [mode, setMode] = useState<ViewMode>('form')
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="Límites y modelo"
        tip="Subagentes y modelo de las sesiones de Claude de este proyecto."
        subtitle={<ScopeFile scope={scope} />}
      >
        <Segmented label="Ámbito" value={scope} onChange={setScope} options={levelScopeOptions(level.kind)} />
        <Segmented label="Vista" value={mode} onChange={setMode} options={VIEW_MODES} />
      </SectionHeader>
      <div className={mode === 'form' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <LimitsEditor key={scope} level={level} scope={scope} />
      </div>
      <div className={mode === 'raw' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <RawFileEditor key={scope} level={level} fileRef={{ kind: 'settings', scope }} json />
      </div>
    </div>
  )
}

function LimitsEditor({ level, scope }: { level: ConfigLevel; scope: SettingsScope }): React.JSX.Element {
  const file = useConfigFile(level, { kind: 'settings', scope })
  if (!file.snap) return <Loading error={file.error} />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {file.external && <ExternalChangeBanner onReload={() => void file.reload()} onKeep={file.keepMine} />}
      <LimitsForm
        key={file.version}
        level={level}
        scope={scope}
        snap={file.snap}
        onDirty={file.setDirty}
        onReload={file.reload}
      />
    </div>
  )
}

function LimitsForm({
  level,
  scope,
  snap,
  onDirty,
  onReload
}: {
  level: ConfigLevel
  scope: SettingsScope
  snap: ConfigFileSnapshot
  onDirty(dirty: boolean): void
  onReload(): Promise<void>
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const [parsed] = useState(() => parseJsonObject(snap.content))
  const [initial] = useState<LimitsFormValues>(() => limitsFromSettings(parsed.ok ? parsed.value : {}))
  const [values, setValues] = useState(initial)
  const [errors, setErrors] = useState<string[]>([])
  const dirty = !sameValues(initial, values)

  useEffect(() => onDirty(dirty), [dirty, onDirty])

  if (!parsed.ok) {
    return (
      <div className="px-6 py-5">
        <Notice tone="error">
          <code>{snap.relPath}</code>: {parsed.error} Corrígelo en la vista «JSON / texto crudo».
        </Notice>
      </div>
    )
  }

  function update(patch: Partial<LimitsFormValues>): void {
    setValues((v) => ({ ...v, ...patch }))
  }

  async function save(): Promise<void> {
    const problems = validateLimits(values)
    setErrors(problems)
    if (problems.length > 0) return
    const outcome = await requestSave(
      level,
      { kind: 'settingsSet', scope, changes: limitsChanges(initial, values) },
      { title: `Guardar ${snap.relPath}` }
    )
    if (outcome !== 'cancelled') await onReload()
  }

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="flex max-w-2xl flex-col gap-4">
          {!snap.exists && (
            <Notice>
              <code>{snap.relPath}</code> no existe: se creará al guardar.
            </Notice>
          )}
          <Block title="Subagentes" tip="Cuántos a la vez, hasta qué profundidad y con qué modelo y esfuerzo.">
            <NumberSetting
              title="A la vez"
              label="Subagentes a la vez"
              tip="Subagentes a la vez en una sesión. Por defecto, al menos 20."
              value={values.maxConcurrent}
              onChange={(maxConcurrent) => update({ maxConcurrent })}
              range={MAX_CONCURRENT_RANGE}
              suggested={MAX_CONCURRENT_RANGE.max}
              defaultLabel="Por defecto"
            />
            <NumberSetting
              title="Profundidad"
              label="Profundidad de anidamiento"
              tip="Niveles de subagentes por debajo de la conversación. Con 1, los subagentes no lanzan otros."
              value={values.maxDepth}
              onChange={(maxDepth) => update({ maxDepth })}
              range={MAX_DEPTH_RANGE}
              suggested={3}
              defaultLabel="Por defecto (3)"
            />
            <SettingRow title="Modelo" tip="Para los subagentes que no fijan el suyo." tipLabel="Más información: Modelo de los subagentes">
              <div className="w-72 max-w-full">
                <ModelPicker
                  ariaLabel="Modelo de los subagentes"
                  value={values.subagentModel}
                  onChange={(subagentModel) => update({ subagentModel })}
                  defaultLabel="Por defecto (inherit)"
                  aliases={SESSION_MODELS}
                />
              </div>
            </SettingRow>
            <SettingRow title="Esfuerzo" tip="Esfuerzo por defecto de los subagentes." tipLabel="Más información: Esfuerzo de los subagentes">
              <div className="w-72 max-w-full">
                <EffortSelect
                  ariaLabel="Esfuerzo de los subagentes"
                  value={values.subagentEffort}
                  onChange={(subagentEffort) => update({ subagentEffort })}
                  defaultLabel="Por defecto"
                />
              </div>
            </SettingRow>
          </Block>
          <Block
            title="Sesión"
            tip={
              <>
                Las sesiones de Claude que abres en este proyecto. El esfuerzo de la sesión se elige al lanzar cada
                agente en Orquesta (los modelos 5.5 ignoran <span className="font-mono">effortLevel</span>; sigue
                disponible en la vista cruda).
              </>
            }
          >
            <SettingRow
              title="Modelo"
              tip="Modelo de las sesiones de Claude en este proyecto. Necesita una sesión nueva."
              tipLabel="Más información: Modelo de la sesión"
            >
              <div className="w-72 max-w-full">
                <ModelPicker
                  ariaLabel="Modelo de la sesión"
                  value={values.model}
                  onChange={(model) => update({ model })}
                  defaultLabel="Por defecto"
                  aliases={SESSION_MODELS}
                />
              </div>
            </SettingRow>
          </Block>
          <ErrorList errors={errors} />
        </div>
      </div>
      <SaveBar
        dirty={dirty}
        disabled={!dirty}
        onDiscard={() => {
          setValues(initial)
          setErrors([])
        }}
        onSave={() => void save()}
      />
    </>
  )
}

function NumberSetting({
  title,
  label,
  tip,
  value,
  onChange,
  range,
  defaultLabel,
  suggested
}: {
  /** Lo que se ve en la fila (dentro de su bloque). */
  title: string
  /** Nombre completo, para los nombres accesibles. */
  label: string
  tip: string
  value: string
  onChange(value: string): void
  range: { min: number; max: number }
  defaultLabel: string
  /** Valor al quitar «por defecto». */
  suggested: number
}): React.JSX.Element {
  const isDefault = value.trim() === ''
  const numeric = Number(value)
  const sliderValue = Number.isFinite(numeric) ? Math.min(range.max, Math.max(range.min, numeric)) : range.min
  return (
    <SettingRow title={title} tip={tip} tipLabel={`Más información: ${label}`} tipBesideTitle>
      {/* El interruptor, en un hueco fijo: las barras de las filas empiezan a la misma altura. */}
      <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex w-[7.5rem] shrink-0">
          <Switch
            label={`${label}: ${defaultLabel.toLowerCase()}`}
            checked={isDefault}
            onChange={(checked) => onChange(checked ? '' : String(suggested))}
          >
            <span className="whitespace-nowrap text-muted">{defaultLabel}</span>
          </Switch>
        </span>
        <div className="flex min-w-[10rem] flex-1 items-center gap-3">
          <input
            type="range"
            aria-label={label}
            min={range.min}
            max={range.max}
            step={1}
            disabled={isDefault}
            value={sliderValue}
            onChange={(e) => onChange(e.target.value)}
            className="min-w-0 flex-1 accent-accent disabled:opacity-40"
          />
          <input
            type="number"
            aria-label={`${label} (número)`}
            min={range.min}
            step={1}
            disabled={isDefault}
            value={isDefault ? '' : value}
            placeholder="—"
            onChange={(e) => onChange(e.target.value)}
            className={`${inputBase} w-20 shrink-0`}
          />
        </div>
      </div>
    </SettingRow>
  )
}
