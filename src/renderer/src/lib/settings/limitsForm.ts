// Formulario «Límites y modelo»: variables `env` de los subagentes y `model` de la sesión.
import type { JsonValue } from '@shared/config'
import { SUBAGENT_ENV } from '@shared/config'
import { EFFORT_LEVELS } from '@shared/types'
import { isPlainObject } from './text'
import { MODEL_ID_RE } from './agentForm'

/** Todo como texto; '' = por defecto (sin clave). */
export interface LimitsFormValues {
  maxConcurrent: string
  maxDepth: string
  subagentModel: string
  subagentEffort: string
  model: string
}

export const MAX_CONCURRENT_RANGE = { min: 1, max: 20 } as const
export const MAX_DEPTH_RANGE = { min: 1, max: 5 } as const

function envValue(env: Record<string, unknown>, key: string): string {
  const value = env[key]
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

export function limitsFromSettings(settings: Record<string, unknown>): LimitsFormValues {
  const env = isPlainObject(settings.env) ? settings.env : {}
  const subagentModel = envValue(env, SUBAGENT_ENV.model)
  return {
    maxConcurrent: envValue(env, SUBAGENT_ENV.maxConcurrent),
    maxDepth: envValue(env, SUBAGENT_ENV.maxDepth),
    // `inherit` equivale a no definirlo.
    subagentModel: subagentModel === 'inherit' ? '' : subagentModel,
    subagentEffort: envValue(env, SUBAGENT_ENV.effort),
    model: typeof settings.model === 'string' ? settings.model : ''
  }
}

function positiveInt(text: string): boolean {
  return /^[1-9][0-9]*$/.test(text.trim())
}

export function validateLimits(values: LimitsFormValues): string[] {
  const errors: string[] = []
  if (values.maxConcurrent.trim() && !positiveInt(values.maxConcurrent))
    errors.push('Subagentes a la vez: un entero positivo, o por defecto.')
  if (values.maxDepth.trim() && !positiveInt(values.maxDepth))
    errors.push('Profundidad: un entero positivo, o por defecto.')
  if (values.subagentModel.trim() && !MODEL_ID_RE.test(values.subagentModel.trim()))
    errors.push('El modelo de los subagentes no es un ID válido.')
  if (values.subagentEffort && !(EFFORT_LEVELS as readonly string[]).includes(values.subagentEffort))
    errors.push('El esfuerzo de los subagentes no es válido.')
  if (values.model.trim() && !MODEL_ID_RE.test(values.model.trim()))
    errors.push('El modelo de la sesión no es un ID válido.')
  return errors
}

/** Cambios para `settingsSet`: solo lo que cambió. `env` va como texto; null = quitar. */
export function limitsChanges(
  initial: LimitsFormValues,
  values: LimitsFormValues
): { path: string[]; value: JsonValue }[] {
  const changes: { path: string[]; value: JsonValue }[] = []
  const env: [keyof LimitsFormValues, string][] = [
    ['maxConcurrent', SUBAGENT_ENV.maxConcurrent],
    ['maxDepth', SUBAGENT_ENV.maxDepth],
    ['subagentModel', SUBAGENT_ENV.model],
    ['subagentEffort', SUBAGENT_ENV.effort]
  ]
  for (const [field, name] of env) {
    const before = initial[field].trim()
    const after = values[field].trim()
    if (before !== after) changes.push({ path: ['env', name], value: after === '' ? null : after })
  }
  const modelBefore = initial.model.trim()
  const modelAfter = values.model.trim()
  if (modelBefore !== modelAfter) changes.push({ path: ['model'], value: modelAfter === '' ? null : modelAfter })
  return changes
}
