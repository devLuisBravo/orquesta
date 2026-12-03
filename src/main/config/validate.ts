// Validación (zod) de los archivos de configuración de Claude Code. Claves desconocidas permitidas
// siempre; solo se tipan las conocidas. Formatos en https://code.claude.com/docs (settings, env-vars,
// sub-agents, skills, hooks, mcp). Los mensajes, en español.

import { parseDocument } from 'yaml'
import { z } from 'zod'
import { SUBAGENT_ENV, SUBAGENT_FRONTMATTER_COLORS, SUBAGENT_MEMORY_SCOPES } from '@shared/config'
import { splitFrontmatter } from '@shared/frontmatter'
import { ModelSchema } from '@shared/schemas'
import { EFFORT_LEVELS } from '@shared/types'

// ── Mensajes ──

function typeName(expected: string): string {
  switch (expected) {
    case 'string':
      return 'texto'
    case 'number':
    case 'int':
      return 'un número'
    case 'boolean':
      return 'true o false'
    case 'object':
    case 'record':
      return 'un objeto'
    case 'array':
      return 'una lista'
    default:
      return expected
  }
}

/** Mensajes de zod en español (los de cada esquema mandan sobre estos). */
const spanishErrors: z.core.$ZodErrorMap = (issue) => {
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined) return 'es obligatorio'
      return `debe ser ${typeName(issue.expected)}`
    case 'too_small':
      if (issue.origin === 'string') return Number(issue.minimum) <= 1 ? 'no puede estar vacío' : `mínimo ${issue.minimum} caracteres`
      return `debe ser al menos ${issue.minimum}`
    case 'too_big':
      if (issue.origin === 'string') return `demasiado largo (máx. ${issue.maximum} caracteres)`
      return `debe ser como mucho ${issue.maximum}`
    case 'invalid_value':
      return `debe ser uno de: ${issue.values.map(String).join(', ')}`
    default:
      return 'valor no válido'
  }
}

function formatPath(path: readonly PropertyKey[]): string {
  let out = ''
  for (const p of path) {
    if (typeof p === 'number') out += `[${p}]`
    else out += out === '' ? String(p) : `.${String(p)}`
  }
  return out
}

function zodErrors(schema: z.ZodType, data: unknown, rootLabel: string): string[] {
  const result = schema.safeParse(data, { error: spanishErrors })
  if (result.success) return []
  return result.error.issues.map((i) => `${i.path.length > 0 ? formatPath(i.path) : rootLabel}: ${i.message}`)
}

// ── settings ──

const POSITIVE_INT = /^\s*[1-9][0-9]*\s*$/

// Cada variable conocida se valida por su cuenta (y el resto, como texto): así salen todos los errores a la vez.
const EnvSchema = z
  .object({
    [SUBAGENT_ENV.maxConcurrent]: z.string().regex(POSITIVE_INT, 'debe ser un entero positivo (p. ej. "3")').optional(),
    [SUBAGENT_ENV.maxDepth]: z.string().regex(POSITIVE_INT, 'debe ser un entero positivo (p. ej. "3")').optional(),
    [SUBAGENT_ENV.effort]: z
      .string()
      .refine((v) => (EFFORT_LEVELS as readonly string[]).includes(v.trim()), `debe ser uno de: ${EFFORT_LEVELS.join(', ')}`)
      .optional(),
    [SUBAGENT_ENV.model]: z
      .string()
      .refine((v) => v.trim() !== '', 'no puede estar vacío')
      .optional()
  })
  .catchall(z.string())

const HookSchema = z.looseObject({ type: z.string() })
const HookGroupSchema = z.looseObject({ matcher: z.string().optional(), hooks: z.array(HookSchema) })

export const SettingsFileSchema = z.looseObject({
  env: EnvSchema.optional(),
  model: z.string().optional(),
  hooks: z.record(z.string(), z.array(HookGroupSchema)).optional()
})

// ── .mcp.json ──

const HTTP_TYPES = ['http', 'streamable-http', 'sse']

const McpServerFileSchema = z
  .looseObject({
    type: z.string().optional(),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional()
  })
  .superRefine((s, ctx) => {
    if (s.type === undefined || s.type === 'stdio') {
      if (s.type === undefined && s.url !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['type'],
          message: 'tiene url pero no type: Claude Code lo leería como stdio. Añade "type": "http"'
        })
        return
      }
      if (s.command === undefined || s.command.trim() === '') {
        ctx.addIssue({ code: 'custom', path: ['command'], message: 'es obligatorio en un servidor stdio' })
      }
      return
    }
    if (HTTP_TYPES.includes(s.type) && (s.url === undefined || s.url.trim() === '')) {
      ctx.addIssue({ code: 'custom', path: ['url'], message: `es obligatorio en un servidor ${s.type}` })
    }
  })

export const McpFileSchema = z.looseObject({
  mcpServers: z.record(z.string(), McpServerFileSchema).optional()
})

// ── Frontmatter ──

const ToolsSchema = z.union([z.string(), z.array(z.string())], { error: 'debe ser texto o una lista' })

export const AGENT_PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'auto',
  'dontAsk',
  'bypassPermissions',
  'plan',
  'manual'
] as const

export const AgentFrontmatterSchema = z.looseObject({
  name: z
    .string()
    .min(1)
    .max(256)
    .refine((s) => !s.includes(':'), 'no puede llevar «:»'),
  description: z.string().min(1),
  model: z.string().refine((s) => ModelSchema.safeParse(s).success, 'debe ser inherit, sonnet, opus, haiku, fable o un ID de modelo').optional(),
  effort: z.enum(EFFORT_LEVELS).optional(),
  tools: ToolsSchema.optional(),
  disallowedTools: ToolsSchema.optional(),
  isolation: z.literal('worktree', { error: 'solo admite worktree' }).optional(),
  memory: z.enum(SUBAGENT_MEMORY_SCOPES).optional(),
  background: z.boolean().optional(),
  color: z.enum(SUBAGENT_FRONTMATTER_COLORS).optional(),
  permissionMode: z.enum(AGENT_PERMISSION_MODES).optional()
})

export const SkillFrontmatterSchema = z.looseObject({
  name: z.string().optional(),
  description: z.string().optional()
})

// ── Lectura ──

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** JSON de un archivo (admite BOM). */
export function parseJson(text: string): ParseResult<unknown> {
  try {
    return { ok: true, value: JSON.parse(text.replace(/^\uFEFF/, '')) as unknown }
  } catch (error) {
    return { ok: false, error: `JSON no válido: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export const YAML_UNREADABLE =
  'YAML no válido: tiene valores que no son texto, número, sí/no, lista ni mapa (p. ej. !!binary, !!set o un alias circular).'

/** ¿Es un valor JSON (sin Buffer, Map, Set, Date ni referencias circulares)? */
export function isJsonData(value: unknown, path: Set<unknown> = new Set()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object') return false
  if (path.has(value)) return false
  const proto = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return false
  path.add(value)
  const ok = Object.values(value).every((v) => isJsonData(v, path))
  path.delete(value)
  return ok
}

export interface ParsedFrontmatter {
  /** null si el archivo no tiene bloque de frontmatter. */
  data: Record<string, unknown> | null
}

/** Frontmatter YAML de un markdown. YAML inválido = error. */
export function parseFrontmatterData(text: string): ParseResult<ParsedFrontmatter> {
  const split = splitFrontmatter(text)
  if (split.yaml === null) return { ok: true, value: { data: null } }
  const doc = parseDocument(split.yaml)
  const first = doc.errors[0]
  if (first) return { ok: false, error: `YAML no válido: ${first.message.split('\n')[0]}` }
  let data: unknown
  try {
    data = doc.toJS()
  } catch {
    return { ok: false, error: YAML_UNREADABLE }
  }
  if (!isJsonData(data)) return { ok: false, error: YAML_UNREADABLE }
  if (data === null || data === undefined) return { ok: true, value: { data: {} } }
  if (!isPlainObject(data)) return { ok: false, error: 'El frontmatter debe ser una lista de «clave: valor».' }
  return { ok: true, value: { data } }
}

// ── Validación de un archivo completo ──

export function validateSettingsText(text: string): string[] {
  const parsed = parseJson(text)
  if (!parsed.ok) return [parsed.error]
  return zodErrors(SettingsFileSchema, parsed.value, 'el archivo')
}

export function validateMcpText(text: string): string[] {
  const parsed = parseJson(text)
  if (!parsed.ok) return [parsed.error]
  return zodErrors(McpFileSchema, parsed.value, 'el archivo')
}

export function validateAgentText(text: string): string[] {
  const parsed = parseFrontmatterData(text)
  if (!parsed.ok) return [parsed.error]
  if (parsed.value.data === null) return ['Falta el frontmatter (--- name y description ---) al principio del archivo.']
  return zodErrors(AgentFrontmatterSchema, parsed.value.data, 'frontmatter')
}

export function validateSkillText(text: string): string[] {
  const parsed = parseFrontmatterData(text)
  if (!parsed.ok) return [parsed.error]
  if (parsed.value.data === null) return []
  return zodErrors(SkillFrontmatterSchema, parsed.value.data, 'frontmatter')
}
