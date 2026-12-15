// «Nuevos agentes» de una IA que no es Claude (hoy, Grok) en los ajustes de un nivel: modelo (texto libre), esfuerzo y
// permisos de su catálogo, con el origen de cada campo y «↺ Usar el heredado». Se guarda en `orquesta.json` del
// anfitrión (`provider-defaults:set-level`), sin diff: no es un archivo del repo.
import { useCallback, useEffect, useState } from 'react'
import type { ConfigLevel, DefaultsProviderId, ProviderDefaultsKey, ProviderDefaultsView } from '@shared/cascade'
import { PROVIDER_INFO, type AgentEffort, type AgentPermissionMode } from '@shared/providers'
import { errorMessage, machineApi } from '@renderer/lib/api'
import { AGENT_EFFORT_LABELS, AGENT_PERMISSION_LABELS } from '@renderer/lib/format'
import {
  editProviderDraft,
  isEmptyProviderChange,
  providerDraftChange,
  providerDraftFromView,
  providerFieldState,
  resetProviderField,
  type ProviderDefaultsDraft,
  type ProviderDefaultsForm
} from '@renderer/lib/settings/providerDefaults'
import { RestartIcon } from '../icons'
import { Block, SectionFrame, SettingRow } from '../appSettings/parts'
import { Tooltip } from '../ui/Tooltip'
import { buttonClass, ErrorList, iconButton, inputBase, Loading } from './ui'
import { Select } from '../ui/Select'

const FIELD = 'w-80 max-w-full'

const SUBTITLE: Record<ConfigLevel['kind'], string> = {
  machine: 'Cómo nacen los agentes que abras desde ahora en esta máquina.',
  space: 'Cambia solo lo que quieras para este space; lo demás viene de la máquina.',
  repo: 'Cambia solo lo que quieras para este repo; lo demás viene de encima.'
}

export function ProviderDefaultsSection({
  machineId,
  level,
  provider
}: {
  machineId: string
  level: ConfigLevel
  provider: DefaultsProviderId
}): React.JSX.Element {
  const levelText = JSON.stringify(level)
  const [view, setView] = useState<ProviderDefaultsView | null>(null)
  const [draft, setDraft] = useState<ProviderDefaultsDraft | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  const adopt = useCallback((next: ProviderDefaultsView) => {
    setView(next)
    setDraft(providerDraftFromView(next))
  }, [])

  useEffect(() => {
    let cancelled = false
    machineApi(machineId)
      .providerDefaults.get(provider, JSON.parse(levelText) as ConfigLevel)
      .then((next) => {
        if (cancelled) return
        setLoadError(null)
        adopt(next)
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [machineId, provider, levelText, adopt])

  if (!view || !draft) return <Loading error={loadError} />

  const info = PROVIDER_INFO[provider]
  const change = providerDraftChange(view, draft)
  const dirty = !isEmptyProviderChange(change)
  const form = draft.form

  function update(patch: Partial<ProviderDefaultsForm>): void {
    setDraft((d) => (d ? editProviderDraft(d, patch) : d))
    setSaved(false)
  }

  function save(): void {
    if (!view || !dirty) return
    setSaving(true)
    setErrors([])
    machineApi(machineId)
      .providerDefaults.set(provider, view.level, change)
      .then((next) => {
        adopt(next)
        setSaved(true)
      })
      .catch((err: unknown) => setErrors([`No se pudo guardar: ${errorMessage(err)}`]))
      .finally(() => setSaving(false))
  }

  /** Junto a cada campo: de dónde sale si se hereda, o «↺» si se fija aquí. */
  const origin = (key: ProviderDefaultsKey): React.JSX.Element | null => {
    const state = providerFieldState(view, draft, key)
    if (state.resetTip) {
      return (
        <Tooltip content={state.resetTip}>
          <button
            type="button"
            aria-label={state.resetTip}
            className={iconButton}
            onClick={() => {
              setDraft((d) => (d ? resetProviderField(view, d, key) : d))
              setSaved(false)
            }}
          >
            <RestartIcon className="size-3.5" />
          </button>
        </Tooltip>
      )
    }
    return state.origin ? <span className="text-[12px] text-dim">{state.origin}</span> : null
  }

  const [hint, hintTone] =
    errors.length > 0
      ? [errors[0], 'text-error']
      : dirty
        ? ['Cambios sin guardar', 'text-needs']
        : [saved ? 'Guardado' : 'Sin cambios', 'text-dim']

  const footer = (
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline bg-page px-8 py-3">
      <span className={`min-w-32 flex-1 truncate text-[12px] ${hintTone}`} aria-live="polite">
        {hint}
      </span>
      <button
        type="button"
        className={buttonClass.ghost}
        disabled={!dirty}
        onClick={() => {
          setDraft(providerDraftFromView(view))
          setErrors([])
        }}
      >
        Descartar
      </button>
      <button type="button" className={buttonClass.primary} disabled={!dirty || saving} onClick={save}>
        {saving ? 'Guardando…' : 'Guardar'}
      </button>
    </div>
  )

  const cli = `El de ${info.name}`

  return (
    <SectionFrame title="Nuevos agentes" subtitle={SUBTITLE[level.kind]} footer={footer}>
      <Block title="Agente">
        <SettingRow title="Modelo" tip="Vacío: el de su CLI.">
          <input
            aria-label="Modelo"
            className={`${inputBase} ${FIELD} font-mono`}
            value={form.model}
            placeholder="Por defecto"
            spellCheck={false}
            onChange={(e) => update({ model: e.target.value })}
          />
          {origin('model')}
        </SettingRow>
        <SettingRow title="Esfuerzo" tip="Cuánto piensa antes de responder.">
          <Select
            label="Esfuerzo"
            showLabel={false}
            value={form.effort}
            options={[{ value: '', label: cli }, ...info.efforts.map((effort) => ({ value: effort, label: AGENT_EFFORT_LABELS[effort] }))]}
            onChange={(effort) => update({ effort: effort as AgentEffort | '' })}
          />
          {origin('effort')}
        </SettingRow>
        <SettingRow title="Permisos" tip="Cómo pide permiso antes de actuar.">
          <Select
            label="Permisos"
            showLabel={false}
            value={form.permissionMode}
            options={[
              { value: '', label: cli },
              ...info.permissionModes.map((mode) => ({ value: mode, label: AGENT_PERMISSION_LABELS[mode] }))
            ]}
            onChange={(mode) => update({ permissionMode: mode as AgentPermissionMode | '' })}
          />
          {origin('permissionMode')}
        </SettingRow>
      </Block>
      <ErrorList errors={errors} />
    </SectionFrame>
  )
}
