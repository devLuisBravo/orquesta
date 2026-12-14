// Esquemas zod de Assist (`./assist`): lo que se guarda, los canales `assist:*`, las herramientas propias del MCP y el
// relé por el visor. Sin importar `./schemas` (que importa este archivo). Nunca en el preload.

import { z } from 'zod'
import {
  ASSIST_ANSWER_TEXT_MAX,
  ASSIST_CONTROL_ACTIONS,
  ASSIST_GRANT_ACTIONS,
  ASSIST_GRANT_NAME_MAX,
  ASSIST_GRANTS_MAX,
  ASSIST_LEVELS,
  ASSIST_RULE_MAX,
  ASSIST_TEXT_MAX,
  DEFAULT_ASSIST_CONFIG,
  RELAY_OPS
} from './assist'
import type { AssistConfig, AssistConfigPatch, AssistGrant, AssistGrantInput, AssistProposalEdit } from './assist'
import { AGENT_NEW_NAME_MAX, AGENT_NEW_TASK_MAX } from './agentLinks'
import { AGENT_EFFORT_LEVELS, PROVIDERS } from './providers'

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
// eslint-disable-next-line no-control-regex
const LINE_CONTROL = /[\u0000-\u001f\u007f]/

/** Una línea sin caracteres de control. */
const lineSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !LINE_CONTROL.test(s), 'Texto con caracteres no válidos')

/** Texto de varias líneas (saltos y tabuladores sí). */
const textSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !CONTROL_CHARS.test(s), 'Texto con caracteres no válidos')

const IdSchema = z.uuid()
const MachineIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Identificador de máquina no válido')
const ModelSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9._:[\]-]+$/, 'Modelo con caracteres no válidos')
const IsoSchema = z.string().max(40).refine((s) => Number.isFinite(Date.parse(s)), 'Fecha no válida')

export const AssistGrantScopeSchema = z
  .object({
    machineId: MachineIdSchema,
    machineName: z.string().max(80),
    spaceId: IdSchema.nullable(),
    spaceName: z.string().max(200).nullable(),
    repo: lineSchema(200).nullable()
  })
  .strict()

const grantShape = {
  name: lineSchema(ASSIST_GRANT_NAME_MAX),
  action: z.enum(ASSIST_GRANT_ACTIONS),
  controls: z.array(z.enum(ASSIST_CONTROL_ACTIONS)).max(ASSIST_CONTROL_ACTIONS.length),
  scope: AssistGrantScopeSchema,
  maxNew: z.int().min(1).max(20).nullable(),
  expiresAt: IsoSchema.nullable()
}

const grantRules = <T extends { action: string; controls: readonly string[] }>(g: T): boolean =>
  g.action === 'control' ? g.controls.length > 0 : g.controls.length === 0

/** Un permiso nuevo (el renderer). Para `control`, al menos una acción; para las demás, ninguna. */
export const AssistGrantInputSchema: z.ZodType<AssistGrantInput> = z
  .object(grantShape)
  .strict()
  .refine(grantRules, 'Elige qué acciones cubre el permiso.')

export const AssistGrantSchema: z.ZodType<AssistGrant> = z
  .object({ ...grantShape, id: IdSchema, createdAt: IsoSchema })
  .strict()
  .refine(grantRules, 'Permiso no válido')

const configShape = {
  enabled: z.boolean(),
  provider: z.enum(PROVIDERS),
  accountId: IdSchema.nullable(),
  model: ModelSchema.nullable(),
  effort: z.enum(AGENT_EFFORT_LEVELS).nullable(),
  level: z.enum(ASSIST_LEVELS),
  grants: z.array(AssistGrantSchema).max(ASSIST_GRANTS_MAX),
  paused: z.boolean()
}

export const AssistConfigSchema: z.ZodType<AssistConfig> = z.object(configShape)

/** `assist:configure`: solo esas claves (los permisos y la pausa van por sus canales). */
export const AssistConfigPatchSchema: z.ZodType<AssistConfigPatch> = z
  .object({
    enabled: configShape.enabled,
    provider: configShape.provider,
    accountId: configShape.accountId,
    model: configShape.model,
    effort: configShape.effort,
    level: configShape.level
  })
  .partial()
  .strict()

/** Lo de `orquesta.json`, laxo: lo que no valga vuelve a su valor por defecto y los permisos raros se descartan. */
export function normalizeAssistConfig(raw: unknown): AssistConfig {
  const src = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const out: AssistConfig = { ...DEFAULT_ASSIST_CONFIG, grants: [] }
  for (const key of ['enabled', 'provider', 'accountId', 'model', 'effort', 'level', 'paused'] as const) {
    const parsed = configShape[key].safeParse(src[key])
    if (parsed.success) Object.assign(out, { [key]: parsed.data })
  }
  if (Array.isArray(src['grants'])) {
    for (const g of src['grants'].slice(0, ASSIST_GRANTS_MAX)) {
      const parsed = AssistGrantSchema.safeParse(g)
      if (parsed.success) out.grants.push(parsed.data)
    }
  }
  return out
}

export const AssistSendTextSchema = textSchema(ASSIST_TEXT_MAX)

export const AssistProposalEditSchema: z.ZodType<AssistProposalEdit> = z
  .object({
    text: textSchema(ASSIST_TEXT_MAX).optional(),
    task: textSchema(AGENT_NEW_TASK_MAX).optional(),
    name: lineSchema(AGENT_NEW_NAME_MAX).nullable().optional()
  })
  .strict()

export const AssistDecisionSchema = z.enum(['do', 'no'])

// ── Herramientas propias de Assist (las lee el modelo: mensajes en inglés en `tools.ts`) ──

const LinkIdSchema = z.string().trim().regex(/^[0-9a-f-]{4,36}$/i, 'id de agente no válido')

export const AgentAnswerToolInputSchema = z
  .object({
    id: LinkIdSchema,
    answer: z.enum(['allow', 'deny', 'option']),
    option: z.string().trim().min(1).max(200).optional(),
    text: textSchema(ASSIST_ANSWER_TEXT_MAX).optional()
  })
  .strict()
  .refine((a) => a.answer !== 'option' || !!a.option, { message: 'option is required', path: ['option'] })
export type AgentAnswerToolInput = z.infer<typeof AgentAnswerToolInputSchema>

export const AgentControlToolInputSchema = z
  .object({
    id: LinkIdSchema,
    action: z.enum(ASSIST_CONTROL_ACTIONS),
    name: lineSchema(AGENT_NEW_NAME_MAX).optional()
  })
  .strict()
  .refine((a) => a.action !== 'rename' || !!a.name, { message: 'name is required', path: ['name'] })
export type AgentControlToolInput = z.infer<typeof AgentControlToolInputSchema>

/** Regla de `permissions.allow` de Claude: `Herramienta` o `Herramienta(patrón)`, en una línea. */
export const ClaudeRuleSchema = z
  .string()
  .trim()
  .min(1)
  .max(ASSIST_RULE_MAX)
  .regex(/^[A-Za-z][A-Za-z0-9_]*(\(.{1,180}\))?$/, 'rule must look like Tool or Tool(pattern)')
  .refine((s) => !LINE_CONTROL.test(s), 'rule must be one line')

export const RuleProposeToolInputSchema = z
  .object({
    rule: ClaudeRuleSchema,
    /** Dónde: el repo de ese agente, su space o el equipo. */
    id: LinkIdSchema,
    level: z.enum(['repo', 'space', 'machine']),
    reason: z.string().trim().min(1).max(300).optional()
  })
  .strict()
export type RuleProposeToolInput = z.infer<typeof RuleProposeToolInputSchema>

// ── Relé por el visor (`client/mcpRelay.ts`) ──

const RelayAgentIdSchema = IdSchema

/** Argumentos de cada operación del relé (lista cerrada). Se valida en el anfitrión al mandarla y en el visor al recibirla. */
export const RelayArgsSchemas = {
  list: z.object({}).strict(),
  read: z.object({ agentId: RelayAgentIdSchema }).strict(),
  send: z.object({ agentId: RelayAgentIdSchema, text: textSchema(ASSIST_TEXT_MAX) }).strict(),
  new: z
    .object({
      repo: lineSchema(300),
      task: textSchema(AGENT_NEW_TASK_MAX),
      name: lineSchema(AGENT_NEW_NAME_MAX).nullable(),
      ai: z.enum(PROVIDERS).nullable(),
      model: ModelSchema.nullable(),
      worktree: z.boolean().nullable()
    })
    .strict(),
  answer: z
    .object({
      agentId: RelayAgentIdSchema,
      requestId: IdSchema,
      answer: z.enum(['allow', 'deny', 'option']),
      option: z.string().trim().min(1).max(200).nullable(),
      text: textSchema(ASSIST_ANSWER_TEXT_MAX).nullable()
    })
    .strict(),
  control: z
    .object({
      agentId: RelayAgentIdSchema,
      action: z.enum(ASSIST_CONTROL_ACTIONS),
      name: lineSchema(AGENT_NEW_NAME_MAX).nullable()
    })
    .strict()
} as const satisfies Record<(typeof RELAY_OPS)[number], z.ZodType>

export type RelayArgs = { [K in keyof typeof RelayArgsSchemas]: z.infer<(typeof RelayArgsSchemas)[K]> }

/** Una petición del relé tal como llega al visor (anfitrión → visor). `machineId` vacío en `list` = todas. */
export const RelayRequestSchema = z
  .object({
    id: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
    machineId: z.union([MachineIdSchema, z.literal('')]),
    op: z.enum(RELAY_OPS),
    args: z.unknown()
  })
  .strict()
