// Predeterminados de los agentes nuevos (Ajustes de la app → Nuevos agentes): formulario ↔ `AgentDefaults`.
import {
  DEFAULT_ORCHESTRATOR_INSTRUCTIONS,
  EFFORT_LEVELS,
  ISOLATION_MODES,
  PERMISSION_MODES,
  type AgentDefaults,
  type EffortLevel,
  type IsolationMode,
  type PermissionMode
} from '@shared/types'
import { ORCHESTRATOR_TEMPLATE } from '@shared/config'
import {
  LINKS_MAX_AGENTS_RANGE,
  LINKS_MAX_DEPTH_RANGE,
  type LinksSee,
  type LinksSend,
  type LinksSpawn,
  type LinksSpawnWhere
} from '@shared/agentLinks'
import { MODEL_ID_RE } from './settings/agentForm'

export const MAX_CONCURRENT_RANGE = { min: 1, max: 10 } as const
export const MAX_DEPTH_RANGE = { min: 1, max: 5 } as const

/** Valores del formulario: '' = «el de Claude Code» / «sin límite propio» / «heredan». */
export interface AgentDefaultsForm {
  model: string
  effort: EffortLevel | ''
  permissionMode: PermissionMode | ''
  isolation: IsolationMode
  orchestrate: boolean
  instructions: string
  maxConcurrentSubagents: string
  maxSpawnDepth: string
  /** '' = heredan el modelo del agente. */
  subagentModel: string
  /** «Resumen al terminar». */
  summary: boolean
  /** «Agentes que se coordinan». */
  linksEnabled: boolean
  linksSee: LinksSee
  linksSend: LinksSend
  linksSpawn: LinksSpawn
  linksSpawnWhere: LinksSpawnWhere
  linksMaxAgents: string
  linksMaxDepth: string
}

export function formFromDefaults(d: AgentDefaults): AgentDefaultsForm {
  return {
    model: d.model ?? '',
    effort: d.effort ?? '',
    permissionMode: d.permissionMode ?? '',
    isolation: d.isolation,
    orchestrate: d.orchestrate,
    instructions: d.instructions,
    maxConcurrentSubagents: d.maxConcurrentSubagents === null ? '' : String(d.maxConcurrentSubagents),
    maxSpawnDepth: d.maxSpawnDepth === null ? '' : String(d.maxSpawnDepth),
    subagentModel: d.subagentModel ?? '',
    summary: d.summary,
    linksEnabled: d.linksEnabled,
    linksSee: d.linksSee,
    linksSend: d.linksSend,
    linksSpawn: d.linksSpawn,
    linksSpawnWhere: d.linksSpawnWhere,
    linksMaxAgents: String(d.linksMaxAgents),
    linksMaxDepth: String(d.linksMaxDepth)
  }
}

/** Mismos valores en todos los campos (para saber si hay cambios sin guardar). */
export function sameDefaultsForm(a: AgentDefaultsForm, b: AgentDefaultsForm): boolean {
  return (Object.keys(a) as (keyof AgentDefaultsForm)[]).every((key) => a[key] === b[key])
}

function intInRange(value: string, range: { min: number; max: number }): number | null {
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const n = Number(trimmed)
  return n >= range.min && n <= range.max ? n : null
}

function optionalModel(value: string): string | null {
  const model = value.trim()
  return model === '' || model === 'inherit' ? null : model
}

/** Errores en español; vacío si el formulario se puede guardar. */
export function validateDefaultsForm(form: AgentDefaultsForm): string[] {
  const errors: string[] = []
  const model = form.model.trim()
  if (model !== '' && !MODEL_ID_RE.test(model)) errors.push('El modelo no es un ID válido.')
  const subModel = form.subagentModel.trim()
  if (subModel !== '' && !MODEL_ID_RE.test(subModel)) errors.push('El modelo de los subagentes no es un ID válido.')
  if (form.effort !== '' && !EFFORT_LEVELS.includes(form.effort)) errors.push('Esfuerzo desconocido.')
  if (form.permissionMode !== '' && !PERMISSION_MODES.includes(form.permissionMode)) {
    errors.push('Modo de permisos desconocido.')
  }
  if (!ISOLATION_MODES.includes(form.isolation)) errors.push('Modo de aislamiento desconocido.')
  if (form.orchestrate && form.instructions.trim() === '') {
    errors.push('Las instrucciones del orquestador no pueden estar vacías.')
  }
  if (form.maxConcurrentSubagents.trim() !== '' && intInRange(form.maxConcurrentSubagents, MAX_CONCURRENT_RANGE) === null) {
    errors.push(`Subagentes a la vez: de ${MAX_CONCURRENT_RANGE.min} a ${MAX_CONCURRENT_RANGE.max}.`)
  }
  if (form.maxSpawnDepth.trim() !== '' && intInRange(form.maxSpawnDepth, MAX_DEPTH_RANGE) === null) {
    errors.push(`Niveles de anidamiento: de ${MAX_DEPTH_RANGE.min} a ${MAX_DEPTH_RANGE.max}.`)
  }
  if (intInRange(form.linksMaxAgents, LINKS_MAX_AGENTS_RANGE) === null) {
    errors.push(`Agentes creados por agentes: de ${LINKS_MAX_AGENTS_RANGE.min} a ${LINKS_MAX_AGENTS_RANGE.max}.`)
  }
  if (intInRange(form.linksMaxDepth, LINKS_MAX_DEPTH_RANGE) === null) {
    errors.push(`Generaciones de agentes: de ${LINKS_MAX_DEPTH_RANGE.min} a ${LINKS_MAX_DEPTH_RANGE.max}.`)
  }
  return errors
}

/** Formulario ya validado → `AgentDefaults`. Lo que no se entiende queda en null. */
export function defaultsFromForm(form: AgentDefaultsForm): AgentDefaults {
  return {
    model: optionalModel(form.model),
    effort: form.effort === '' ? null : form.effort,
    permissionMode: form.permissionMode === '' ? null : form.permissionMode,
    isolation: form.isolation,
    orchestrate: form.orchestrate,
    instructions: form.instructions.trim() === '' ? DEFAULT_ORCHESTRATOR_INSTRUCTIONS : form.instructions,
    maxConcurrentSubagents: intInRange(form.maxConcurrentSubagents, MAX_CONCURRENT_RANGE),
    maxSpawnDepth: intInRange(form.maxSpawnDepth, MAX_DEPTH_RANGE),
    subagentModel: optionalModel(form.subagentModel),
    summary: form.summary,
    linksEnabled: form.linksEnabled,
    linksSee: form.linksSee,
    linksSend: form.linksSend,
    linksSpawn: form.linksSpawn,
    linksSpawnWhere: form.linksSpawnWhere,
    linksMaxAgents: intInRange(form.linksMaxAgents, LINKS_MAX_AGENTS_RANGE) ?? LINKS_MAX_AGENTS_RANGE.min,
    linksMaxDepth: intInRange(form.linksMaxDepth, LINKS_MAX_DEPTH_RANGE) ?? LINKS_MAX_DEPTH_RANGE.min
  }
}

/**
 * Aislamiento que se guarda con «Usar como predeterminado»: si el usuario cambió a mano la casilla
 * respecto a lo automático, `always` o `never`; si no, se conserva el modo actual.
 */
export function isolationToSave(automatic: boolean, chosen: boolean, current: IsolationMode): IsolationMode {
  if (chosen === automatic) return current
  return chosen ? 'always' : 'never'
}

/** `orquestador.md` del repo a partir del orquestador global («Usar mi orquestador en este repo»). */
export function personalOrchestratorTemplate(d: Pick<AgentDefaults, 'model' | 'instructions'>): {
  frontmatter: { name: string; description: string; model: string }
  body: string
} {
  return {
    frontmatter: {
      name: ORCHESTRATOR_TEMPLATE.frontmatter.name,
      description: ORCHESTRATOR_TEMPLATE.frontmatter.description,
      model: d.model ?? 'inherit'
    },
    body: `\n${d.instructions.trim()}\n`
  }
}
