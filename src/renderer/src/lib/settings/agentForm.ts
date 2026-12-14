// Formulario de un subagente (`.claude/agents/<archivo>.md`): valores, validación y frontmatter.
import type { JsonValue } from '@shared/config'
import { KNOWN_TOOLS, SUBAGENT_FRONTMATTER_COLORS, SUBAGENT_MEMORY_SCOPES } from '@shared/config'
import { EFFORT_LEVELS } from '@shared/types'
import { slugify } from '@shared/slug'
import { stringField } from './frontmatter'

export interface AgentFormValues {
  name: string
  description: string
  /** '' = sin definir (hereda). */
  model: string
  effort: string
  /** Herramientas de `KNOWN_TOOLS` marcadas. */
  knownTools: string[]
  /** Otras herramientas, separadas por comas (p. ej. de MCP). */
  otherTools: string
  isolation: boolean
  memory: string
  background: boolean
  color: string
  body: string
}

/** Claves del frontmatter que maneja el formulario; el resto las conserva main. */
export const AGENT_FORM_KEYS = [
  'name',
  'description',
  'model',
  'effort',
  'tools',
  'isolation',
  'memory',
  'background',
  'color'
] as const
type AgentFormKey = (typeof AGENT_FORM_KEYS)[number]

/**
 * Las que maneja el formulario de un subagente de Grok (`.grok/agents`): su frontmatter no está documentado entero;
 * nombre, descripción y modelo sí. El resto se conserva.
 */
export const GROK_AGENT_FORM_KEYS = ['name', 'description', 'model'] as const satisfies readonly AgentFormKey[]

export function splitTools(value: unknown): string[] {
  const items = Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : typeof value === 'string'
      ? value.split(',')
      : []
  const out: string[] = []
  for (const raw of items) {
    const tool = raw.trim()
    if (tool && !out.includes(tool)) out.push(tool)
  }
  return out
}

export function agentFormFromData(data: Record<string, unknown>, body: string): AgentFormValues {
  const tools = splitTools(data.tools)
  const known = KNOWN_TOOLS as readonly string[]
  return {
    name: stringField(data, 'name'),
    description: stringField(data, 'description'),
    model: stringField(data, 'model'),
    effort: stringField(data, 'effort'),
    knownTools: known.filter((t) => tools.includes(t)),
    otherTools: tools.filter((t) => !known.includes(t)).join(', '),
    isolation: data.isolation === 'worktree',
    memory: stringField(data, 'memory'),
    background: data.background === true,
    color: stringField(data, 'color'),
    body
  }
}

/** Todas las herramientas del formulario, en orden (las conocidas primero). Vacío = todas. */
export function formTools(values: AgentFormValues): string[] {
  const known = (KNOWN_TOOLS as readonly string[]).filter((t) => values.knownTools.includes(t))
  const others = splitTools(values.otherTools).filter((t) => !known.includes(t))
  return [...known, ...others]
}

function formValue(key: AgentFormKey, values: AgentFormValues, original: unknown): JsonValue {
  switch (key) {
    case 'name':
      return values.name.trim()
    case 'description':
      return values.description.trim()
    case 'model':
      return values.model.trim() || null
    case 'effort':
      return values.effort || null
    case 'tools': {
      const tools = formTools(values)
      if (tools.length === 0) return null
      return Array.isArray(original) ? tools : tools.join(', ')
    }
    case 'isolation':
      return values.isolation ? 'worktree' : null
    case 'memory':
      return values.memory || null
    case 'background':
      return values.background ? true : null
    case 'color':
      return values.color || null
  }
}

function keyChanged(key: AgentFormKey, initial: AgentFormValues, values: AgentFormValues): boolean {
  if (key === 'tools') return formTools(initial).join('\n') !== formTools(values).join('\n')
  const a = initial[key]
  const b = values[key]
  return typeof a === 'string' && typeof b === 'string' ? a.trim() !== b.trim() : a !== b
}

/**
 * Frontmatter para `agentSave` (y `skillSave`): solo las claves del formulario (null = quitar).
 * Las que no se tocaron llevan el valor original tal cual (o null si no estaban), para no reescribirlas.
 * `initial` null = archivo nuevo: van todas las del formulario.
 */
export function buildAgentFrontmatter(
  initial: AgentFormValues | null,
  values: AgentFormValues,
  original: Record<string, unknown>,
  keys: readonly AgentFormKey[] = AGENT_FORM_KEYS
): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {}
  for (const key of keys) {
    if (initial && !keyChanged(key, initial, values)) out[key] = (original[key] as JsonValue | undefined) ?? null
    else out[key] = formValue(key, values, original[key])
  }
  return out
}

/** Nombre de archivo por defecto para un nombre de agente. */
export function agentFileFor(name: string): string {
  return slugify(name)
}

export const FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]*$/

export interface AgentValidationContext {
  file: string
  /** Archivos de agentes que ya existen (sin `.md`). */
  takenFiles: string[]
  /** Archivo actual al editar; null al crear. */
  currentFile: string | null
}

export function validateAgentForm(values: AgentFormValues, ctx: AgentValidationContext): string[] {
  const errors: string[] = []
  const name = values.name.trim()
  if (!name) errors.push('El nombre es obligatorio.')
  else if (name.includes(':')) errors.push('El nombre no puede llevar «:».')
  else if (/[\r\n]/.test(name)) errors.push('El nombre debe ir en una sola línea.')
  if (!values.description.trim()) errors.push('La descripción es obligatoria.')

  const file = ctx.file.trim()
  if (!file) errors.push('Falta el nombre del archivo.')
  else if (file.toLowerCase().endsWith('.md')) errors.push('El archivo va sin «.md».')
  else if (!FILE_NAME_RE.test(file) || file.length > 64)
    errors.push('El archivo solo admite letras, números, «-», «_» y «.» (hasta 64).')
  else if (
    file.toLowerCase() !== ctx.currentFile?.toLowerCase() &&
    ctx.takenFiles.some((f) => f.toLowerCase() === file.toLowerCase())
  )
    errors.push(`Ya existe el agente ${file}.md.`)

  if (values.model.trim() && !MODEL_ID_RE.test(values.model.trim())) errors.push('El modelo no es un ID válido.')
  if (values.effort && !(EFFORT_LEVELS as readonly string[]).includes(values.effort))
    errors.push('El esfuerzo no es válido.')
  if (values.memory && !(SUBAGENT_MEMORY_SCOPES as readonly string[]).includes(values.memory))
    errors.push('La memoria no es válida.')
  if (values.color && !(SUBAGENT_FRONTMATTER_COLORS as readonly string[]).includes(values.color))
    errors.push('El color no es válido.')
  const badTool = splitTools(values.otherTools).find((t) => /\s/.test(t) && !/\(.*\)/.test(t))
  if (badTool) errors.push(`Herramienta no válida: «${badTool}».`)
  return errors
}

export function sameValues<T>(a: T, b: T): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
