// Persistencia de la app: `orquesta.json` en userData, validado con zod y con escritura atómica.

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  CASCADE_SECTIONS,
  emptyOptOuts,
  FINGERPRINT_PATTERN,
  levelKey,
  parseLevelKey,
  PROVIDER_DEFAULTS_KEYS,
  type CascadeOptOuts,
  type CascadeSection,
  type ConfigLevel,
  type DefaultsProviderId,
  type InheritingLevel,
  type ProviderAgentDefaultsPatch,
  type UpperLevel
} from '@shared/cascade'
import { PROVIDER_ID_PATTERN } from '@shared/providers'
import { SETTINGS_SCOPES } from '@shared/config'
import type { DisabledHook } from '@shared/config'
import {
  AccountRecordSchema,
  AgentDefaultsPatchSchema,
  AgentDefaultsSchema,
  AgentRecordSchema,
  CascadeItemNameSchema,
  ClientPrefsSchema,
  ConfigLevelSchema,
  DevServerConfigSchema,
  HostSettingsSchema,
  IdSchema,
  JsonValueSchema,
  PathSchema,
  ProviderAgentDefaultsPatchSchema,
  SpaceSchema
} from '@shared/schemas'
import type {
  AccountRecord,
  AgentDefaults,
  AgentDefaultsPatch,
  AgentRecord,
  ClientPrefs,
  DevServerConfig,
  HostSettings,
  RateLimitWindow,
  RateLimits,
  Space,
  SpacesState
} from '@shared/types'
import {
  AGENT_DEFAULTS_KEYS,
  DEFAULT_AGENT_DEFAULTS,
  DEFAULT_CLIENT_PREFS,
  DEFAULT_HOST_SETTINGS,
  PRIMARY_ACCOUNT_NAME
} from '@shared/types'
import { DEFAULT_DOCS_LEVEL_SETTINGS } from '@shared/docs'
import { DEFAULT_ASSIST_CONFIG } from '@shared/assist'
import type { AssistConfig, AssistSession } from '@shared/assist'
import { AssistConfigSchema, normalizeAssistConfig } from '@shared/assistSchemas'
import type { DocsLevelSettings } from '@shared/docs'
import { DocsFontSchema, DocsOwnDirSchema } from '@shared/docsSchemas'
import { samePath } from '../spaces/scanRepos'
import { LEGACY_AGENT_DEFAULTS, migrateOrchestratorInstructions } from './legacyDefaults'

export const STORE_FILE = 'orquesta.json'
const SAVE_DEBOUNCE_MS = 300
const RENAME_RETRIES = 10
const RENAME_RETRY_DELAY_MS = 50

const StoreFileSchema = z.object({
  version: z.literal(1),
  spaces: z.array(SpaceSchema),
  activeSpaceId: z.string().nullable(),
  // Cada agente se valida por separado (`normalizeAgents`): uno raro (o de una versión más nueva) no aparta el archivo.
  agents: z.array(z.unknown()),
  // Fase 2. Opcional (un orquesta.json de la Fase 1 no lo tiene) y laxo: unos ajustes raros
  // no deben hacer que se aparte todo el archivo como corrupto; se normalizan al cargar.
  settings: z.unknown().optional(),
  // Fase 3. Opcional; cada servidor se valida por separado y los que no valgan se descartan.
  servers: z.array(z.unknown()).optional(),
  // Fase 4. Hooks desactivados desde la app (su copia); igual que los servidores, uno a uno.
  disabledHooks: z.array(z.unknown()).optional(),
  // 1.0.3. Últimos límites de 5 h y 7 d; laxo: si no valen, se descartan sin apartar el archivo.
  // Desde las cuentas, un mapa id de cuenta → límites (el objeto antiguo pasa a la cuenta 1).
  rateLimits: z.unknown().optional(),
  // Cuentas. Todo opcional y laxo: lo que no valga se descarta (o se rehace la cuenta 1) sin apartar el archivo.
  accounts: z.array(z.unknown()).optional(),
  defaultAccountId: z.unknown().optional(),
  spaceAccounts: z.unknown().optional(),
  repoAccounts: z.unknown().optional(),
  // Anfitrión aparte: agentes vivos al parar para actualizar, que el siguiente arranque reanuda. Laxo.
  resumeOnStart: z.unknown().optional(),
  // Ajustes en cascada (`@shared/cascade`). Opcionales y laxos: lo que no valga se descarta uno a uno.
  agentDefaultsBySpace: z.unknown().optional(),
  agentDefaultsByRepo: z.unknown().optional(),
  cascadeOptOuts: z.unknown().optional(),
  mcpApprovals: z.unknown().optional(),
  // «Nuevos agentes» de los proveedores que no son Claude, por nivel. Opcional y laxo, como lo anterior.
  providerAgentDefaults: z.unknown().optional(),
  // Docs por nivel (`@shared/docs`): carpeta y lo que se dice a los agentes. Opcional y laxo, como lo anterior.
  docsLevels: z.unknown().optional(),
  // Assist (`@shared/assist`), si esta es su máquina casa. Laxo: lo que no valga vuelve a su valor por defecto.
  assist: z.unknown().optional(),
  // Conversación de Assist de hoy (agente y día). Laxa.
  assistSession: z.unknown().optional()
})

type NormalizedKeys =
  | 'agents'
  | 'settings'
  | 'servers'
  | 'disabledHooks'
  | 'rateLimits'
  | 'accounts'
  | 'defaultAccountId'
  | 'spaceAccounts'
  | 'repoAccounts'
  | 'resumeOnStart'
  | 'agentDefaultsBySpace'
  | 'agentDefaultsByRepo'
  | 'cascadeOptOuts'
  | 'mcpApprovals'
  | 'providerAgentDefaults'
  | 'docsLevels'
  | 'assist'
  | 'assistSession'

/**
 * `settings` de `orquesta.json`: las preferencias del visor y los ajustes del anfitrión en un solo objeto plano
 * (el formato de siempre). Hacia fuera son dos cosas (`getClientPrefs`, `getHostSettings`) y cada una solo
 * escribe sus claves.
 */
export type StoredSettings = ClientPrefs & HostSettings

export type StoreData = Omit<z.infer<typeof StoreFileSchema>, NormalizedKeys> & {
  agents: AgentRecord[]
  settings: StoredSettings
  servers: DevServerConfig[]
  disabledHooks: DisabledHook[]
  /** Últimos límites por cuenta (id de cuenta → límites). */
  rateLimits: Record<string, RateLimits>
  /** La cuenta 1 (`configDir: null`) siempre existe y va primero. */
  accounts: AccountRecord[]
  defaultAccountId: string
  /** id de space → id de cuenta. */
  spaceAccounts: Record<string, string>
  /** Ruta del repo (la canónica de `findRegisteredRepo`) → id de cuenta. */
  repoAccounts: Record<string, string>
  /**
   * Ids de los agentes que seguían vivos al parar el anfitrión para actualizar: el siguiente arranque los reanuda
   * y vacía la lista. Sin ninguno, la clave no se escribe.
   */
  resumeOnStart?: string[]
  /** «Nuevos agentes» propios de cada space (id → solo los campos que cambia; el resto se hereda del equipo). */
  agentDefaultsBySpace: Record<string, AgentDefaultsPatch>
  /** Los de cada repo (ruta canónica de `findRegisteredRepo` → campos que cambia). */
  agentDefaultsByRepo: Record<string, AgentDefaultsPatch>
  /** «No usar aquí» de cada space o repo (`levelKey`), por sección. Vale para ese nivel y los de debajo. */
  cascadeOptOuts: Record<string, CascadeOptOuts>
  /** MCP del equipo o de un space aprobados en Orquesta (`levelKey` → nombre → huella de lo aprobado). */
  mcpApprovals: Record<string, Record<string, string>>
  /**
   * «Nuevos agentes» de los proveedores que no son Claude (id del proveedor → `levelKey` → campos que fija ese nivel).
   * Los de Claude nunca van aquí. Sin ninguno, `{}`.
   */
  providerAgentDefaults: Record<string, Record<string, ProviderAgentDefaultsPatch>>
  /**
   * Docs de cada nivel (`levelKey` → carpeta y casillas). Solo los que cambian algo de `DEFAULT_DOCS_LEVEL_SETTINGS`.
   * La carpeta del equipo es absoluta (elegida en un diálogo o con un handle); las demás, relativas.
   */
  docsLevels: Record<string, DocsLevelSettings>
  /** Assist en esta máquina (activado o no, IA, nivel, permisos y pausa). */
  assist: AssistConfig
  /** Su conversación de hoy: el agente y el día. */
  assistSession: AssistSession
}

/** La cuenta 1: el entorno heredado (`configDir: null`). */
export function newPrimaryAccount(now: Date = new Date(), id: string = randomUUID()): AccountRecord {
  return { id, name: PRIMARY_ACCOUNT_NAME, provider: 'claude', configDir: null, createdAt: now.toISOString() }
}

export function emptyStoreData(): StoreData {
  const primary = newPrimaryAccount()
  return {
    version: 1,
    spaces: [],
    activeSpaceId: null,
    agents: [],
    settings: { ...DEFAULT_CLIENT_PREFS, ...DEFAULT_HOST_SETTINGS },
    servers: [],
    disabledHooks: [],
    rateLimits: {},
    accounts: [primary],
    defaultAccountId: primary.id,
    spaceAccounts: {},
    repoAccounts: {},
    agentDefaultsBySpace: {},
    agentDefaultsByRepo: {},
    cascadeOptOuts: {},
    mcpApprovals: {},
    providerAgentDefaults: {},
    docsLevels: {},
    assist: { ...DEFAULT_ASSIST_CONFIG, grants: [] },
    assistSession: { agentId: null, day: null }
  }
}

export interface NormalizedAccounts {
  accounts: AccountRecord[]
  defaultAccountId: string
  spaceAccounts: Record<string, string>
  repoAccounts: Record<string, string>
  rateLimits: Record<string, RateLimits>
  /** Se creó la cuenta 1 (archivo anterior a las cuentas) o se corrigió o descartó algo. */
  changed: boolean
}

function plainObject(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

/**
 * Cuentas guardadas, una a una. La primera con `configDir: null` es la cuenta 1 (va primero); si no hay,
 * se crea (migración desde un `orquesta.json` sin cuentas). Otra con `configDir: null` sería un duplicado de
 * la 1 y se descarta. La global, las fijadas por space/repo y los límites que apunten a cuentas que no
 * existen se descartan. Los límites antiguos (un solo objeto) pasan a la cuenta 1.
 */
export function normalizeAccounts(
  raw: Pick<z.infer<typeof StoreFileSchema>, 'accounts' | 'defaultAccountId' | 'spaceAccounts' | 'repoAccounts' | 'rateLimits'>,
  spaceIds: ReadonlySet<string>,
  now: Date = new Date()
): NormalizedAccounts {
  let changed = false
  let primary: AccountRecord | null = null
  const others: AccountRecord[] = []
  const seen = new Set<string>()
  for (const item of raw.accounts ?? []) {
    const parsed = AccountRecordSchema.safeParse(item)
    if (!parsed.success || seen.has(parsed.data.id) || (parsed.data.configDir === null && primary)) {
      changed = true
      continue
    }
    seen.add(parsed.data.id)
    if (parsed.data.configDir === null) primary = parsed.data
    else others.push(parsed.data)
  }
  if (!primary) {
    primary = newPrimaryAccount(now)
    changed = true
  }
  const accounts = [primary, ...others]
  const ids = new Set(accounts.map((a) => a.id))

  let defaultAccountId = primary.id
  if (typeof raw.defaultAccountId === 'string' && ids.has(raw.defaultAccountId)) defaultAccountId = raw.defaultAccountId
  else if (raw.defaultAccountId !== undefined) changed = true

  const spaceAccounts: Record<string, string> = {}
  for (const [spaceId, accountId] of Object.entries(plainObject(raw.spaceAccounts) ?? {})) {
    if (spaceIds.has(spaceId) && typeof accountId === 'string' && ids.has(accountId)) spaceAccounts[spaceId] = accountId
    else changed = true
  }

  const repoAccounts: Record<string, string> = {}
  for (const [repo, accountId] of Object.entries(plainObject(raw.repoAccounts) ?? {})) {
    if (PathSchema.safeParse(repo).success && typeof accountId === 'string' && ids.has(accountId)) repoAccounts[repo] = accountId
    else changed = true
  }

  const rateLimits: Record<string, RateLimits> = {}
  const legacy = normalizeRateLimits(raw.rateLimits)
  if (legacy) {
    rateLimits[primary.id] = legacy
    changed = true
  } else {
    for (const [accountId, limits] of Object.entries(plainObject(raw.rateLimits) ?? {})) {
      const parsed = normalizeRateLimits(limits)
      if (parsed && ids.has(accountId)) rateLimits[accountId] = parsed
    }
  }
  return { accounts, defaultAccountId, spaceAccounts, repoAccounts, rateLimits, changed }
}

const RateLimitWindowSchema: z.ZodType<RateLimitWindow> = z.object({
  usedPercentage: z.number().nonnegative(),
  resetsAt: z.number().nonnegative()
})

export const RateLimitsSchema: z.ZodType<RateLimits> = z.object({
  fiveHour: RateLimitWindowSchema.nullable(),
  sevenDay: RateLimitWindowSchema.nullable(),
  updatedAt: z.string().nullable()
})

/** Límites guardados; null si faltan o no valen. */
export function normalizeRateLimits(raw: unknown): RateLimits | null {
  const parsed = RateLimitsSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

const disabledHookFields = {
  id: IdSchema,
  scope: z.enum(SETTINGS_SCOPES),
  // Puede ser un evento más nuevo que la lista documentada.
  event: z.string().regex(/^[A-Za-z]{1,64}$/),
  matcher: z.string(),
  hook: z.record(z.string(), JsonValueSchema),
  disabledAt: z.string()
}

/**
 * Hook desactivado guardado, con el nivel de su settings. Los anteriores a los niveles traen `projectPath` (siempre de
 * un repo) en lugar de `level`: se migran a `{ kind: 'repo', projectPath }` y se guardan así con el siguiente cambio.
 */
export const DisabledHookSchema: z.ZodType<DisabledHook> = z.union([
  z.object({ ...disabledHookFields, level: ConfigLevelSchema }),
  z
    .object({ ...disabledHookFields, projectPath: PathSchema })
    .transform(({ projectPath, ...rest }) => ({ ...rest, level: { kind: 'repo' as const, projectPath } }))
])

/** Hooks desactivados que validan; el resto se descarta uno a uno. */
export function normalizeDisabledHooks(raw: unknown[] | undefined): { hooks: DisabledHook[]; dropped: number } {
  const hooks: DisabledHook[] = []
  let dropped = 0
  const seen = new Set<string>()
  for (const item of raw ?? []) {
    const parsed = DisabledHookSchema.safeParse(item)
    if (parsed.success && !seen.has(parsed.data.id)) {
      seen.add(parsed.data.id)
      hooks.push(parsed.data)
    } else {
      dropped++
    }
  }
  return { hooks, dropped }
}

/**
 * Agentes guardados que validan; el resto se descarta uno a uno (sin apartar el archivo), igual que un id repetido.
 * Un `provider` que esta versión no conoce se conserva tal cual (el agente se ve, pero no se lanza).
 */
export function normalizeAgents(raw: unknown[] | undefined): { agents: AgentRecord[]; dropped: number } {
  const agents: AgentRecord[] = []
  let dropped = 0
  const seen = new Set<string>()
  for (const item of raw ?? []) {
    const parsed = AgentRecordSchema.safeParse(item)
    if (parsed.success && !seen.has(parsed.data.id)) {
      seen.add(parsed.data.id)
      agents.push(parsed.data)
    } else {
      dropped++
    }
  }
  return { agents, dropped }
}

/** Servidores guardados que validan; el resto se descarta uno a uno (sin apartar el archivo). */
export function normalizeServers(raw: unknown[] | undefined): { servers: DevServerConfig[]; dropped: number } {
  const servers: DevServerConfig[] = []
  let dropped = 0
  const seen = new Set<string>()
  for (const item of raw ?? []) {
    const parsed = DevServerConfigSchema.safeParse(item)
    if (parsed.success && !seen.has(parsed.data.id)) {
      seen.add(parsed.data.id)
      servers.push(parsed.data)
    } else {
      dropped++
    }
  }
  return { servers, dropped }
}

/**
 * Predeterminados de agentes guardados, campo a campo: lo que no valga o falte se queda con `base` (en un archivo que
 * ya existía, `LEGACY_AGENT_DEFAULTS`). Las instrucciones viejas por defecto pasan a las nuevas.
 */
export function normalizeAgentDefaults(raw: unknown, base: AgentDefaults = DEFAULT_AGENT_DEFAULTS): AgentDefaults {
  const defaults: AgentDefaults = { ...base }
  if (typeof raw !== 'object' || raw === null) return defaults
  const src = raw as Record<string, unknown>
  for (const key of Object.keys(DEFAULT_AGENT_DEFAULTS) as (keyof AgentDefaults)[]) {
    const candidate = { ...defaults, [key]: src[key] }
    if (AgentDefaultsSchema.safeParse(candidate).success) Object.assign(defaults, { [key]: src[key] })
  }
  defaults.instructions = migrateOrchestratorInstructions(defaults.instructions)
  return defaults
}

function asRecord(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
}

/**
 * `base` con las claves `keys` de `src` que validan con `schema` (una a una). Las claves que no son de este
 * lado se ignoran: así el visor y el anfitrión leen cada uno lo suyo del mismo `settings`.
 */
function pickValid<T extends object>(
  src: Record<string, unknown>,
  base: T,
  schema: z.ZodType<T>,
  keys: readonly (keyof T & string)[]
): T {
  const out = { ...base }
  for (const key of keys) {
    if (schema.safeParse({ ...out, [key]: src[key] }).success) Object.assign(out, { [key]: src[key] })
  }
  return out
}

/** Preferencias del visor guardadas en `settings`; lo que no valga se queda con el valor por defecto. */
/** La conversación de Assist guardada; lo que no valga, vacío. */
export function normalizeAssistSession(raw: unknown): AssistSession {
  const src = asRecord(raw)
  const agentId = IdSchema.safeParse(src['agentId'])
  const day = typeof src['day'] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(src['day']) ? src['day'] : null
  return { agentId: agentId.success ? agentId.data : null, day }
}

export function normalizeClientPrefs(raw: unknown): ClientPrefs {
  const keys = Object.keys(DEFAULT_CLIENT_PREFS) as (keyof ClientPrefs)[]
  const src = asRecord(raw)
  const prefs = pickValid(src, DEFAULT_CLIENT_PREFS, ClientPrefsSchema, keys)
  // Opcional (sin valor por defecto en el archivo): solo si el guardado vale.
  const docsFont = DocsFontSchema.safeParse(src['docsFont'])
  const out = docsFont.success ? { ...prefs, docsFont: docsFont.data } : prefs
  const assistMachines = ClientPrefsSchema.safeParse({ ...prefs, assistMachines: src['assistMachines'] })
  return assistMachines.success && assistMachines.data.assistMachines
    ? { ...out, assistMachines: assistMachines.data.assistMachines }
    : out
}

/**
 * Ajustes del anfitrión guardados en `settings`; lo que no valga se queda con el valor por defecto. `agentDefaultsBase`:
 * lo que vale un campo de «Nuevos agentes» que falte (ver `normalizeAgentDefaults`).
 */
export function normalizeHostSettings(raw: unknown, agentDefaultsBase: AgentDefaults = DEFAULT_AGENT_DEFAULTS): HostSettings {
  const src = asRecord(raw)
  // `agentDefaults` va campo a campo: uno raro no se lleva por delante los demás.
  const agentDefaults = normalizeAgentDefaults(src['agentDefaults'], agentDefaultsBase)
  const base: HostSettings = { ...DEFAULT_HOST_SETTINGS, agentDefaults }
  const keys = (Object.keys(DEFAULT_HOST_SETTINGS) as (keyof HostSettings)[]).filter((k) => k !== 'agentDefaults')
  return pickValid(src, base, HostSettingsSchema, keys)
}

/** `resumeOnStart`: solo ids válidos y sin repetir; lo demás se descarta. */
export function normalizeResumeOnStart(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const ids = raw.filter((id): id is string => IdSchema.safeParse(id).success)
  return [...new Set(ids)]
}

// ── Ajustes en cascada ──

/** Como mucho, tantos «No usar aquí» por sección y tantas aprobaciones de MCP por nivel (lo de más se descarta). */
export const MAX_OPT_OUTS_PER_SECTION = 500
export const MAX_MCP_APPROVALS_PER_LEVEL = 500

/** Parche de «Nuevos agentes» guardado, campo a campo: lo que no valga (o no se conozca) se descarta. */
export function normalizeAgentDefaultsPatch(raw: unknown): AgentDefaultsPatch {
  const patch: AgentDefaultsPatch = {}
  const src = plainObject(raw)
  if (!src) return patch
  for (const key of AGENT_DEFAULTS_KEYS) {
    if (!Object.hasOwn(src, key) || src[key] === undefined) continue
    if (AgentDefaultsPatchSchema.safeParse({ [key]: src[key] }).success) Object.assign(patch, { [key]: src[key] })
  }
  if (patch.instructions !== undefined) patch.instructions = migrateOrchestratorInstructions(patch.instructions)
  return patch
}

/** Parches por space o por repo: claves válidas (`keyOk`) y parches con algún campo; lo demás se descarta. */
export function normalizeAgentDefaultsPatches(
  raw: unknown,
  keyOk: (key: string) => boolean
): Record<string, AgentDefaultsPatch> {
  const out: Record<string, AgentDefaultsPatch> = {}
  for (const [key, value] of Object.entries(plainObject(raw) ?? {})) {
    if (!keyOk(key)) continue
    const patch = normalizeAgentDefaultsPatch(value)
    if (Object.keys(patch).length > 0) out[key] = patch
  }
  return out
}

/** Un nombre de «No usar aquí» válido para su sección (los hooks van por su huella). */
function validOptOutName(section: CascadeSection, name: unknown): name is string {
  if (!CascadeItemNameSchema.safeParse(name).success) return false
  return section !== 'hooks' || FINGERPRINT_PATTERN.test(name as string)
}

/** ¿Clave de un space que existe o de un repo con ruta válida? (los que heredan: «No usar aquí»). */
function inheritingKeyOk(key: string, spaceIds: ReadonlySet<string>): boolean {
  const level = parseLevelKey(key)
  if (level?.kind === 'space') return spaceIds.has(level.spaceId)
  if (level?.kind === 'repo') return PathSchema.safeParse(level.projectPath).success
  return false
}

/** «No usar aquí» guardados: niveles space (que existan) o repo, nombres válidos, sin repetir; vacíos fuera. */
export function normalizeCascadeOptOuts(raw: unknown, spaceIds: ReadonlySet<string>): Record<string, CascadeOptOuts> {
  const out: Record<string, CascadeOptOuts> = {}
  for (const [key, value] of Object.entries(plainObject(raw) ?? {})) {
    if (!inheritingKeyOk(key, spaceIds)) continue
    const src = plainObject(value) ?? {}
    const optOuts = emptyOptOuts()
    for (const section of CASCADE_SECTIONS) {
      const list = Array.isArray(src[section]) ? (src[section] as unknown[]) : []
      const names = list.filter((name): name is string => validOptOutName(section, name))
      optOuts[section] = [...new Set(names)].slice(0, MAX_OPT_OUTS_PER_SECTION)
    }
    if (CASCADE_SECTIONS.some((section) => optOuts[section].length > 0)) out[key] = optOuts
  }
  return out
}

/** Aprobaciones de MCP guardadas: niveles equipo o space (que exista), nombre válido y huella sha256. */
export function normalizeMcpApprovals(raw: unknown, spaceIds: ReadonlySet<string>): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const [key, value] of Object.entries(plainObject(raw) ?? {})) {
    const level = parseLevelKey(key)
    if (!level || level.kind === 'repo' || (level.kind === 'space' && !spaceIds.has(level.spaceId))) continue
    const approved: Record<string, string> = {}
    for (const [name, fingerprint] of Object.entries(plainObject(value) ?? {}).slice(0, MAX_MCP_APPROVALS_PER_LEVEL)) {
      if (CascadeItemNameSchema.safeParse(name).success && typeof fingerprint === 'string' && FINGERPRINT_PATTERN.test(fingerprint)) {
        approved[name] = fingerprint
      }
    }
    if (Object.keys(approved).length > 0) out[key] = approved
  }
  return out
}

/** Como mucho, tantos niveles con docs propios (lo de más se descarta). */
export const MAX_DOCS_LEVELS = 2000

/** Docs por nivel guardados: lo que no valga se descarta (el nivel entero si su clave o su carpeta no valen). */
export function normalizeDocsLevels(raw: unknown, spaceIds: ReadonlySet<string>): Record<string, DocsLevelSettings> {
  const out: Record<string, DocsLevelSettings> = {}
  for (const [key, value] of Object.entries(plainObject(raw) ?? {}).slice(0, MAX_DOCS_LEVELS)) {
    const level = parseLevelKey(key)
    const src = plainObject(value)
    if (!level || !src || (level.kind === 'space' && !spaceIds.has(level.spaceId))) continue
    if (level.kind === 'repo' && !PathSchema.safeParse(level.projectPath).success) continue
    const dir = src['dir']
    const dirOk =
      dir === null ||
      dir === undefined ||
      (level.kind === 'machine' ? PathSchema.safeParse(dir).success : DocsOwnDirSchema.safeParse(dir).success)
    if (!dirOk) continue
    out[key] = {
      dir: typeof dir === 'string' ? dir : null,
      tellAgents: src['tellAgents'] === true,
      grantAccess: src['grantAccess'] === true
    }
  }
  return out
}

/** Como mucho, tantos niveles con «Nuevos agentes» propios por proveedor (lo de más se descarta). */
export const MAX_PROVIDER_DEFAULTS_LEVELS = 2000

/** Un parche de «Nuevos agentes» de un proveedor, campo a campo: lo que no valga (o no se conozca) se descarta. */
export function normalizeProviderDefaultsPatch(raw: unknown): ProviderAgentDefaultsPatch {
  const patch: ProviderAgentDefaultsPatch = {}
  const src = plainObject(raw)
  if (!src) return patch
  for (const key of PROVIDER_DEFAULTS_KEYS) {
    if (!Object.hasOwn(src, key) || src[key] === undefined) continue
    if (ProviderAgentDefaultsPatchSchema.safeParse({ [key]: src[key] }).success) Object.assign(patch, { [key]: src[key] })
  }
  return patch
}

/**
 * «Nuevos agentes» por proveedor guardados: nunca Claude; un proveedor que esta versión no conoce se conserva (lo dejó
 * una más nueva). Niveles: equipo, space que exista o repo con ruta válida; parches vacíos fuera.
 */
export function normalizeProviderAgentDefaults(
  raw: unknown,
  spaceIds: ReadonlySet<string>
): Record<string, Record<string, ProviderAgentDefaultsPatch>> {
  const out: Record<string, Record<string, ProviderAgentDefaultsPatch>> = {}
  for (const [provider, levels] of Object.entries(plainObject(raw) ?? {})) {
    if (provider === 'claude' || !PROVIDER_ID_PATTERN.test(provider)) continue
    const byLevel: Record<string, ProviderAgentDefaultsPatch> = {}
    for (const [key, value] of Object.entries(plainObject(levels) ?? {}).slice(0, MAX_PROVIDER_DEFAULTS_LEVELS)) {
      const level = parseLevelKey(key)
      if (!level) continue
      if (level.kind !== 'machine' && !inheritingKeyOk(key, spaceIds)) continue
      const patch = normalizeProviderDefaultsPatch(value)
      if (Object.keys(patch).length > 0) byLevel[key] = patch
    }
    if (Object.keys(byLevel).length > 0) out[provider] = byLevel
  }
  return out
}

/**
 * El `settings` de `orquesta.json` con los dos lados normalizados. Un archivo antiguo puede traer más claves
 * (p. ej. `showCost`): se ignoran al cargar. Siempre es un archivo que ya existía: lo que falte de «Nuevos agentes» vale
 * lo de antes de 1.4.3 (`LEGACY_AGENT_DEFAULTS`); una instalación nueva no pasa por aquí (`emptyStoreData`).
 */
export function normalizeSettings(raw: unknown): StoredSettings {
  return { ...normalizeClientPrefs(raw), ...normalizeHostSettings(raw, LEGACY_AGENT_DEFAULTS) }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function isRetryableFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

/**
 * Escribe en un temporal y lo renombra encima. En Windows reintenta si el antivirus o un indexador bloquean el archivo.
 * `mode`: permisos del archivo nuevo (p. ej. 0o600 para un token; en Windows no se aplica).
 */
export async function writeFileAtomic(file: string, content: string, options: { mode?: number } = {}): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  await fs.writeFile(tmp, content, { encoding: 'utf8', ...(options.mode !== undefined ? { mode: options.mode } : {}) })
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmp, file)
      return
    } catch (error) {
      if (attempt < RENAME_RETRIES && isRetryableFsError(error)) {
        await sleep(RENAME_RETRY_DELAY_MS * (attempt + 1))
        continue
      }
      await fs.rm(tmp, { force: true }).catch(() => undefined)
      throw error
    }
  }
}

function timestampForFile(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-')
}

export class AppStore {
  private data: StoreData = emptyStoreData()
  private saveTimer: NodeJS.Timeout | null = null
  private saving: Promise<void> = Promise.resolve()
  readonly file: string

  constructor(dir: string) {
    this.file = join(dir, STORE_FILE)
  }

  /** Carga el archivo. Si está corrupto, lo aparta como `orquesta.json.corrupt-<fecha>` y empieza vacío. */
  async load(): Promise<void> {
    let raw: string
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.data = emptyStoreData()
        return
      }
      throw error
    }

    try {
      // Un BOM (p. ej. si se editó con el Bloc de notas o PowerShell 5.1) no hace el archivo inválido.
      const parsed = StoreFileSchema.parse(JSON.parse(raw.replace(/^\uFEFF/, '')))
      const agents = normalizeAgents(parsed.agents)
      if (agents.dropped > 0) console.warn(`[appStore] Se descartan ${agents.dropped} agentes no válidos de ${STORE_FILE}.`)
      const { servers, dropped } = normalizeServers(parsed.servers)
      if (dropped > 0) console.warn(`[appStore] Se descartan ${dropped} servidores no válidos de ${STORE_FILE}.`)
      const disabled = normalizeDisabledHooks(parsed.disabledHooks)
      if (disabled.dropped > 0) {
        console.warn(`[appStore] Se descartan ${disabled.dropped} hooks desactivados no válidos de ${STORE_FILE}.`)
      }
      // La migración (cuenta 1 nueva, límites antiguos) se guarda con el siguiente cambio, que llega enseguida.
      const accounts = normalizeAccounts(parsed, new Set(parsed.spaces.map((sp) => sp.id)))
      const resumeOnStart = normalizeResumeOnStart(parsed.resumeOnStart)
      const spaceIds = new Set(parsed.spaces.map((sp) => sp.id))
      this.data = {
        ...parsed,
        agents: agents.agents,
        settings: normalizeSettings(parsed.settings),
        servers,
        disabledHooks: disabled.hooks,
        rateLimits: accounts.rateLimits,
        accounts: accounts.accounts,
        defaultAccountId: accounts.defaultAccountId,
        spaceAccounts: accounts.spaceAccounts,
        repoAccounts: accounts.repoAccounts,
        resumeOnStart: resumeOnStart.length > 0 ? resumeOnStart : undefined,
        agentDefaultsBySpace: normalizeAgentDefaultsPatches(parsed.agentDefaultsBySpace, (id) => spaceIds.has(id)),
        agentDefaultsByRepo: normalizeAgentDefaultsPatches(
          parsed.agentDefaultsByRepo,
          (path) => PathSchema.safeParse(path).success
        ),
        cascadeOptOuts: normalizeCascadeOptOuts(parsed.cascadeOptOuts, spaceIds),
        mcpApprovals: normalizeMcpApprovals(parsed.mcpApprovals, spaceIds),
        providerAgentDefaults: normalizeProviderAgentDefaults(parsed.providerAgentDefaults, spaceIds),
        docsLevels: normalizeDocsLevels(parsed.docsLevels, spaceIds),
        assist: normalizeAssistConfig(parsed.assist),
        assistSession: normalizeAssistSession(parsed.assistSession)
      }
    } catch (error) {
      const backup = `${this.file}.corrupt-${timestampForFile(new Date())}`
      console.warn(`[appStore] ${STORE_FILE} no es válido; se copia a ${backup} y se empieza vacío.`, error)
      await fs.copyFile(this.file, backup).catch((e) => console.error('[appStore] No se pudo copiar el archivo corrupto:', e))
      this.data = emptyStoreData()
      return
    }

    // Lo que estaba vivo en la ejecución anterior ya no lo está.
    let changed = false
    for (const agent of this.data.agents) {
      if (agent.lastStatus === 'running' || agent.lastStatus === 'closing') {
        agent.lastStatus = 'closed'
        changed = true
      }
    }
    if (this.data.activeSpaceId && !this.data.spaces.some((s) => s.id === this.data.activeSpaceId)) {
      this.data.activeSpaceId = null
      changed = true
    }
    if (changed) this.scheduleSave()
  }

  getSpacesState(): SpacesState {
    return { spaces: this.data.spaces.map((s) => ({ ...s })), activeSpaceId: this.data.activeSpaceId }
  }

  getSpace(id: string): Space | undefined {
    return this.data.spaces.find((s) => s.id === id)
  }

  getSpaces(): Space[] {
    return this.data.spaces
  }

  addSpace(space: Space): void {
    this.data.spaces.push(space)
    this.scheduleSave()
  }

  removeSpace(id: string): void {
    this.data.spaces = this.data.spaces.filter((s) => s.id !== id)
    if (this.data.activeSpaceId === id) this.data.activeSpaceId = this.data.spaces[0]?.id ?? null
    delete this.data.spaceAccounts[id]
    // Lo de la cascada de ese space (sus repos guardan lo suyo por ruta: sigue valiendo si se vuelve a añadir).
    const key = levelKey({ kind: 'space', spaceId: id })
    delete this.data.agentDefaultsBySpace[id]
    delete this.data.cascadeOptOuts[key]
    delete this.data.mcpApprovals[key]
    for (const byLevel of Object.values(this.data.providerAgentDefaults)) delete byLevel[key]
    delete this.data.docsLevels[key]
    this.scheduleSave()
  }

  /** Engancha un repo externo al space (sin repetir). Devuelve false si el space no existe o ya estaba. */
  addExtraProject(spaceId: string, path: string): boolean {
    const space = this.getSpace(spaceId)
    if (!space) return false
    const extras = space.extraProjects ?? []
    if (extras.some((p) => samePath(p, path))) return false
    space.extraProjects = [...extras, path]
    this.scheduleSave()
    return true
  }

  /** Lo quita de la lista del space (no toca el disco). Devuelve si estaba. */
  removeExtraProject(spaceId: string, path: string): boolean {
    const space = this.getSpace(spaceId)
    const extras = space?.extraProjects ?? []
    const next = extras.filter((p) => !samePath(p, path))
    if (!space || next.length === extras.length) return false
    space.extraProjects = next
    this.scheduleSave()
    return true
  }

  setActiveSpace(id: string | null): void {
    this.data.activeSpaceId = id
    this.scheduleSave()
  }

  getAgents(): AgentRecord[] {
    return this.data.agents
  }

  /** Copia del registro guardado; undefined si no existe. */
  getAgent(id: string): AgentRecord | undefined {
    const record = this.data.agents.find((a) => a.id === id)
    return record ? structuredClone(record) : undefined
  }

  /** Borra el registro (true si existía). Quien llama decide si se puede (solo archivados). */
  removeAgent(id: string): boolean {
    const before = this.data.agents.length
    this.data.agents = this.data.agents.filter((a) => a.id !== id)
    if (this.data.agents.length === before) return false
    this.scheduleSave()
    return true
  }

  upsertAgent(record: AgentRecord): void {
    const copy = structuredClone(record)
    const i = this.data.agents.findIndex((a) => a.id === record.id)
    if (i === -1) this.data.agents.push(copy)
    else this.data.agents[i] = copy
    this.scheduleSave()
  }

  getServers(): DevServerConfig[] {
    return this.data.servers.map((s) => structuredClone(s))
  }

  setServers(servers: DevServerConfig[]): void {
    this.data.servers = servers.map((s) => structuredClone(s))
    this.scheduleSave()
  }

  getDisabledHooks(): DisabledHook[] {
    return this.data.disabledHooks.map((h) => structuredClone(h))
  }

  setDisabledHooks(hooks: DisabledHook[]): void {
    this.data.disabledHooks = hooks.map((h) => structuredClone(h))
    this.scheduleSave()
  }

  /** Últimos límites de una cuenta; null si nunca llegaron. */
  getRateLimits(accountId: string): RateLimits | null {
    const limits = this.data.rateLimits[accountId]
    return limits ? structuredClone(limits) : null
  }

  /** Los de todas las cuentas (id de cuenta → límites). */
  getAllRateLimits(): Record<string, RateLimits> {
    return structuredClone(this.data.rateLimits)
  }

  /** Últimos límites de 5 h y 7 d de una cuenta (con escritura agrupada). Se ignora si la cuenta no existe. */
  setRateLimits(accountId: string, limits: RateLimits): void {
    if (!this.getAccount(accountId)) return
    this.data.rateLimits[accountId] = structuredClone(limits)
    this.scheduleSave()
  }

  // ── Cuentas ──

  /** Copias; la cuenta 1 primero. */
  getAccounts(): AccountRecord[] {
    return this.data.accounts.map((a) => ({ ...a }))
  }

  getAccount(id: string): AccountRecord | undefined {
    const account = this.data.accounts.find((a) => a.id === id)
    return account ? { ...account } : undefined
  }

  /** La cuenta 1 (entorno heredado). Siempre existe. */
  getPrimaryAccount(): AccountRecord {
    return { ...(this.data.accounts.find((a) => a.configDir === null) as AccountRecord) }
  }

  /** Añade una cuenta nueva (nunca otra con `configDir: null`). */
  addAccount(account: AccountRecord): void {
    if (account.configDir === null) throw new Error('Solo puede haber una cuenta con el entorno heredado.')
    if (this.getAccount(account.id)) throw new Error('Esa cuenta ya existe.')
    this.data.accounts.push({ ...account })
    this.scheduleSave()
  }

  /** Cambia el nombre (ya validado). Devuelve false si la cuenta no existe. */
  renameAccount(id: string, name: string): boolean {
    const account = this.data.accounts.find((a) => a.id === id)
    if (!account) return false
    if (account.name !== name) {
      account.name = name
      this.scheduleSave()
    }
    return true
  }

  /**
   * Quita la cuenta y todo lo que apunta a ella (global, spaces, repos y límites). Nunca la cuenta 1.
   * Si era la global, la global pasa a ser la 1. Devuelve si existía.
   */
  removeAccount(id: string): boolean {
    const account = this.data.accounts.find((a) => a.id === id)
    if (!account) return false
    if (account.configDir === null) throw new Error('La cuenta principal no se puede quitar.')
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id)
    if (this.data.defaultAccountId === id) this.data.defaultAccountId = this.getPrimaryAccount().id
    for (const [key, value] of Object.entries(this.data.spaceAccounts)) if (value === id) delete this.data.spaceAccounts[key]
    for (const [key, value] of Object.entries(this.data.repoAccounts)) if (value === id) delete this.data.repoAccounts[key]
    delete this.data.rateLimits[id]
    this.scheduleSave()
    return true
  }

  getDefaultAccountId(): string {
    return this.data.defaultAccountId
  }

  setDefaultAccountId(id: string): void {
    if (!this.getAccount(id)) throw new Error('Esa cuenta no existe.')
    if (this.data.defaultAccountId === id) return
    this.data.defaultAccountId = id
    this.scheduleSave()
  }

  getSpaceAccounts(): Record<string, string> {
    return { ...this.data.spaceAccounts }
  }

  /** Cuenta fijada para un space; null la quita. */
  setSpaceAccount(spaceId: string, accountId: string | null): void {
    if (!this.getSpace(spaceId)) throw new Error('Ese space no existe.')
    if (accountId === null) delete this.data.spaceAccounts[spaceId]
    else {
      if (!this.getAccount(accountId)) throw new Error('Esa cuenta no existe.')
      this.data.spaceAccounts[spaceId] = accountId
    }
    this.scheduleSave()
  }

  getRepoAccounts(): Record<string, string> {
    return { ...this.data.repoAccounts }
  }

  /** Cuenta fijada para un repo (comparando rutas como el resto de la app); null si no hay. */
  getRepoAccount(repo: string): string | null {
    for (const [path, accountId] of Object.entries(this.data.repoAccounts)) if (samePath(path, repo)) return accountId
    return null
  }

  /** Cuenta fijada para un repo (ruta ya comprobada por quien llama); null la quita. */
  setRepoAccount(repo: string, accountId: string | null): void {
    if (accountId !== null && !this.getAccount(accountId)) throw new Error('Esa cuenta no existe.')
    for (const path of Object.keys(this.data.repoAccounts)) if (samePath(path, repo)) delete this.data.repoAccounts[path]
    if (accountId !== null) this.data.repoAccounts[repo] = accountId
    this.scheduleSave()
  }

  /** Agentes que el siguiente arranque tiene que reanudar (los vivos al parar para actualizar). */
  getResumeOnStart(): string[] {
    return [...(this.data.resumeOnStart ?? [])]
  }

  /** Sustituye la lista; vacía, quita la clave de `orquesta.json`. */
  setResumeOnStart(ids: readonly string[]): void {
    const list = normalizeResumeOnStart(ids)
    if (list.length === 0 && this.data.resumeOnStart === undefined) return
    this.data.resumeOnStart = list.length > 0 ? list : undefined
    this.scheduleSave()
  }

  /** Devuelve la lista y la vacía (se guarda enseguida, con el debounce de siempre). */
  takeResumeOnStart(): string[] {
    const ids = this.getResumeOnStart()
    this.setResumeOnStart([])
    return ids
  }

  // ── Ajustes en cascada ──

  /** Clave guardada de un nivel: la que ya hay para esa ruta de repo (comparando rutas como el resto de la app) o la nueva. */
  private storedLevelKey(map: Record<string, unknown>, level: ConfigLevel): string {
    const key = levelKey(level)
    if (level.kind !== 'repo') return key
    for (const stored of Object.keys(map)) {
      const parsed = parseLevelKey(stored)
      if (parsed?.kind === 'repo' && samePath(parsed.projectPath, level.projectPath)) return stored
    }
    return key
  }

  /** La clave guardada en `agentDefaultsBySpace` o `agentDefaultsByRepo` y el mapa que toca. */
  private patchSlot(level: InheritingLevel): { map: Record<string, AgentDefaultsPatch>; key: string } {
    if (level.kind === 'space') return { map: this.data.agentDefaultsBySpace, key: level.spaceId }
    const map = this.data.agentDefaultsByRepo
    const key = Object.keys(map).find((path) => samePath(path, level.projectPath)) ?? level.projectPath
    return { map, key }
  }

  /** «Nuevos agentes» propios de un space o un repo (copia; `{}` si no cambia nada). */
  getAgentDefaultsPatch(level: InheritingLevel): AgentDefaultsPatch {
    const { map, key } = this.patchSlot(level)
    return structuredClone(map[key] ?? {})
  }

  /** ¿Algún parche de «Nuevos agentes» (spaces y repos) cumple esto? */
  anyAgentDefaultsPatch(pred: (patch: AgentDefaultsPatch) => boolean): boolean {
    return [...Object.values(this.data.agentDefaultsBySpace), ...Object.values(this.data.agentDefaultsByRepo)].some(pred)
  }

  /**
   * Sustituye lo propio de un space o un repo (ruta canónica, ya comprobada por quien llama). Lanza si no valida o si
   * el space no existe; un parche vacío quita la entrada.
   */
  setAgentDefaultsPatch(level: InheritingLevel, patch: AgentDefaultsPatch): AgentDefaultsPatch {
    if (level.kind === 'space' && !this.getSpace(level.spaceId)) throw new Error('Ese space no existe.')
    const next = AgentDefaultsPatchSchema.parse(patch)
    const { map, key } = this.patchSlot(level)
    delete map[key]
    if (Object.keys(next).length > 0) map[level.kind === 'space' ? level.spaceId : level.projectPath] = next
    this.scheduleSave()
    return this.getAgentDefaultsPatch(level)
  }

  /** «Nuevos agentes» propios de un proveedor (no Claude) en un nivel (copia; `{}` si no fija nada). */
  getProviderDefaultsPatch(provider: DefaultsProviderId, level: ConfigLevel): ProviderAgentDefaultsPatch {
    const byLevel = this.data.providerAgentDefaults[provider] ?? {}
    return structuredClone(byLevel[this.storedLevelKey(byLevel, level)] ?? {})
  }

  /**
   * Sustituye lo propio de un proveedor en un nivel (ruta de repo canónica, ya comprobada por quien llama). Lanza si no
   * valida o si el space no existe; un parche vacío quita la entrada. Los catálogos del proveedor los mira quien llama.
   */
  setProviderDefaultsPatch(
    provider: DefaultsProviderId,
    level: ConfigLevel,
    patch: ProviderAgentDefaultsPatch
  ): ProviderAgentDefaultsPatch {
    if ((provider as string) === 'claude') throw new Error('Los «Nuevos agentes» de Claude van aparte.')
    if (level.kind === 'space' && !this.getSpace(level.spaceId)) throw new Error('Ese space no existe.')
    const next = ProviderAgentDefaultsPatchSchema.parse(patch)
    const byLevel = (this.data.providerAgentDefaults[provider] ??= {})
    delete byLevel[this.storedLevelKey(byLevel, level)]
    if (Object.keys(next).length > 0) {
      if (Object.keys(byLevel).length >= MAX_PROVIDER_DEFAULTS_LEVELS) throw new Error('Demasiados niveles con ajustes propios.')
      byLevel[levelKey(level)] = next
    }
    if (Object.keys(byLevel).length === 0) delete this.data.providerAgentDefaults[provider]
    this.scheduleSave()
    return this.getProviderDefaultsPatch(provider, level)
  }

  /** «No usar aquí» de un space o un repo (copia; vacíos si no hay). */
  getCascadeOptOuts(level: InheritingLevel): CascadeOptOuts {
    const key = this.storedLevelKey(this.data.cascadeOptOuts, level)
    return structuredClone(this.data.cascadeOptOuts[key] ?? emptyOptOuts())
  }

  /** «No usar aquí» (`off`) o volver a usar un elemento heredado en un space o un repo. Devuelve los de ese nivel. */
  setCascadeOptOut(level: InheritingLevel, section: CascadeSection, name: string, off: boolean): CascadeOptOuts {
    if (level.kind === 'space' && !this.getSpace(level.spaceId)) throw new Error('Ese space no existe.')
    if (!validOptOutName(section, name)) throw new Error('Nombre no válido.')
    const stored = this.storedLevelKey(this.data.cascadeOptOuts, level)
    const optOuts = this.data.cascadeOptOuts[stored] ?? emptyOptOuts()
    delete this.data.cascadeOptOuts[stored]
    const list = optOuts[section].filter((n) => n !== name)
    if (off) {
      if (list.length >= MAX_OPT_OUTS_PER_SECTION) throw new Error('Demasiados elementos sin usar en esta sección.')
      list.push(name)
    }
    optOuts[section] = list
    if (CASCADE_SECTIONS.some((s) => optOuts[s].length > 0)) this.data.cascadeOptOuts[levelKey(level)] = optOuts
    this.scheduleSave()
    return this.getCascadeOptOuts(level)
  }

  /** Docs de un nivel (copia; sin nada guardado, los valores por defecto). */
  getAssist(): AssistConfig {
    return structuredClone(this.data.assist)
  }

  /** Sustituye la configuración de Assist (ya validada por quien llama). */
  setAssist(config: AssistConfig): AssistConfig {
    this.data.assist = AssistConfigSchema.parse(structuredClone(config))
    this.scheduleSave()
    return this.getAssist()
  }

  getAssistSession(): AssistSession {
    return { ...this.data.assistSession }
  }

  setAssistSession(session: AssistSession): void {
    this.data.assistSession = normalizeAssistSession(session)
    this.scheduleSave()
  }

  getDocsLevel(level: ConfigLevel): DocsLevelSettings {
    return { ...DEFAULT_DOCS_LEVEL_SETTINGS, ...this.data.docsLevels[levelKey(level)] }
  }

  /** Todos los niveles con docs propios (`levelKey` → ajustes; copia). */
  getDocsLevels(): Record<string, DocsLevelSettings> {
    return structuredClone(this.data.docsLevels)
  }

  /** Cambia los docs de un nivel (ya validado; el repo, con su ruta canónica). Devuelve lo guardado. */
  setDocsLevel(level: ConfigLevel, patch: Partial<DocsLevelSettings>): DocsLevelSettings {
    if (level.kind === 'space' && !this.getSpace(level.spaceId)) throw new Error('Ese space no existe.')
    const key = levelKey(level)
    const next = { ...this.getDocsLevel(level), ...patch }
    const isDefault = next.dir === null && !next.tellAgents && !next.grantAccess
    if (isDefault) delete this.data.docsLevels[key]
    else {
      if (!Object.hasOwn(this.data.docsLevels, key) && Object.keys(this.data.docsLevels).length >= MAX_DOCS_LEVELS) {
        throw new Error('Demasiados niveles con docs propios.')
      }
      this.data.docsLevels[key] = next
    }
    this.scheduleSave()
    return { ...next }
  }

  /** MCP aprobados del equipo o de un space (nombre → huella; copia). */
  getMcpApprovals(level: UpperLevel): Record<string, string> {
    return { ...(this.data.mcpApprovals[levelKey(level)] ?? {}) }
  }

  /** Aprueba un servidor MCP con su huella (null: quita la aprobación). */
  setMcpApproval(level: UpperLevel, name: string, fingerprint: string | null): void {
    if (level.kind === 'space' && !this.getSpace(level.spaceId)) throw new Error('Ese space no existe.')
    if (!CascadeItemNameSchema.safeParse(name).success) throw new Error('Nombre de servidor no válido.')
    if (fingerprint !== null && !FINGERPRINT_PATTERN.test(fingerprint)) throw new Error('Huella no válida.')
    const key = levelKey(level)
    const approved = { ...(this.data.mcpApprovals[key] ?? {}) }
    if (fingerprint === null) delete approved[name]
    else {
      if (!Object.hasOwn(approved, name) && Object.keys(approved).length >= MAX_MCP_APPROVALS_PER_LEVEL) {
        throw new Error('Demasiados servidores aprobados en este nivel.')
      }
      approved[name] = fingerprint
    }
    if (Object.keys(approved).length > 0) this.data.mcpApprovals[key] = approved
    else delete this.data.mcpApprovals[key]
    this.scheduleSave()
  }

  /** Preferencias del visor (hasta que pasen a `client.json`, se guardan aquí). */
  getClientPrefs(): ClientPrefs {
    const { soundEnabled, volume, theme, checkUpdates } = this.data.settings
    return { soundEnabled, volume, theme, checkUpdates }
  }

  /** Cambio parcial (ya validado); devuelve las preferencias completas. */
  setClientPrefs(patch: Partial<ClientPrefs>): ClientPrefs {
    const next = ClientPrefsSchema.parse(withPatch(this.getClientPrefs(), patch))
    this.data.settings = { ...this.data.settings, ...next }
    this.scheduleSave()
    return this.getClientPrefs()
  }

  /** Ajustes del anfitrión: cómo nacen los agentes de esta máquina y el idioma del dictado. */
  getHostSettings(): HostSettings {
    const { agentDefaults, voiceLanguage } = this.data.settings
    return { agentDefaults, voiceLanguage }
  }

  /** Cambio parcial (ya validado); devuelve los ajustes completos. */
  setHostSettings(patch: Partial<HostSettings>): HostSettings {
    const next = HostSettingsSchema.parse(withPatch(this.getHostSettings(), patch))
    this.data.settings = { ...this.data.settings, ...next }
    this.scheduleSave()
    return this.getHostSettings()
  }

  scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.save()
    }, SAVE_DEBOUNCE_MS)
  }

  /** Guarda ya lo pendiente (al salir de la app). */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
      await this.save()
    } else {
      await this.saving
    }
  }

  private save(): Promise<void> {
    const content = JSON.stringify(this.data, null, 2)
    // Las escrituras van en cola para que un rename no adelante a otro.
    this.saving = this.saving
      .then(() => writeFileAtomic(this.file, content))
      .catch((error) => console.error('[appStore] No se pudo guardar:', error))
    return this.saving
  }
}

/** `base` con las claves definidas de `patch` (las `undefined` no borran nada). */
function withPatch<T extends object>(base: T, patch: Partial<T>): T {
  const next = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) Object.assign(next, { [k]: v })
  }
  return next
}

/** El tema intermedio (`dim`) es oscuro para Windows y los diálogos nativos. */
export function nativeThemeSource(theme: ClientPrefs['theme']): 'dark' | 'light' | 'system' {
  return theme === 'dim' ? 'dark' : theme
}
