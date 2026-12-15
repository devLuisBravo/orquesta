// Esquemas zod. Los usa main para validar todo lo que llega por IPC y lo que se lee del disco.
// No importar desde el preload (arrastraría zod al bundle con sandbox).

import { z } from 'zod'
import {
  AGENT_NEW_NAME_MAX,
  AGENT_NEW_TASK_MAX,
  AGENT_SEND_MAX,
  AGENT_WAIT_MAX_IDS,
  LINKS_HARD_CAPS,
  LINKS_MAX_AGENTS_RANGE,
  LINKS_MAX_DEPTH_RANGE,
  LINKS_SEE,
  LINKS_SEND,
  LINKS_SPAWN,
  LINKS_SPAWN_WHERE,
  LINK_STATES,
  WAIT_MAX_SECONDS,
  type AgentCreatedBy
} from './agentLinks'
import { AUTO_TITLE_MAX_UPDATES } from './agentTitle'
import { POWER_SETTING_IDS, POWER_VALUE_MAX } from './availability'
import { isBackupRef, type BackupSettingsPatch } from './backup'
import {
  CASCADE_SECTIONS,
  FINGERPRINT_PATTERN,
  isDefaultsProvider,
  PROVIDER_DEFAULTS_KEYS,
  type AgentDefaultsChange,
  type ConfigLevel,
  type DefaultsProviderId,
  type InheritingLevel,
  type ProviderAgentDefaultsPatch,
  type ProviderDefaultsChange,
  type UpperLevel
} from './cascade'
import {
  CLAUDE_MD_FILES,
  HOOK_EVENT_NAMES,
  SETTINGS_SCOPES,
  type CommandHook,
  type ConfigEdit,
  type ConfigFileRef,
  type JsonValue,
  type McpServerConfig
} from './config'
import type { GithubStatusOptions } from './github'
import { GithubUrlSchema } from './githubSchemas'
import {
  CLIENT_INVOKE,
  HOST_INVOKE,
  HOST_LOCAL_INVOKE,
  HOST_SEND,
  type ClientInvokeChannel,
  type HostDispatchChannel,
  type HostDispatchContract,
  type HostInvokeChannel,
  type HostLocalInvokeChannel,
  type HostSendContract,
  type InvokeChannel,
  type InvokeContract,
  type SendContract
} from './ipc'
import { DEVICE_ID_PATTERN } from './protocol'
import {
  AGENT_EFFORT_LEVELS,
  AGENT_PERMISSION_MODES,
  DEFAULT_PROVIDER,
  PROVIDER_ID_PATTERN,
  PROVIDERS,
  providerAcceptsEffort,
  providerAcceptsPermissionMode,
  providerLoginUrl
} from './providers'
import type { StoredProviderId } from './providers'
import {
  ACCOUNT_NAME_MAX,
  ACCOUNT_PROVIDERS,
  AGENT_COLORS,
  AGENT_DEFAULTS_KEYS,
  APP_THEMES,
  INITIAL_PROMPT_MAX,
  ISOLATION_MODES,
  type AgentDefaults,
  type AgentDefaultsPatch,
  AGENT_STATUSES,
  EFFORT_LEVELS,
  FOLDER_HANDLE_PATTERN,
  MACHINE_ICONS,
  MACHINE_NAME_MAX,
  PERMISSION_MODES,
  PROFILE_ALIAS_MAX,
  PROJECT_NAME_MAX,
  type AccountRecord,
  type AgentRecord,
  type AgentRequestResponse,
  type AgentWorktree,
  type ClientPrefs,
  type DevServerConfig,
  type DevServerConfigInput,
  type HostSettings,
  type HostStopOptions,
  type LaunchRequest,
  type ListenPatch,
  SETUP_TASKS,
  UPDATE_OPEN_KINDS,
  type Space
} from './types'

import { TurnTimelineRequestSchema, TurnWatchIdsSchema } from './turnSchemas'
import {
  AssistConfigPatchSchema,
  AssistDecisionSchema,
  AssistGrantInputSchema,
  AssistProposalEditSchema,
  AssistSendTextSchema
} from './assistSchemas'
import {
  DocContentSchema,
  DocDirRelSchema,
  DocHashSchema,
  DocNameSchema,
  DocPdfRequestSchema,
  DocRelSchema,
  DocsFontSchema,
  DocsLevelSchema,
  DocsLevelSettingsPatchSchema
} from './docsSchemas'

// Resumen y línea de tiempo de los turnos (`./turnSchemas`).
export {
  AgentTurnEventSchema,
  parseAgentTurnEvent,
  parseTurnDigest,
  parseTurnTimeline,
  TurnDigestSchema,
  TurnTimelineRequestSchema,
  TurnTimelineSchema,
  TurnWatchIdsSchema
} from './turnSchemas'

// GitHub (`./githubSchemas`): estado y código del inicio de sesión, y las páginas que se abren.
export { GithubDeviceLoginSchema, GithubLoginSchema, GithubStatusSchema, GithubUrlSchema } from './githubSchemas'

// Caracteres de control (incluye saltos de línea): no se admiten en títulos ni rutas.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export const IdSchema = z.uuid()

export const PathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((s) => !CONTROL_CHARS.test(s), 'Ruta con caracteres no válidos')

/** Handle opaco de una carpeta de `fs:browse`: una ruta en claro no tiene esta forma y no pasa. */
export const FolderHandleSchema = z.string().regex(FOLDER_HANDLE_PATTERN, 'Carpeta no válida')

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
/** Lo que se puede lanzar con `agent:launch` (Assist no: va por `assist:*`). */
export const AgentKindSchema = z.enum(['orchestrator', 'claude'])
/** El de un registro guardado: también Assist. */
export const StoredAgentKindSchema = z.enum(['orchestrator', 'claude', 'assist'])
/** Proveedor de un agente. Siempre opcional donde se usa: sin valor, es Claude (`agentProvider`). */
export const ProviderIdSchema = z.enum(PROVIDERS)
/** Esfuerzo y modo de permisos de cualquier proveedor (cada proveedor admite los suyos: ver `LaunchRequestSchema`). */
export const AgentEffortSchema = z.enum(AGENT_EFFORT_LEVELS)
export const AgentPermissionModeSchema = z.enum(AGENT_PERMISSION_MODES)
/** Proveedor guardado en un registro: también uno que esta versión no conoce (se conserva; ver `recordProvider`). */
export const StoredProviderIdSchema: z.ZodType<StoredProviderId> = z.string().regex(PROVIDER_ID_PATTERN)
/** Página de inicio de sesión de algún proveedor (`providerLoginUrl`): lo único que abre `account:open-device`. */
export const ProviderLoginUrlSchema = z
  .string()
  .max(2048)
  .refine((url) => PROVIDERS.some((p) => providerLoginUrl(p, url) !== null), 'Página de inicio de sesión no válida')

const TermSizeSchema = z.int().min(2).max(1000)

/** `agent:buffer` / `proc:buffer`: el id y, para reengancharse, desde qué `seq` de qué buffer. */
const BufferArgsSchema = z.union([
  z.tuple([IdSchema]),
  z.tuple([IdSchema, z.object({ afterSeq: z.int().min(-1), epoch: z.string().max(200) })])
])

/** `agent_id` de un subagente: no es un UUID ("a1142872bce5dad34", "agent-abc123"). */
export const SubagentIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'Id de subagente no válido')

export const LaunchRequestSchema: z.ZodType<LaunchRequest> = z.object({
  projectPath: PathSchema,
  title: TitleSchema,
  kind: AgentKindSchema,
  worktree: z.boolean(),
  model: ModelSchema.optional(),
  effort: AgentEffortSchema.optional(),
  permissionMode: AgentPermissionModeSchema.optional(),
  color: z.enum(AGENT_COLORS).optional(),
  orchestrate: z.boolean().optional(),
  accountId: IdSchema.optional(),
  provider: ProviderIdSchema.optional(),
  cols: TermSizeSchema.optional(),
  rows: TermSizeSchema.optional(),
  // Texto del usuario: cualquier carácter imprimible y saltos de línea. Main lo limpia otra vez antes de usarlo.
  initialPrompt: z
    .string()
    .max(INITIAL_PROMPT_MAX, 'La tarea es demasiado larga.')
    .refine((s) => s.trim() !== '', 'La tarea está vacía.')
    .optional(),
  autoTitle: z.boolean().optional()
})
  // Cada proveedor, con sus propios catálogos (Claude no admite `bypassPermissions` ni `none`/`minimal`).
  .superRefine((request, ctx) => {
    const provider = request.provider ?? DEFAULT_PROVIDER
    if (!providerAcceptsEffort(provider, request.effort)) {
      ctx.addIssue({ code: 'custom', path: ['effort'], message: 'Ese esfuerzo no vale para ese proveedor.' })
    }
    if (!providerAcceptsPermissionMode(provider, request.permissionMode)) {
      ctx.addIssue({ code: 'custom', path: ['permissionMode'], message: 'Ese modo de permisos no vale para ese proveedor.' })
    }
  })

export const SpaceSchema: z.ZodType<Space> = z.object({
  id: IdSchema,
  path: PathSchema,
  name: z.string(),
  addedAt: z.string(),
  extraProjects: z.array(PathSchema).max(1000).optional()
})

// Prohibidos en nombres de archivo de Windows (las barras se avisan aparte).
const INVALID_NAME_CHARS = /[<>:"|?*]/
// CON, PRN, AUX, NUL, COM1-9 y LPT1-9 (también con extensión: "con.txt"); Windows incluye ¹²³.
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i

/** Nombre de la carpeta de un proyecto nuevo: un solo segmento válido en Windows, macOS y Linux. */
export const ProjectNameSchema = z
  .string()
  .trim()
  .min(1, 'Escribe un nombre para el repositorio.')
  .max(PROJECT_NAME_MAX, `El nombre es demasiado largo (máx. ${PROJECT_NAME_MAX} caracteres).`)
  .refine((s) => !/[\\/]/.test(s), 'El nombre no puede llevar barras (/ ni \\).')
  .refine((s) => !s.startsWith('.'), 'El nombre no puede empezar por punto.')
  .refine((s) => !CONTROL_CHARS.test(s), 'El nombre no puede llevar caracteres de control.')
  .refine((s) => !INVALID_NAME_CHARS.test(s), 'El nombre no puede llevar estos caracteres: < > : " | ? *')
  .refine((s) => !s.endsWith('.'), 'El nombre no puede terminar en punto.')
  .refine((s) => !WINDOWS_RESERVED_NAME.test(s), 'Ese nombre está reservado en Windows (CON, PRN, AUX, NUL, COM1…, LPT1…).')
  .refine((s) => s.toLowerCase() !== 'node_modules', 'Ese nombre no vale: Orquesta no busca repos en node_modules.')

/** Valida el nombre y lo devuelve recortado; si no vale, lanza un Error con el primer motivo en español. */
export function parseProjectName(raw: string): string {
  const parsed = ProjectNameSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  throw new Error(parsed.error.issues[0]?.message ?? 'Nombre de repositorio no válido.')
}

export const AgentWorktreeSchema: z.ZodType<AgentWorktree> = z.object({
  slug: z.string().min(1),
  path: PathSchema,
  baseRef: z.string().nullable()
})

/** `AgentRecord.createdBy`: quién lo creó por el MCP de Orquesta. */
export const AgentCreatedBySchema: z.ZodType<AgentCreatedBy> = z.object({
  agentId: IdSchema,
  machineId: z.string().min(1).max(100),
  depth: z.int().min(1).max(LINKS_HARD_CAPS.depth)
})

export const AgentRecordSchema: z.ZodType<AgentRecord> = z.object({
  id: IdSchema,
  title: z.string(),
  // Opcionales: los registros anteriores al autotítulo no los tienen (ver `titleSourceOf`).
  titleSource: z.enum(['auto', 'user']).optional(),
  autoTitleCount: z.int().min(0).max(AUTO_TITLE_MAX_UPDATES).optional(),
  projectPath: PathSchema,
  kind: StoredAgentKindSchema,
  agentName: z.string().nullable(),
  worktree: AgentWorktreeSchema.nullable(),
  branch: z.string().nullable(),
  model: z.string().nullable(),
  effort: AgentEffortSchema.nullable(),
  permissionMode: AgentPermissionModeSchema.nullable(),
  createdAt: z.string(),
  lastStatus: AgentStatusSchema,
  // Opcional: los registros de la Fase 1 no lo tienen.
  currentSessionId: IdSchema.optional(),
  // Opcional: los registros anteriores a los colores no lo tienen.
  color: z.enum(AGENT_COLORS).optional(),
  archivedAt: z.string().optional(),
  endedWithApp: z.boolean().optional(),
  orchestrate: z.boolean().optional(),
  // Opcional: los registros anteriores a las cuentas no lo tienen (son de la cuenta 1).
  accountId: IdSchema.optional(),
  // Opcional: los registros anteriores a los proveedores no lo tienen (son de Claude). Uno desconocido (de una versión
  // más nueva) se conserva tal cual: el agente se ve, pero no se lanza.
  provider: StoredProviderIdSchema.optional(),
  // Opcional: solo los que creó otro agente.
  createdBy: AgentCreatedBySchema.optional()
})

/** Nombre de una cuenta (lo pone el usuario). */
export const AccountNameSchema = z
  .string()
  .trim()
  .min(1, 'Escribe un nombre para la cuenta.')
  .max(ACCOUNT_NAME_MAX, `El nombre es demasiado largo (máx. ${ACCOUNT_NAME_MAX} caracteres).`)
  .refine((s) => !CONTROL_CHARS.test(s), 'El nombre no puede tener saltos de línea ni caracteres de control.')

/** Cuenta guardada en `orquesta.json` (solo main). */
export const AccountRecordSchema: z.ZodType<AccountRecord> = z.object({
  id: IdSchema,
  name: AccountNameSchema,
  provider: z.enum(ACCOUNT_PROVIDERS),
  configDir: PathSchema.nullable(),
  createdAt: z.string()
})

const agentDefaultsShape = {
  model: ModelSchema.nullable(),
  effort: EffortSchema.nullable(),
  permissionMode: PermissionModeSchema.nullable(),
  isolation: z.enum(ISOLATION_MODES),
  orchestrate: z.boolean(),
  instructions: z.string().max(20_000),
  maxConcurrentSubagents: z.int().min(1).max(50).nullable(),
  maxSpawnDepth: z.int().min(1).max(10).nullable(),
  subagentModel: ModelSchema.nullable(),
  summary: z.boolean(),
  linksEnabled: z.boolean(),
  linksSee: z.enum(LINKS_SEE),
  linksSend: z.enum(LINKS_SEND),
  linksSpawn: z.enum(LINKS_SPAWN),
  linksSpawnWhere: z.enum(LINKS_SPAWN_WHERE),
  linksMaxAgents: z.int().min(LINKS_MAX_AGENTS_RANGE.min).max(LINKS_MAX_AGENTS_RANGE.max),
  linksMaxDepth: z.int().min(LINKS_MAX_DEPTH_RANGE.min).max(LINKS_MAX_DEPTH_RANGE.max)
}

/** Predeterminados de los agentes nuevos (los del equipo, `HostSettings.agentDefaults`). */
export const AgentDefaultsSchema: z.ZodType<AgentDefaults> = z.object(agentDefaultsShape)

/** «Nuevos agentes» de un space o un repo: solo los campos que cambia (una clave desconocida se rechaza). */
export const AgentDefaultsPatchSchema: z.ZodType<AgentDefaultsPatch> = z.object(agentDefaultsShape).partial().strict()

/** `agent-defaults:set-level`: campos que se fijan y campos que vuelven a heredarse (nunca el mismo en los dos). */
export const AgentDefaultsChangeSchema: z.ZodType<AgentDefaultsChange> = z
  .object({
    set: AgentDefaultsPatchSchema,
    unset: z.array(z.enum(AGENT_DEFAULTS_KEYS)).max(AGENT_DEFAULTS_KEYS.length)
  })
  .strict()
  .refine((c) => !c.unset.some((key) => Object.hasOwn(c.set, key)), 'Un campo no puede fijarse y quitarse a la vez.')

const VoiceLanguageSchema = z.string().regex(/^[A-Za-z][A-Za-z -]{1,39}$/).nullable()

const clientPrefsShape = {
  soundEnabled: z.boolean(),
  volume: z.number().min(0).max(1),
  theme: z.enum(APP_THEMES),
  checkUpdates: z.boolean(),
  docsFont: DocsFontSchema.optional(),
  assistMachines: z.array(z.string().regex(DEVICE_ID_PATTERN)).max(100).optional()
}

const hostSettingsShape = {
  agentDefaults: AgentDefaultsSchema,
  voiceLanguage: VoiceLanguageSchema
}

/** Preferencias del visor. */
export const ClientPrefsSchema: z.ZodType<ClientPrefs> = z.object(clientPrefsShape)

/** Cambio parcial de las preferencias del visor: solo sus claves (una del anfitrión se rechaza). */
export const ClientPrefsPatchSchema: z.ZodType<Partial<ClientPrefs>> = z.object(clientPrefsShape).partial().strict()

/** Ajustes del anfitrión. */
export const HostSettingsSchema: z.ZodType<HostSettings> = z.object(hostSettingsShape)

/** Cambio parcial de los ajustes del anfitrión: solo sus claves. `agentDefaults` va completo. */
export const HostSettingsPatchSchema: z.ZodType<Partial<HostSettings>> = z.object(hostSettingsShape).partial().strict()

/** Opciones de «Parar este equipo» (`host:stop`). */
export const HostStopOptionsSchema: z.ZodType<HostStopOptions> = z.object({ forUpdate: z.boolean().optional() }).strict()

/** `github:status`: `refresh` salta la caché corta. */
export const GithubStatusOptionsSchema: z.ZodType<GithubStatusOptions> = z
  .object({ refresh: z.boolean().optional() })
  .strict()

/** Alias del perfil (`profile:set`): recortado y sin saltos de línea; vacío (o null) = sin alias. */
export const ProfileAliasSchema = z
  .string()
  .trim()
  .max(PROFILE_ALIAS_MAX, `El alias es demasiado largo (máx. ${PROFILE_ALIAS_MAX} caracteres).`)
  .refine((s) => !CONTROL_CHARS.test(s), 'El alias no puede tener saltos de línea ni caracteres de control.')
  .nullable()
  .transform((s) => (s === '' ? null : s))

/** Escucha por Tailscale (`listen:set`): puerto 0 = uno libre cualquiera (pruebas). */
export const ListenPatchSchema: z.ZodType<ListenPatch> = z
  .object({ enabled: z.boolean().optional(), port: z.int().min(0).max(65535).optional() })
  .strict()

/** `deviceId` de un dispositivo emparejado (el que mandó su visor en `pair`). */
export const DeviceIdSchema = z.string().regex(DEVICE_ID_PATTERN, 'Identificador de dispositivo no válido')

/** El plan de energía que se enseñó (`power:apply`/`power:restore`): por ajuste, de qué valor a cuál, sin repetir. */
const PowerValueSchema = z.int().min(0).max(POWER_VALUE_MAX)
export const PowerPlanSchema = z
  .array(z.object({ id: z.enum(POWER_SETTING_IDS), from: PowerValueSchema, to: PowerValueSchema }).strict())
  .max(POWER_SETTING_IDS.length)
  .refine((plan) => new Set(plan.map((c) => c.id)).size === plan.length, 'Un ajuste repetido en el plan de energía')

// ── Otras máquinas en el visor (`machines:*`) ──

/** `machineId` de una máquina de la lista (el de su `host.json`: un UUID en la práctica). */
export const MachineIdSchema = z.string().regex(DEVICE_ID_PATTERN, 'Identificador de máquina no válido')
/** Lo que escribe el usuario en «Dirección» (lo interpreta `parseMachineAddress` en main). */
export const MachineAddressInputSchema = z.string().max(300, 'Esa dirección es demasiado larga.')
/** El código tal como lo teclea el usuario (con espacios o guiones; lo normaliza main). */
export const PairCodeInputSchema = z.string().max(32, 'El código tiene 6 caracteres.')
export const MachineNameSchema = z.string().max(MACHINE_NAME_MAX, 'El nombre es demasiado largo.')
/** Nombre nuevo de esta máquina («Este equipo», `name` de `host.json`): sin vacíos ni saltos de línea. */
export const HostMachineNameSchema = z
  .string()
  .trim()
  .min(1, 'Escribe un nombre para este equipo.')
  .max(MACHINE_NAME_MAX, 'El nombre es demasiado largo.')
  .refine((s) => !CONTROL_CHARS.test(s), 'El nombre no puede tener saltos de línea ni caracteres de control.')
export const HiddenSpacesSchema = z.array(z.string().min(1).max(200)).max(1000)
/** Un icono del catálogo, al elegirlo (al leerlo de un archivo o del protocolo, `parseMachineIcon`). */
export const MachineIconSchema = z.enum(MACHINE_ICONS, 'Icono no válido')

// ── Fase 3: servidores de desarrollo ──

export const ServerNameSchema = z
  .string()
  .trim()
  .min(1, 'El nombre es obligatorio')
  .max(60, 'El nombre es demasiado largo (máx. 60)')
  .refine((s) => !CONTROL_CHARS.test(s), 'El nombre no puede tener saltos de línea ni caracteres de control')

/** Una sola línea: se pasa tal cual a la shell del usuario. */
export const ServerCommandSchema = z
  .string()
  .trim()
  .min(1, 'El comando es obligatorio')
  .max(2000, 'El comando es demasiado largo')
  .refine((s) => !CONTROL_CHARS.test(s), 'El comando debe ir en una sola línea')

/** Subcarpeta relativa ('' = raíz): sin rutas absolutas ni `..`. main comprueba además que no salga del proyecto. */
export const ServerCwdSchema = z
  .string()
  .trim()
  .max(1024)
  .refine((s) => !CONTROL_CHARS.test(s), 'Subcarpeta con caracteres no válidos')
  .refine((s) => !/^([\\/]|[A-Za-z]:)/.test(s), 'La subcarpeta debe ser relativa al proyecto')
  .refine((s) => !s.split(/[\\/]+/).includes('..'), 'La subcarpeta no puede salir del proyecto')

export const PortSchema = z.int().min(1).max(65535)

export const ServerEnvSchema = z
  .record(
    z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Nombre de variable no válido').max(200),
    z.string().max(10_000).refine((s) => !s.includes('\u0000'), 'Valor con caracteres no válidos')
  )
  .refine((env) => Object.keys(env).length <= 100, 'Demasiadas variables (máx. 100)')

const devServerFields = {
  projectPath: PathSchema,
  name: ServerNameSchema,
  command: ServerCommandSchema,
  cwd: ServerCwdSchema,
  port: PortSchema.nullable(),
  env: ServerEnvSchema
}

export const DevServerConfigSchema: z.ZodType<DevServerConfig> = z.object({ id: IdSchema, ...devServerFields })

export const DevServerConfigInputSchema: z.ZodType<DevServerConfigInput> = z.object({
  id: IdSchema.optional(),
  ...devServerFields
})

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

// ── Fase 4: ajustes del proyecto ──

/** Valor JSON con topes (llega del renderer). */
export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string().max(100_000),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema).max(1000),
    z.record(z.string().max(500), JsonValueSchema)
  ])
)

const JsonObjectSchema = z.record(z.string().max(500), JsonValueSchema)

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i

/** Nombre de archivo de agente (sin `.md`) o de carpeta de skill: sin rutas, sin `..`, sin nombres reservados. */
export const ConfigNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, 'Nombre no válido: letras, números, punto, guion y guion bajo')
  .refine((s) => !s.includes('..') && !s.endsWith('.'), 'Nombre no válido')
  .refine((s) => !WINDOWS_RESERVED.test(s.split('.')[0] ?? s), 'Ese nombre está reservado en Windows')

const SettingsScopeSchema = z.enum(SETTINGS_SCOPES)

export const ConfigFileRefSchema: z.ZodType<ConfigFileRef> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('claudeMd'), file: z.enum(CLAUDE_MD_FILES) }),
  z.object({ kind: z.literal('settings'), scope: SettingsScopeSchema }),
  z.object({ kind: z.literal('agent'), file: ConfigNameSchema }),
  z.object({ kind: z.literal('skill'), dir: ConfigNameSchema }),
  z.object({ kind: z.literal('mcp') }),
  z.object({ kind: z.literal('agentsMd') }),
  z.object({ kind: z.literal('grokAgent'), file: ConfigNameSchema })
])

const singleLine = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => !CONTROL_CHARS.test(s), 'Sin saltos de línea ni caracteres de control')

const StringRecordSchema = z
  .record(z.string().min(1).max(500), z.string().max(10_000))
  .refine((r) => Object.keys(r).length <= 200, 'Demasiadas entradas (máx. 200)')

export const CommandHookSchema: z.ZodType<CommandHook> = z.object({
  type: z.literal('command'),
  command: singleLine(10_000).refine((s) => s.trim().length > 0, 'El comando es obligatorio'),
  args: z.array(z.string().max(10_000)).max(100).optional(),
  timeout: z.int().min(1).max(86_400).optional(),
  async: z.boolean().optional(),
  shell: z.enum(['bash', 'powershell']).optional()
})

export const McpServerConfigSchema: z.ZodType<McpServerConfig> = z.union([
  z.object({
    type: z.literal('http'),
    url: singleLine(8192).refine((s) => {
      try {
        const u = new URL(s)
        return u.protocol === 'http:' || u.protocol === 'https:'
      } catch {
        return false
      }
    }, 'La URL debe ser http o https'),
    headers: StringRecordSchema.optional()
  }),
  z.object({
    type: z.literal('stdio').optional(),
    command: singleLine(2000).refine((s) => s.trim().length > 0, 'El comando es obligatorio'),
    args: z.array(z.string().max(10_000)).max(200).optional(),
    env: StringRecordSchema.optional()
  })
])

const McpNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, 'Nombre de servidor no válido: letras, números, punto, guion y guion bajo')

/** Evento de un hook ya existente (puede ser de una versión más nueva que la lista documentada). */
const HookEventSchema = z.string().regex(/^[A-Za-z]{1,64}$/, 'Evento no válido')
const MatcherSchema = singleLine(1000)
const IndexSchema = z.int().min(0).max(10_000)
const MAX_TEXT = 2_000_000

export const ConfigEditSchema: z.ZodType<ConfigEdit> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), ref: ConfigFileRefSchema, content: z.string().max(MAX_TEXT) }),
  z.object({
    kind: z.literal('settingsSet'),
    scope: SettingsScopeSchema,
    changes: z
      .array(z.object({ path: z.array(z.string().min(1).max(500)).min(1).max(10), value: JsonValueSchema }))
      .min(1)
      .max(50)
  }),
  z.object({
    kind: z.literal('agentSave'),
    file: ConfigNameSchema,
    previousFile: ConfigNameSchema.optional(),
    frontmatter: JsonObjectSchema,
    body: z.string().max(MAX_TEXT)
  }),
  z.object({
    kind: z.literal('skillSave'),
    dir: ConfigNameSchema,
    previousDir: ConfigNameSchema.optional(),
    frontmatter: JsonObjectSchema,
    body: z.string().max(MAX_TEXT)
  }),
  z.object({
    kind: z.literal('delete'),
    ref: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('agent'), file: ConfigNameSchema }),
      z.object({ kind: z.literal('skill'), dir: ConfigNameSchema }),
      z.object({ kind: z.literal('grokAgent'), file: ConfigNameSchema })
    ])
  }),
  z.object({
    kind: z.literal('grokAgentSave'),
    file: ConfigNameSchema,
    previousFile: ConfigNameSchema.optional(),
    frontmatter: JsonObjectSchema,
    body: z.string().max(MAX_TEXT)
  }),
  z.object({
    kind: z.literal('agentCopyToGrok'),
    file: ConfigNameSchema,
    target: ConfigNameSchema.optional(),
    overwrite: z.boolean().optional()
  }),
  z.object({ kind: z.literal('migrateToAgentsMd') }),
  z.object({
    kind: z.literal('mcpSet'),
    name: McpNameSchema,
    previousName: McpNameSchema.optional(),
    server: McpServerConfigSchema.nullable()
  }),
  z.object({
    kind: z.literal('hookAdd'),
    scope: SettingsScopeSchema,
    event: z.enum(HOOK_EVENT_NAMES),
    matcher: MatcherSchema,
    hook: CommandHookSchema
  }),
  z.object({
    kind: z.literal('hookUpdate'),
    scope: SettingsScopeSchema,
    event: HookEventSchema,
    groupIndex: IndexSchema,
    hookIndex: IndexSchema,
    matcher: MatcherSchema,
    hook: CommandHookSchema
  }),
  z.object({
    kind: z.literal('hookDelete'),
    scope: SettingsScopeSchema,
    event: HookEventSchema,
    groupIndex: IndexSchema,
    hookIndex: IndexSchema
  }),
  z.object({
    kind: z.literal('hookDisable'),
    scope: SettingsScopeSchema,
    event: HookEventSchema,
    groupIndex: IndexSchema,
    hookIndex: IndexSchema
  }),
  z.object({ kind: z.literal('hookEnable'), disabledId: IdSchema })
])

/** Huellas de `configPreview` (por ruta relativa; null = no existía). */
const BaseHashesSchema = z
  .record(z.string().min(1).max(1024), z.string().regex(/^[0-9a-f]{64}$/).nullable())
  .refine((r) => Object.keys(r).length <= 10, 'Demasiados archivos')

// ── Ajustes en cascada (`./cascade`) ──

const MachineLevelSchema = z.object({ kind: z.literal('machine') }).strict()
const SpaceLevelSchema = z.object({ kind: z.literal('space'), spaceId: IdSchema }).strict()
// La ruta del repo se comprueba en main contra los repos de los spaces (`requireRepo`), como en `config:*`.
const RepoLevelSchema = z.object({ kind: z.literal('repo'), projectPath: PathSchema }).strict()

/** Un nivel de ajustes: equipo, space (por id) o repo (por su ruta registrada). Lo usan los canales y el store. */
export const ConfigLevelSchema: z.ZodType<ConfigLevel> = z.discriminatedUnion('kind', [
  MachineLevelSchema,
  SpaceLevelSchema,
  RepoLevelSchema
])
/** Equipo o space: los niveles que se heredan (aprobación de sus MCP). */
export const UpperLevelSchema: z.ZodType<UpperLevel> = z.discriminatedUnion('kind', [MachineLevelSchema, SpaceLevelSchema])
/** Space o repo: los niveles que heredan («No usar aquí»). */
export const InheritingLevelSchema: z.ZodType<InheritingLevel> = z.discriminatedUnion('kind', [
  SpaceLevelSchema,
  RepoLevelSchema
])

export const CascadeSectionSchema = z.enum(CASCADE_SECTIONS)
/** sha256 en hex (huella de un servidor MCP o de un hook; ver `canonicalJson`). */
export const FingerprintSchema = z.string().regex(FINGERPRINT_PATTERN, 'Huella no válida')
/** Nombre de un elemento heredado (`cascadeItemName`, servidor MCP o huella de hook). */
export const CascadeItemNameSchema = singleLine(500).refine((s) => s.trim().length > 0, 'Nombre no válido')

// ── «Nuevos agentes» de los demás proveedores (`./cascade`) ──

/** Un proveedor con «Nuevos agentes» propios (nunca Claude: los suyos van por `agent-defaults:*`). */
export const DefaultsProviderIdSchema: z.ZodType<DefaultsProviderId> = z.custom<DefaultsProviderId>(
  (value) => ProviderIdSchema.safeParse(value).success && isDefaultsProvider(value as DefaultsProviderId),
  'Proveedor no válido (los «Nuevos agentes» de Claude van aparte).'
)

/**
 * Lo que fija un nivel para un proveedor (una clave desconocida se rechaza). Catálogos de cualquier proveedor: los de
 * ese proveedor los comprueba main con `providerDefaultsError`.
 */
export const ProviderAgentDefaultsPatchSchema: z.ZodType<ProviderAgentDefaultsPatch> = z
  .object({
    model: ModelSchema.nullable(),
    effort: AgentEffortSchema.nullable(),
    permissionMode: AgentPermissionModeSchema.nullable()
  })
  .partial()
  .strict()

export const ProviderDefaultsChangeSchema: z.ZodType<ProviderDefaultsChange> = z
  .object({
    set: ProviderAgentDefaultsPatchSchema,
    unset: z.array(z.enum(PROVIDER_DEFAULTS_KEYS)).max(PROVIDER_DEFAULTS_KEYS.length)
  })
  .strict()
  .refine((c) => !c.unset.some((key) => Object.hasOwn(c.set, key)), 'Un campo no puede fijarse y quitarse a la vez.')

type ArgSchemas<K extends keyof InvokeContract> = {
  [C in K]: z.ZodType<InvokeContract[C]['args']>
}

type DispatchArgSchemas<K extends HostDispatchChannel> = {
  [C in K]: z.ZodType<HostDispatchContract[C]['args']>
}

/** Texto para Claude al rechazar un permiso o pedir cambios en un plan. Admite saltos de línea. */
export const REQUEST_MESSAGE_MAX = 10_000

/** Respuesta a la petición abierta de un agente. Main comprueba además que encaja con lo que se pidió. */
export const AgentRequestResponseSchema: z.ZodType<AgentRequestResponse> = z.discriminatedUnion('decision', [
  z
    .object({
      decision: z.literal('allow'),
      // Solo en `spawn` («Editar»): lo que el usuario cambia antes de crear.
      edit: z
        .object({
          task: z.string().trim().min(1).max(AGENT_NEW_TASK_MAX).optional(),
          name: z.string().trim().min(1).max(AGENT_NEW_NAME_MAX).nullable().optional(),
          worktree: z.boolean().optional()
        })
        .strict()
        .optional()
    })
    .strict(),
  z
    .object({
      decision: z.literal('deny'),
      message: z.string().trim().max(REQUEST_MESSAGE_MAX).nullable()
    })
    .strict(),
  z
    .object({
      decision: z.literal('answer'),
      answers: z.array(z.array(z.string().trim().min(1).max(REQUEST_MESSAGE_MAX)).min(1).max(20)).min(1).max(20)
    })
    .strict()
])

/** `backup:set`: activar o desactivar y, opcionalmente, confirmar un repo de otra cuenta. */
export const BackupSettingsPatchSchema: z.ZodType<BackupSettingsPatch> = z.strictObject({
  enabled: z.boolean(),
  confirmShared: z.boolean().optional()
})

/** Solo refs de las copias (`refs/orquesta/backup/<máquina>/<fecha>/<rama>`). */
export const BackupRefSchema = z.string().max(400).refine(isBackupRef, 'Esa no es una copia de Orquesta')

/** Validación de los argumentos de cada canal invoke del anfitrión (como tupla). */
export const hostInvokeArgSchemas: ArgSchemas<HostInvokeChannel> = {
  [HOST_INVOKE.hostInfo]: z.tuple([]),
  [HOST_INVOKE.hostMachineKind]: z.tuple([]),
  [HOST_INVOKE.spacesList]: z.tuple([]),
  [HOST_INVOKE.spacesRemove]: z.tuple([IdSchema]),
  [HOST_INVOKE.spacesSetActive]: z.tuple([IdSchema]),
  [HOST_INVOKE.spacesScan]: z.tuple([IdSchema]),
  [HOST_INVOKE.projectInspect]: z.tuple([PathSchema]),
  // El nombre se valida en el handler (`parseProjectName`) para dar el motivo exacto.
  [HOST_INVOKE.projectCreate]: z.tuple([IdSchema, z.string().max(1000)]),
  [HOST_INVOKE.projectInitPending]: z.tuple([IdSchema]),
  // La ruta solo se compara con `extraProjects` para quitarla; nunca añade nada.
  [HOST_INVOKE.projectRemoveExternal]: z.tuple([IdSchema, PathSchema]),
  [HOST_INVOKE.fsBrowse]: z.tuple([FolderHandleSchema.nullable()]),
  [HOST_INVOKE.spacesAddFromHandle]: z.tuple([FolderHandleSchema]),
  [HOST_INVOKE.projectAddFromHandle]: z.tuple([IdSchema, FolderHandleSchema]),
  [HOST_INVOKE.agentsList]: z.tuple([]),
  [HOST_INVOKE.agentLaunch]: z.tuple([LaunchRequestSchema]),
  [HOST_INVOKE.agentClose]: z.tuple([IdSchema]),
  [HOST_INVOKE.agentDismiss]: z.tuple([IdSchema]),
  [HOST_INVOKE.agentBuffer]: BufferArgsSchema,
  [HOST_INVOKE.hostSettingsGet]: z.tuple([]),
  [HOST_INVOKE.hostSettingsSet]: z.tuple([HostSettingsPatchSchema]),
  [HOST_INVOKE.rateLimitsGet]: z.tuple([]),
  [HOST_INVOKE.claudeRecheck]: z.tuple([]),
  [HOST_INVOKE.claudeAuthStatus]: z.tuple([]),
  [HOST_INVOKE.setupRun]: z.tuple([z.enum(SETUP_TASKS), TermSizeSchema, TermSizeSchema]),
  // El `agent_id` de un subagente no es un UUID ("a1142872bce5dad34"): solo [A-Za-z0-9_-].
  [HOST_INVOKE.agentSubagentPeek]: z.tuple([IdSchema, SubagentIdSchema]),
  [HOST_INVOKE.agentTurnWatch]: z.tuple([TurnWatchIdsSchema]),
  [HOST_INVOKE.agentTurnTimeline]: z.tuple([IdSchema, TurnTimelineRequestSchema]),
  [HOST_INVOKE.serversList]: z.tuple([]),
  [HOST_INVOKE.serverSave]: z.tuple([DevServerConfigInputSchema]),
  [HOST_INVOKE.serverDelete]: z.tuple([IdSchema]),
  [HOST_INVOKE.serverDetect]: z.tuple([PathSchema]),
  [HOST_INVOKE.serverStart]: z.tuple([IdSchema, z.boolean(), TermSizeSchema, TermSizeSchema]),
  [HOST_INVOKE.serverStop]: z.tuple([IdSchema]),
  [HOST_INVOKE.serverRestart]: z.tuple([IdSchema, TermSizeSchema, TermSizeSchema]),
  [HOST_INVOKE.serverOpen]: z.tuple([IdSchema]),
  [HOST_INVOKE.procBuffer]: BufferArgsSchema,
  [HOST_INVOKE.agentSetColor]: z.tuple([IdSchema, z.enum(AGENT_COLORS)]),
  [HOST_INVOKE.agentRename]: z.tuple([IdSchema, TitleSchema]),
  [HOST_INVOKE.agentRespondRequest]: z.tuple([IdSchema, IdSchema, AgentRequestResponseSchema]),
  [HOST_INVOKE.agentsHistory]: z.tuple([]),
  [HOST_INVOKE.agentResume]: z.tuple([IdSchema, TermSizeSchema, TermSizeSchema]),
  [HOST_INVOKE.agentRestart]: z.tuple([IdSchema, TermSizeSchema, TermSizeSchema]),
  [HOST_INVOKE.agentArchive]: z.tuple([IdSchema]),
  [HOST_INVOKE.agentRestore]: z.tuple([IdSchema]),
  [HOST_INVOKE.agentForget]: z.tuple([IdSchema]),
  [HOST_INVOKE.worktreeStatus]: z.tuple([IdSchema]),
  [HOST_INVOKE.worktreeRemove]: z.tuple([IdSchema, z.boolean()]),
  [HOST_INVOKE.configOverview]: z.tuple([PathSchema]),
  [HOST_INVOKE.configRead]: z.tuple([PathSchema, ConfigFileRefSchema]),
  [HOST_INVOKE.configPreview]: z.tuple([PathSchema, ConfigEditSchema]),
  [HOST_INVOKE.configApply]: z.tuple([PathSchema, ConfigEditSchema, BaseHashesSchema]),
  [HOST_INVOKE.configWatch]: z.tuple([PathSchema.nullable()]),
  // Ajustes por nivel: lo que el nivel no admite (p. ej. `CLAUDE.local.md` fuera de un repo) lo rechaza main
  // (`levelRefError` / `levelEditError`) con el motivo exacto.
  [HOST_INVOKE.configLevelOverview]: z.tuple([ConfigLevelSchema]),
  [HOST_INVOKE.configLevelRead]: z.tuple([ConfigLevelSchema, ConfigFileRefSchema]),
  [HOST_INVOKE.configLevelPreview]: z.tuple([ConfigLevelSchema, ConfigEditSchema]),
  [HOST_INVOKE.configLevelApply]: z.tuple([ConfigLevelSchema, ConfigEditSchema, BaseHashesSchema]),
  [HOST_INVOKE.configLevelWatch]: z.tuple([ConfigLevelSchema.nullable()]),
  [HOST_INVOKE.cascadeView]: z.tuple([ConfigLevelSchema]),
  // Un hook se identifica por su huella; el resto, por nombre.
  [HOST_INVOKE.cascadeSetOptOut]: z
    .tuple([InheritingLevelSchema, CascadeSectionSchema, CascadeItemNameSchema, z.boolean()])
    .refine(([, section, name]) => section !== 'hooks' || FINGERPRINT_PATTERN.test(name), 'Huella de hook no válida'),
  [HOST_INVOKE.cascadeApproveMcp]: z.tuple([UpperLevelSchema, McpNameSchema, FingerprintSchema]),
  [HOST_INVOKE.agentDefaultsGetLevel]: z.tuple([ConfigLevelSchema]),
  [HOST_INVOKE.agentDefaultsSetLevel]: z.tuple([ConfigLevelSchema, AgentDefaultsChangeSchema]),
  [HOST_INVOKE.providerDefaultsGetLevel]: z.tuple([DefaultsProviderIdSchema, ConfigLevelSchema]),
  [HOST_INVOKE.providerDefaultsSetLevel]: z.tuple([DefaultsProviderIdSchema, ConfigLevelSchema, ProviderDefaultsChangeSchema]),
  [HOST_INVOKE.accountsList]: z.tuple([]),
  [HOST_INVOKE.accountsRefresh]: z.tuple([]),
  [HOST_INVOKE.accountCreate]: z.tuple([AccountNameSchema, TermSizeSchema, TermSizeSchema]),
  [HOST_INVOKE.accountCreateFor]: z.tuple([ProviderIdSchema, AccountNameSchema, TermSizeSchema, TermSizeSchema]),
  [HOST_INVOKE.providerModels]: z.tuple([ProviderIdSchema, IdSchema.nullable()]),
  [HOST_INVOKE.accountRename]: z.tuple([IdSchema, AccountNameSchema]),
  [HOST_INVOKE.accountRemove]: z.tuple([IdSchema]),
  [HOST_INVOKE.accountLogin]: z.tuple([IdSchema, TermSizeSchema, TermSizeSchema]),
  [HOST_INVOKE.accountLogout]: z.tuple([IdSchema]),
  [HOST_INVOKE.accountSetDefault]: z.tuple([IdSchema]),
  [HOST_INVOKE.accountSetSpace]: z.tuple([IdSchema, IdSchema.nullable()]),
  // La ruta se comprueba en main contra los repos de los spaces (`findRegisteredRepo`), como en el resto.
  [HOST_INVOKE.accountSetRepo]: z.tuple([PathSchema, IdSchema.nullable()]),
  [HOST_INVOKE.devicesList]: z.tuple([]),
  [HOST_INVOKE.devicesRevoke]: z.tuple([DeviceIdSchema]),
  [HOST_INVOKE.tailscaleStatus]: z.tuple([]),
  // Sin argumentos sigue valiendo. Por el protocolo va en JSON: `[undefined]` llega como `[null]` y no vale.
  [HOST_INVOKE.githubStatus]: z.tuple([GithubStatusOptionsSchema.optional()]),
  [HOST_INVOKE.githubTasks]: z.tuple([]),
  [HOST_INVOKE.healthGet]: z.tuple([]),
  [HOST_INVOKE.healthWatch]: z.tuple([]),
  [HOST_INVOKE.availabilityGet]: z.tuple([]),
  [HOST_INVOKE.powerApply]: z.tuple([PowerPlanSchema]),
  [HOST_INVOKE.powerRestore]: z.tuple([PowerPlanSchema]),
  // La ruta se comprueba en main contra los repos de los spaces (`findRegisteredRepo`), como en el resto.
  [HOST_INVOKE.backupStatus]: z.tuple([PathSchema]),
  [HOST_INVOKE.backupSet]: z.tuple([PathSchema, BackupSettingsPatchSchema]),
  [HOST_INVOKE.backupRunNow]: z.tuple([PathSchema]),
  [HOST_INVOKE.backupList]: z.tuple([PathSchema]),
  [HOST_INVOKE.backupRestore]: z.tuple([PathSchema, BackupRefSchema]),
  [HOST_INVOKE.backupDelete]: z.tuple([PathSchema, z.enum(['this-machine', 'all'])]),
  [HOST_INVOKE.backupCreateRepo]: z.tuple([PathSchema]),
  // Docs: nivel + ruta relativa (nunca absoluta, sin `..`); la carpeta la pone el anfitrión.
  [HOST_INVOKE.docsRoots]: z.tuple([]),
  [HOST_INVOKE.docsTree]: z.tuple([DocsLevelSchema]),
  [HOST_INVOKE.docsRead]: z.tuple([DocsLevelSchema, DocRelSchema]),
  [HOST_INVOKE.docsWrite]: z.tuple([DocsLevelSchema, DocRelSchema, DocContentSchema, DocHashSchema]),
  [HOST_INVOKE.docsCreate]: z.tuple([DocsLevelSchema, DocDirRelSchema, DocNameSchema, z.enum(['note', 'dir'])]),
  [HOST_INVOKE.docsCreateRoot]: z.tuple([DocsLevelSchema]),
  [HOST_INVOKE.docsToggleTask]: z.tuple([
    DocsLevelSchema,
    DocRelSchema,
    z.number().int().min(0).max(1_000_000),
    z.string().max(10_000)
  ]),
  [HOST_INVOKE.docsReadAsset]: z.tuple([DocsLevelSchema, DocRelSchema]),
  [HOST_INVOKE.docsWatch]: z.tuple([z.array(DocsLevelSchema).max(50)]),
  [HOST_INVOKE.docsSetLevel]: z.tuple([ConfigLevelSchema, DocsLevelSettingsPatchSchema]),
  [HOST_INVOKE.docsSetMachineDir]: z.tuple([FolderHandleSchema]),
  // Assist: nada de rutas; los ids se resuelven en el anfitrión.
  [HOST_INVOKE.assistGet]: z.tuple([]),
  [HOST_INVOKE.assistConfigure]: z.tuple([AssistConfigPatchSchema]),
  [HOST_INVOKE.assistSend]: z.tuple([AssistSendTextSchema]),
  [HOST_INVOKE.assistNewConversation]: z.tuple([]),
  [HOST_INVOKE.assistPause]: z.tuple([z.boolean()]),
  [HOST_INVOKE.assistGrantAdd]: z.tuple([AssistGrantInputSchema]),
  [HOST_INVOKE.assistGrantRevoke]: z.tuple([IdSchema]),
  [HOST_INVOKE.assistRespond]: z.union([
    z.tuple([IdSchema, AssistDecisionSchema]),
    z.tuple([IdSchema, AssistDecisionSchema, AssistProposalEditSchema])
  ]),
  [HOST_INVOKE.assistUndo]: z.tuple([IdSchema]),
  [HOST_INVOKE.agentDeliver]: z.tuple([IdSchema, AssistSendTextSchema])
}

/** Canales de ámbito `local` (visor de esta máquina): las rutas salen de su diálogo nativo (ya absolutas). */
export const hostLocalInvokeArgSchemas: DispatchArgSchemas<HostLocalInvokeChannel> = {
  [HOST_LOCAL_INVOKE.spacesAddPath]: z.tuple([PathSchema]),
  [HOST_LOCAL_INVOKE.projectAddPath]: z.tuple([IdSchema, PathSchema]),
  // Sin argumentos sigue valiendo. Por el protocolo va en JSON: `[undefined]` llega como `[null]` y no vale.
  [HOST_LOCAL_INVOKE.hostStop]: z.tuple([HostStopOptionsSchema.optional()]),
  [HOST_LOCAL_INVOKE.hostStatus]: z.tuple([]),
  [HOST_LOCAL_INVOKE.listenGet]: z.tuple([]),
  [HOST_LOCAL_INVOKE.listenSet]: z.tuple([ListenPatchSchema]),
  [HOST_LOCAL_INVOKE.pairCreate]: z.tuple([]),
  [HOST_LOCAL_INVOKE.pairCancel]: z.tuple([]),
  [HOST_LOCAL_INVOKE.pairActive]: z.tuple([]),
  [HOST_LOCAL_INVOKE.autostartGet]: z.tuple([]),
  [HOST_LOCAL_INVOKE.autostartSet]: z.tuple([z.boolean()]),
  [HOST_LOCAL_INVOKE.tailscaleLogin]: z.tuple([]),
  [HOST_LOCAL_INVOKE.machineRename]: z.tuple([HostMachineNameSchema]),
  [HOST_LOCAL_INVOKE.machineSetIcon]: z.tuple([MachineIconSchema.nullable()]),
  [HOST_LOCAL_INVOKE.dictationStatus]: z.tuple([]),
  [HOST_LOCAL_INVOKE.dictationPrepare]: z.tuple([]),
  [HOST_LOCAL_INVOKE.dictationTap]: z.tuple([]),
  [HOST_LOCAL_INVOKE.dictationCancel]: z.tuple([]),
  [HOST_LOCAL_INVOKE.docsSetMachineDirPath]: z.tuple([PathSchema]),
  [HOST_LOCAL_INVOKE.docsResolvePath]: z.tuple([DocsLevelSchema, DocRelSchema.nullable()])
}

/** Todo lo que despacha el anfitrión con respuesta (lo del renderer y lo de ámbito `local`). */
export const hostDispatchArgSchemas: DispatchArgSchemas<HostDispatchChannel> = {
  ...hostInvokeArgSchemas,
  ...hostLocalInvokeArgSchemas
}

/** Validación de los argumentos de cada canal invoke del visor (como tupla). */
export const clientInvokeArgSchemas: ArgSchemas<ClientInvokeChannel> = {
  [CLIENT_INVOKE.appInfo]: z.tuple([]),
  [CLIENT_INVOKE.spacesAdd]: z.tuple([]),
  [CLIENT_INVOKE.projectAddExisting]: z.tuple([IdSchema]),
  [CLIENT_INVOKE.clipboardRead]: z.tuple([]),
  [CLIENT_INVOKE.clipboardWrite]: z.tuple([z.string().max(10_000_000)]),
  [CLIENT_INVOKE.openExternal]: z.tuple([UrlSchema]),
  [CLIENT_INVOKE.serverView]: z.tuple([MachineIdSchema, IdSchema]),
  [CLIENT_INVOKE.clientPrefsGet]: z.tuple([]),
  [CLIENT_INVOKE.clientPrefsSet]: z.tuple([ClientPrefsPatchSchema]),
  [CLIENT_INVOKE.setBadge]: z.tuple([z.int().min(0).max(999), BadgeImageSchema.nullable()]),
  [CLIENT_INVOKE.updatesCheck]: z.tuple([]),
  [CLIENT_INVOKE.updatesOpen]: z.tuple([z.enum(UPDATE_OPEN_KINDS)]),
  [CLIENT_INVOKE.updatesInstall]: z.tuple([]),
  [CLIENT_INVOKE.machineStop]: z.tuple([]),
  [CLIENT_INVOKE.thisMachineListenGet]: z.tuple([]),
  [CLIENT_INVOKE.thisMachineListenSet]: z.tuple([ListenPatchSchema]),
  [CLIENT_INVOKE.thisMachinePairCreate]: z.tuple([]),
  [CLIENT_INVOKE.thisMachinePairCancel]: z.tuple([]),
  [CLIENT_INVOKE.thisMachineTailscaleLogin]: z.tuple([]),
  [CLIENT_INVOKE.thisMachineAutostartGet]: z.tuple([]),
  [CLIENT_INVOKE.thisMachineAutostartSet]: z.tuple([z.boolean()]),
  [CLIENT_INVOKE.thisMachineRename]: z.tuple([HostMachineNameSchema]),
  [CLIENT_INVOKE.thisMachineSetIcon]: z.tuple([MachineIconSchema.nullable()]),
  [CLIENT_INVOKE.thisMachineDictationStatus]: z.tuple([]),
  [CLIENT_INVOKE.thisMachineDictationPrepare]: z.tuple([]),
  [CLIENT_INVOKE.thisMachineDictationTap]: z.tuple([]),
  [CLIENT_INVOKE.thisMachineDictationCancel]: z.tuple([]),
  [CLIENT_INVOKE.machinesList]: z.tuple([]),
  [CLIENT_INVOKE.machinesPeers]: z.tuple([]),
  [CLIENT_INVOKE.machinesPair]: z.tuple([MachineAddressInputSchema, PairCodeInputSchema]),
  [CLIENT_INVOKE.machinesRepair]: z.tuple([MachineIdSchema, PairCodeInputSchema]),
  [CLIENT_INVOKE.machinesRename]: z.tuple([MachineIdSchema, MachineNameSchema]),
  [CLIENT_INVOKE.machinesSetIcon]: z.tuple([MachineIdSchema, MachineIconSchema.nullable()]),
  [CLIENT_INVOKE.machinesDisconnect]: z.tuple([MachineIdSchema]),
  [CLIENT_INVOKE.machinesReconnect]: z.tuple([MachineIdSchema]),
  [CLIENT_INVOKE.machinesRemove]: z.tuple([MachineIdSchema]),
  [CLIENT_INVOKE.machinesSetCollapsed]: z.tuple([MachineIdSchema, z.boolean()]),
  [CLIENT_INVOKE.machinesSetHiddenSpaces]: z.tuple([MachineIdSchema, HiddenSpacesSchema]),
  [CLIENT_INVOKE.githubOpenDevice]: z.tuple([GithubUrlSchema]),
  [CLIENT_INVOKE.accountOpenDevice]: z.tuple([ProviderLoginUrlSchema]),
  [CLIENT_INVOKE.profileGet]: z.tuple([]),
  [CLIENT_INVOKE.profileSet]: z.tuple([ProfileAliasSchema]),
  [CLIENT_INVOKE.docsPickMachineDir]: z.tuple([]),
  [CLIENT_INVOKE.docsShowInFolder]: z.tuple([MachineIdSchema, DocsLevelSchema, DocRelSchema.nullable()]),
  [CLIENT_INVOKE.docsTrash]: z.tuple([MachineIdSchema, DocsLevelSchema, DocRelSchema]),
  [CLIENT_INVOKE.docsOpenObsidian]: z.tuple([MachineIdSchema, DocsLevelSchema]),
  [CLIENT_INVOKE.docsDragPrepare]: z.tuple([MachineIdSchema, DocsLevelSchema, DocRelSchema]),
  [CLIENT_INVOKE.docsDragStart]: z.tuple([]),
  [CLIENT_INVOKE.docsExportPdf]: z.tuple([DocPdfRequestSchema]),
  [CLIENT_INVOKE.docsSaveCopy]: z.tuple([z.string().min(1).max(300), DocContentSchema]),
  [CLIENT_INVOKE.docsShowSaved]: z.tuple([])
}

/** Validación de los argumentos de cada canal invoke (los dos lados). */
export const invokeArgSchemas: ArgSchemas<InvokeChannel> = { ...hostInvokeArgSchemas, ...clientInvokeArgSchemas }

type SendArgSchemas<T> = {
  [C in keyof T]: z.ZodType<T[C]>
}

/** Validación de los argumentos de cada canal send del anfitrión. */
export const hostSendArgSchemas: SendArgSchemas<HostSendContract> = {
  [HOST_SEND.agentWrite]: z.tuple([IdSchema, z.string().max(1_000_000)]),
  [HOST_SEND.agentResize]: z.tuple([IdSchema, TermSizeSchema, TermSizeSchema]),
  [HOST_SEND.procWrite]: z.tuple([IdSchema, z.string().max(1_000_000)]),
  [HOST_SEND.procResize]: z.tuple([IdSchema, TermSizeSchema, TermSizeSchema]),
  [HOST_SEND.agentRelease]: z.tuple([IdSchema]),
  [HOST_SEND.procRelease]: z.tuple([IdSchema])
}

/** Validación de los argumentos de cada canal send (hoy, todos del anfitrión). */
export const sendArgSchemas: SendArgSchemas<SendContract> = { ...hostSendArgSchemas }

// ── Herramientas del servidor MCP de Orquesta (`@shared/agentLinks`) ──

/** Id de agente tal como lo escribe otro agente: corto (8+ caracteres) o el UUID entero. */
const LinkIdSchema = z.string().trim().regex(/^[0-9a-f-]{4,36}$/i, 'id de agente no válido')

export const AgentsToolInputSchema = z
  .object({
    id: LinkIdSchema.optional(),
    scope: z.enum(LINKS_SEE).optional(),
    state: z.enum(LINK_STATES).optional()
  })
  .strict()
export type AgentsToolInput = z.infer<typeof AgentsToolInputSchema>

export const AgentSendToolInputSchema = z
  .object({ id: LinkIdSchema, text: z.string().trim().min(1).max(AGENT_SEND_MAX) })
  .strict()
export type AgentSendToolInput = z.infer<typeof AgentSendToolInputSchema>

export const AgentNewToolInputSchema = z
  .object({
    task: z.string().trim().min(1).max(AGENT_NEW_TASK_MAX),
    name: z.string().trim().min(1).max(AGENT_NEW_NAME_MAX).optional(),
    repo: z.string().trim().min(1).max(200).optional(),
    worktree: z.boolean().optional(),
    ai: ProviderIdSchema.optional(),
    model: z.string().trim().min(1).max(100).optional()
  })
  .strict()
export type AgentNewToolInput = z.infer<typeof AgentNewToolInputSchema>

export const AgentWaitToolInputSchema = z
  .object({
    ids: z.array(LinkIdSchema).min(1).max(AGENT_WAIT_MAX_IDS),
    all: z.boolean().optional(),
    seconds: z.int().min(1).max(WAIT_MAX_SECONDS).optional()
  })
  .strict()
export type AgentWaitToolInput = z.infer<typeof AgentWaitToolInputSchema>
