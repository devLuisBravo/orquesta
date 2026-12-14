// «Nuevos agentes» de una IA que no es Claude (hoy, Grok) en los ajustes de un nivel: el borrador, de dónde sale cada
// campo, «↺ Usar el heredado», lo que se guarda (`ProviderDefaultsChange`) y lo que rellena el diálogo de nuevo agente.
// Puro: sin DOM ni store.
import {
  PROVIDER_DEFAULTS_KEYS,
  type DefaultsProviderId,
  type ProviderAgentDefaults,
  type ProviderAgentDefaultsPatch,
  type ProviderDefaultsChange,
  type ProviderDefaultsKey,
  type ProviderDefaultsOrigin,
  type ProviderDefaultsView
} from '@shared/cascade'
import { PROVIDER_INFO, type AgentEffort, type AgentPermissionMode, type ProviderId } from '@shared/providers'
import { AGENT_EFFORT_LABELS, AGENT_PERMISSION_LABELS } from '../format'
import { originText } from '../levelDefaults'

/** El formulario: '' = lo de su CLI. */
export interface ProviderDefaultsForm {
  model: string
  effort: AgentEffort | ''
  permissionMode: AgentPermissionMode | ''
}

export interface ProviderDefaultsDraft {
  form: ProviderDefaultsForm
  /** Campos que fija este nivel; los demás se heredan. */
  own: ProviderDefaultsKey[]
}

const hasKey = (patch: ProviderAgentDefaultsPatch, key: ProviderDefaultsKey): boolean =>
  Object.hasOwn(patch, key) && patch[key] !== undefined

export function providerFormFromDefaults(values: ProviderAgentDefaults): ProviderDefaultsForm {
  return { model: values.model ?? '', effort: values.effort ?? '', permissionMode: values.permissionMode ?? '' }
}

export function providerDefaultsFromForm(form: ProviderDefaultsForm): ProviderAgentDefaults {
  const model = form.model.trim()
  return { model: model || null, effort: form.effort || null, permissionMode: form.permissionMode || null }
}

export function providerDraftFromView(view: ProviderDefaultsView): ProviderDefaultsDraft {
  return {
    form: providerFormFromDefaults(view.resolved),
    own: PROVIDER_DEFAULTS_KEYS.filter((key) => hasKey(view.own, key))
  }
}

/** Editar campos: pasan a fijarse en este nivel. */
export function editProviderDraft(draft: ProviderDefaultsDraft, patch: Partial<ProviderDefaultsForm>): ProviderDefaultsDraft {
  const keys = PROVIDER_DEFAULTS_KEYS.filter((key) => Object.hasOwn(patch, key))
  if (keys.length === 0) return draft
  return {
    form: { ...draft.form, ...patch },
    own: PROVIDER_DEFAULTS_KEYS.filter((key) => draft.own.includes(key) || keys.includes(key))
  }
}

/** «↺ Usar el heredado»: deja de fijarse aquí y vuelve a verse el de encima (en la máquina, el de su CLI). */
export function resetProviderField(
  view: ProviderDefaultsView,
  draft: ProviderDefaultsDraft,
  key: ProviderDefaultsKey
): ProviderDefaultsDraft {
  const inherited = providerFormFromDefaults(view.inherited)
  return { form: { ...draft.form, [key]: inherited[key] }, own: draft.own.filter((k) => k !== key) }
}

/** Lo que se guarda: los campos propios que cambian y los que dejan de ser propios. */
export function providerDraftChange(view: ProviderDefaultsView, draft: ProviderDefaultsDraft): ProviderDefaultsChange {
  const values = providerDefaultsFromForm(draft.form)
  const set: ProviderAgentDefaultsPatch = {}
  for (const key of draft.own) {
    if (hasKey(view.own, key) && view.own[key] === values[key]) continue
    Object.assign(set, { [key]: values[key] })
  }
  const unset = PROVIDER_DEFAULTS_KEYS.filter((key) => hasKey(view.own, key) && !draft.own.includes(key))
  return { set, unset }
}

export function isEmptyProviderChange(change: ProviderDefaultsChange): boolean {
  return Object.keys(change.set).length === 0 && change.unset.length === 0
}

/** «El de Grok». */
export function providerCliText(provider: ProviderId): string {
  return `el de ${PROVIDER_INFO[provider].name}`
}

/** De dónde sale un valor: «del space self», «de la máquina»… y, sin nivel que lo fije, «de Grok». */
export function providerOriginText(provider: ProviderId, origin: ProviderDefaultsOrigin, spaceName: string | null): string {
  return origin === 'cli' ? `de ${PROVIDER_INFO[provider].name}` : originText(origin, spaceName)
}

/** Un valor en pocas palabras (tooltips de «↺»). */
export function providerValueText(provider: ProviderId, key: ProviderDefaultsKey, value: string | null): string {
  if (!value) return providerCliText(provider)
  if (key === 'effort') return (AGENT_EFFORT_LABELS[value as AgentEffort] ?? value).toLowerCase()
  if (key === 'permissionMode') {
    const label = AGENT_PERMISSION_LABELS[value as AgentPermissionMode] ?? value
    return (label.split(' (')[0] ?? label).toLowerCase()
  }
  return value
}

/** Cómo se ve un campo en el formulario de un nivel. */
export interface ProviderFieldState {
  own: boolean
  /** De dónde sale si no es propio; null si es propio. */
  origin: string | null
  /** «↺ Usar el heredado» con lo que quedaría; null si no hay qué quitar. */
  resetTip: string | null
}

export function providerFieldState(
  view: ProviderDefaultsView,
  draft: ProviderDefaultsDraft,
  key: ProviderDefaultsKey
): ProviderFieldState {
  const own = draft.own.includes(key)
  if (!own) {
    return { own: false, origin: providerOriginText(view.provider, view.origin[key], view.spaceName), resetTip: null }
  }
  const machine = view.level.kind === 'machine'
  const inherited = view.inherited[key]
  const value = providerDefaultsFromForm(draft.form)[key]
  // En la máquina, ↺ solo si no es ya lo de su CLI.
  if (machine && value === inherited) return { own: true, origin: null, resetTip: null }
  const from = providerOriginText(view.provider, view.inheritedOrigin[key], view.spaceName)
  const what = providerValueText(view.provider, key, inherited)
  return {
    own: true,
    origin: null,
    resetTip: machine ? `Usar ${what}` : `Usar el heredado: ${what} (${from})`
  }
}

/**
 * Modelo, esfuerzo y permisos de partida en el diálogo de nuevo agente con esa IA: lo resuelto para el repo, sin lo
 * que su catálogo no admita.
 */
export function providerLaunchChoices(
  provider: DefaultsProviderId,
  resolved: ProviderAgentDefaults
): { model: string | null; effort: AgentEffort | null; permissionMode: AgentPermissionMode | null } {
  const info = PROVIDER_INFO[provider]
  return {
    model: resolved.model?.trim() || null,
    effort: resolved.effort && info.efforts.includes(resolved.effort) ? resolved.effort : null,
    permissionMode:
      resolved.permissionMode && info.permissionModes.includes(resolved.permissionMode) ? resolved.permissionMode : null
  }
}

/** «Usar como predeterminado» en el diálogo: los tres campos, fijados en la máquina (null = lo de su CLI). */
export function providerSaveAsDefault(choices: ProviderAgentDefaults): ProviderDefaultsChange {
  return {
    set: { model: choices.model?.trim() || null, effort: choices.effort, permissionMode: choices.permissionMode },
    unset: []
  }
}
