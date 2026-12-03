// Esquemas zod. Los usa main para validar todo lo que llega por IPC y lo que se lee del disco.
// No importar desde el preload (arrastraría zod al bundle con sandbox).

import { z } from 'zod'
import { INVOKE, SEND, type InvokeContract, type SendContract } from './ipc'
import {
  AGENT_STATUSES,
  EFFORT_LEVELS,
  PERMISSION_MODES,
  type AgentRecord,
  type AgentWorktree,
  type AppSettings,
  type LaunchRequest,
  type Space
} from './types'

// Caracteres de control (incluye saltos de línea): no se admiten en títulos ni rutas.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export const IdSchema = z.uuid()

export const PathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((s) => !CONTROL_CHARS.test(s), 'Ruta con caracteres no válidos')

export const TitleSchema = z
  .string()
  .trim()
  .min(1, 'El título es obligatorio')
  .max(120, 'El título es demasiado largo (máx. 120)')
  .refine((s) => !CONTROL_CHARS.test(s), 'El título no puede tener saltos de línea ni caracteres de control')

/** Alias o ID de modelo: `opus`, `claude-opus-5-5`, `opus[1m]`, `us.anthropic.…:0`. */
export const ModelSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9._:[\]-]+$/, 'Modelo con caracteres no válidos')

export const EffortSchema = z.enum(EFFORT_LEVELS)
export const PermissionModeSchema = z.enum(PERMISSION_MODES)
export const AgentStatusSchema = z.enum(AGENT_STATUSES)
export const AgentKindSchema = z.enum(['orchestrator', 'claude'])

const TermSizeSchema = z.int().min(2).max(1000)

export const LaunchRequestSchema: z.ZodType<LaunchRequest> = z.object({
  projectPath: PathSchema,
  title: TitleSchema,
  kind: AgentKindSchema,
  worktree: z.boolean(),
  model: ModelSchema.optional(),
  effort: EffortSchema.optional(),
  permissionMode: PermissionModeSchema.optional(),
  cols: TermSizeSchema.optional(),
  rows: TermSizeSchema.optional()
})

export const SpaceSchema: z.ZodType<Space> = z.object({
  id: IdSchema,
  path: PathSchema,
  name: z.string(),
  addedAt: z.string()
})

export const AgentWorktreeSchema: z.ZodType<AgentWorktree> = z.object({
  slug: z.string().min(1),
  path: PathSchema,
  baseRef: z.string().nullable()
})

export const AgentRecordSchema: z.ZodType<AgentRecord> = z.object({
  id: IdSchema,
  title: z.string(),
  projectPath: PathSchema,
  kind: AgentKindSchema,
  agentName: z.string().nullable(),
  worktree: AgentWorktreeSchema.nullable(),
  branch: z.string().nullable(),
  model: z.string().nullable(),
  effort: EffortSchema.nullable(),
  permissionMode: PermissionModeSchema.nullable(),
  createdAt: z.string(),
  lastStatus: AgentStatusSchema,
  // Opcional: los registros de la Fase 1 no lo tienen.
  currentSessionId: IdSchema.optional()
})

export const AppSettingsSchema: z.ZodType<AppSettings> = z.object({
  soundEnabled: z.boolean(),
  volume: z.number().min(0).max(1),
  showCost: z.boolean()
})

/** Cambio parcial de ajustes: solo claves conocidas. */
export const AppSettingsPatchSchema: z.ZodType<Partial<AppSettings>> = z
  .object({
    soundEnabled: z.boolean().optional(),
    volume: z.number().min(0).max(1).optional(),
    showCost: z.boolean().optional()
  })
  .strict()

/** Imagen PNG pequeña (insignia de la barra de tareas) como data URL. */
const BadgeImageSchema = z
  .string()
  .max(200_000)
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, 'La insignia debe ser un PNG en data URL')

const UrlSchema = z
  .string()
  .max(8192)
  .refine((s) => {
    try {
      const u = new URL(s)
      return u.protocol === 'http:' || u.protocol === 'https:'
    } catch {
      return false
    }
  }, 'Solo se abren enlaces http y https')

type InvokeArgSchemas = {
  [C in keyof InvokeContract]: z.ZodType<InvokeContract[C]['args']>
}

/** Validación de los argumentos de cada canal invoke (como tupla). */
export const invokeArgSchemas: InvokeArgSchemas = {
  [INVOKE.appInfo]: z.tuple([]),
  [INVOKE.spacesList]: z.tuple([]),
  [INVOKE.spacesAdd]: z.tuple([]),
  [INVOKE.spacesRemove]: z.tuple([IdSchema]),
  [INVOKE.spacesSetActive]: z.tuple([IdSchema]),
  [INVOKE.spacesScan]: z.tuple([IdSchema]),
  [INVOKE.projectInspect]: z.tuple([PathSchema]),
  [INVOKE.agentsList]: z.tuple([]),
  [INVOKE.agentLaunch]: z.tuple([LaunchRequestSchema]),
  [INVOKE.agentClose]: z.tuple([IdSchema]),
  [INVOKE.agentDismiss]: z.tuple([IdSchema]),
  [INVOKE.agentBuffer]: z.tuple([IdSchema]),
  [INVOKE.clipboardRead]: z.tuple([]),
  [INVOKE.clipboardWrite]: z.tuple([z.string().max(10_000_000)]),
  [INVOKE.openExternal]: z.tuple([UrlSchema]),
  [INVOKE.settingsGet]: z.tuple([]),
  [INVOKE.settingsSet]: z.tuple([AppSettingsPatchSchema]),
  [INVOKE.rateLimitsGet]: z.tuple([]),
  [INVOKE.setBadge]: z.tuple([z.int().min(0).max(999), BadgeImageSchema.nullable()])
}

type SendArgSchemas = {
  [C in keyof SendContract]: z.ZodType<SendContract[C]>
}

/** Validación de los argumentos de cada canal send. */
export const sendArgSchemas: SendArgSchemas = {
  [SEND.agentWrite]: z.tuple([IdSchema, z.string().max(1_000_000)]),
  [SEND.agentResize]: z.tuple([IdSchema, TermSizeSchema, TermSizeSchema])
}
