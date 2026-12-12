import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentDefaultsView, ConfigLevel } from '@shared/cascade'
import type { AgentDefaultsKey } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { errorMessage, machineApi } from '@renderer/lib/api'
import {
  defaultsFromForm,
  formFromDefaults,
  sameDefaultsForm,
  validateDefaultsForm,
  type AgentDefaultsForm
} from '@renderer/lib/agentDefaults'
import {
  editLevelDraft,
  isEmptyChange,
  levelDraftChange,
  levelDraftFromView,
  levelFieldState,
  resetLevelField,
  type LevelDefaultsDraft,
  type LevelFieldState
} from '@renderer/lib/levelDefaults'

/** Borrador de «Nuevos agentes»: vive en el modal para no perderse al cambiar de sección. */
export interface AgentDefaultsDraft {
  form: AgentDefaultsForm
  errors: string[]
  /** Distinto de lo guardado. */
  dirty: boolean
  /** Se acaba de guardar (hasta el siguiente cambio). */
  saved: boolean
  update(patch: Partial<AgentDefaultsForm>): void
  /** Valida y guarda; con errores, no guarda y los deja en `errors`. */
  save(): boolean
  /** Vuelve a lo guardado. */
  discard(): void
  /**
   * Por nivel (máquina, space o repo): de dónde sale cada campo y «↺ Usar el heredado». Sin ellos (Ajustes de la app
   * con un anfitrión anterior), los campos van sin más.
   */
  field?(key: AgentDefaultsKey): LevelFieldState
  reset?(key: AgentDefaultsKey): void
  /** Guardando (por nivel, el guardado va a su anfitrión). */
  saving?: boolean
}

export function useAgentDefaultsDraft(): AgentDefaultsDraft {
  const stored = useStore((s) => s.hostSettings.agentDefaults)
  const updateHostSettings = useStore((s) => s.updateHostSettings)
  const [form, setForm] = useState<AgentDefaultsForm>(() => formFromDefaults(stored))
  const [errors, setErrors] = useState<string[]>([])
  const [saved, setSaved] = useState(false)

  return {
    form,
    errors,
    dirty: !sameDefaultsForm(form, formFromDefaults(stored)),
    saved,
    update(patch) {
      setForm((f) => ({ ...f, ...patch }))
      setSaved(false)
    },
    save() {
      const problems = validateDefaultsForm(form)
      setErrors(problems)
      if (problems.length > 0) return false
      const defaults = defaultsFromForm(form)
      updateHostSettings({ agentDefaults: defaults })
      // Lo guardado, normalizado (p. ej. instrucciones vacías → las de serie): así no queda «sin guardar».
      setForm(formFromDefaults(defaults))
      setSaved(true)
      return true
    },
    discard() {
      setForm(formFromDefaults(stored))
      setErrors([])
      setSaved(false)
    }
  }
}

/** Estado del borrador de un nivel: la vista leída de main y lo editado. */
export interface LevelDefaultsState {
  /** null mientras carga. */
  view: AgentDefaultsView | null
  loadError: string | null
  draft: AgentDefaultsDraft | null
}

/**
 * Borrador de «Nuevos agentes» de un nivel (`agent-defaults:get-level` y `:set-level`). Cada campo se ve resuelto, con
 * su origen; al editarlo pasa a fijarse aquí y «↺» lo devuelve al heredado. En la máquina de esta ventana, lo guardado
 * se copia también a `hostSettings.agentDefaults` (lo usa el lanzamiento con un anfitrión sin cascada).
 */
export function useLevelDefaultsDraft(machineId: string, level: ConfigLevel): LevelDefaultsState {
  const levelText = JSON.stringify(level)
  const changeTick = useSettingsStore((s) => s.changeTick)
  const [view, setView] = useState<AgentDefaultsView | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draft, setDraft] = useState<LevelDefaultsDraft | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const dirty = view !== null && draft !== null && !isEmptyChange(levelDraftChange(view, draft))
  // Con cambios sin guardar, un cambio en disco no pisa el borrador.
  const dirtyRef = useRef(false)
  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty])

  const adopt = useCallback(
    (next: AgentDefaultsView) => {
      setView(next)
      setDraft(levelDraftFromView(next))
      if (next.level.kind === 'machine' && machineId === useStore.getState().localMachineId) {
        useStore.setState((s) => ({ hostSettings: { ...s.hostSettings, agentDefaults: next.resolved } }))
      }
    },
    [machineId]
  )

  // Al abrir y cuando cambian los archivos del nivel (en el repo, sus settings cuentan), salvo con cambios sin guardar.
  useEffect(() => {
    if (dirtyRef.current) return
    let cancelled = false
    machineApi(machineId)
      .agentDefaults.get(JSON.parse(levelText) as ConfigLevel)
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
  }, [machineId, levelText, changeTick, adopt])

  if (!view || !draft) return { view, loadError, draft: null }
  return {
    view,
    loadError,
    draft: {
      form: draft.form,
      errors,
      dirty,
      saved,
      saving,
      update(patch) {
        setDraft((d) => (d ? editLevelDraft(view, d, patch) : d))
        setSaved(false)
      },
      field: (key) => levelFieldState(view, draft, key),
      reset(key) {
        setDraft((d) => (d ? resetLevelField(view, d, key) : d))
        setSaved(false)
      },
      save() {
        const problems = validateDefaultsForm(draft.form)
        setErrors(problems)
        if (problems.length > 0) return false
        const change = levelDraftChange(view, draft)
        if (isEmptyChange(change)) return true
        setSaving(true)
        machineApi(machineId)
          .agentDefaults.set(view.level, change)
          .then((next) => {
            adopt(next)
            setSaved(true)
          })
          .catch((err: unknown) => setErrors([`No se pudo guardar: ${errorMessage(err)}`]))
          .finally(() => setSaving(false))
        return true
      },
      discard() {
        setDraft(levelDraftFromView(view))
        setErrors([])
        setSaved(false)
      }
    }
  }
}
