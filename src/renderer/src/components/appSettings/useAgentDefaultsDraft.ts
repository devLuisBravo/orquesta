import { useState } from 'react'
import { useStore } from '@renderer/state/store'
import {
  defaultsFromForm,
  formFromDefaults,
  sameDefaultsForm,
  validateDefaultsForm,
  type AgentDefaultsForm
} from '@renderer/lib/agentDefaults'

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
