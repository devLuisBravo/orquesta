// Persistencia de la app: `orquesta.json` en userData, validado con zod y con escritura atómica.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { SETTINGS_SCOPES } from '@shared/config'
import type { DisabledHook } from '@shared/config'
import {
  AgentDefaultsSchema,
  AgentRecordSchema,
  AppSettingsSchema,
  DevServerConfigSchema,
  IdSchema,
  JsonValueSchema,
  PathSchema,
  SpaceSchema
} from '@shared/schemas'
import type {
  AgentDefaults,
  AgentRecord,
  AppSettings,
  DevServerConfig,
  RateLimitWindow,
  RateLimits,
  Space,
  SpacesState
} from '@shared/types'
import { DEFAULT_AGENT_DEFAULTS, DEFAULT_APP_SETTINGS } from '@shared/types'
import { samePath } from '../spaces/scanRepos'

export const STORE_FILE = 'orquesta.json'
const SAVE_DEBOUNCE_MS = 300
const RENAME_RETRIES = 10
const RENAME_RETRY_DELAY_MS = 50

const StoreFileSchema = z.object({
  version: z.literal(1),
  spaces: z.array(SpaceSchema),
  activeSpaceId: z.string().nullable(),
  agents: z.array(AgentRecordSchema),
  // Fase 2. Opcional (un orquesta.json de la Fase 1 no lo tiene) y laxo: unos ajustes raros
  // no deben hacer que se aparte todo el archivo como corrupto; se normalizan al cargar.
  settings: z.unknown().optional(),
  // Fase 3. Opcional; cada servidor se valida por separado y los que no valgan se descartan.
  servers: z.array(z.unknown()).optional(),
  // Fase 4. Hooks desactivados desde la app (su copia); igual que los servidores, uno a uno.
  disabledHooks: z.array(z.unknown()).optional(),
  // 1.0.3. Últimos límites de 5 h y 7 d; laxo: si no valen, se descartan sin apartar el archivo.
  rateLimits: z.unknown().optional()
})

export type StoreData = Omit<z.infer<typeof StoreFileSchema>, 'settings' | 'servers' | 'disabledHooks' | 'rateLimits'> & {
  settings: AppSettings
  servers: DevServerConfig[]
  disabledHooks: DisabledHook[]
  rateLimits: RateLimits | null
}

export function emptyStoreData(): StoreData {
  return {
    version: 1,
    spaces: [],
    activeSpaceId: null,
    agents: [],
    settings: { ...DEFAULT_APP_SETTINGS },
    servers: [],
    disabledHooks: [],
    rateLimits: null
  }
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

export const DisabledHookSchema: z.ZodType<DisabledHook> = z.object({
  id: IdSchema,
  projectPath: PathSchema,
  scope: z.enum(SETTINGS_SCOPES),
  // Puede ser un evento más nuevo que la lista documentada.
  event: z.string().regex(/^[A-Za-z]{1,64}$/),
  matcher: z.string(),
  hook: z.record(z.string(), JsonValueSchema),
  disabledAt: z.string()
})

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

/** Predeterminados de agentes guardados, campo a campo: lo que no valga se queda con el valor por defecto. */
export function normalizeAgentDefaults(raw: unknown): AgentDefaults {
  const defaults: AgentDefaults = { ...DEFAULT_AGENT_DEFAULTS }
  if (typeof raw !== 'object' || raw === null) return defaults
  const src = raw as Record<string, unknown>
  for (const key of Object.keys(DEFAULT_AGENT_DEFAULTS) as (keyof AgentDefaults)[]) {
    const candidate = { ...defaults, [key]: src[key] }
    if (AgentDefaultsSchema.safeParse(candidate).success) Object.assign(defaults, { [key]: src[key] })
  }
  return defaults
}

/** Ajustes guardados sobre los valores por defecto; lo que no valga se queda con el valor por defecto. */
export function normalizeSettings(raw: unknown): AppSettings {
  const settings: AppSettings = { ...DEFAULT_APP_SETTINGS, agentDefaults: { ...DEFAULT_AGENT_DEFAULTS } }
  if (typeof raw !== 'object' || raw === null) return settings
  const src = raw as Record<string, unknown>
  for (const key of Object.keys(DEFAULT_APP_SETTINGS) as (keyof AppSettings)[]) {
    if (key === 'agentDefaults') {
      settings.agentDefaults = normalizeAgentDefaults(src[key])
      continue
    }
    const candidate = { ...settings, [key]: src[key] }
    if (AppSettingsSchema.safeParse(candidate).success) Object.assign(settings, { [key]: src[key] })
  }
  return settings
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function isRetryableFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

/** Escribe en un temporal y lo renombra encima. En Windows reintenta si el antivirus o un indexador bloquean el archivo. */
export async function writeFileAtomic(file: string, content: string): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  await fs.writeFile(tmp, content, 'utf8')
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
      const { servers, dropped } = normalizeServers(parsed.servers)
      if (dropped > 0) console.warn(`[appStore] Se descartan ${dropped} servidores no válidos de ${STORE_FILE}.`)
      const disabled = normalizeDisabledHooks(parsed.disabledHooks)
      if (disabled.dropped > 0) {
        console.warn(`[appStore] Se descartan ${disabled.dropped} hooks desactivados no válidos de ${STORE_FILE}.`)
      }
      this.data = {
        ...parsed,
        settings: normalizeSettings(parsed.settings),
        servers,
        disabledHooks: disabled.hooks,
        rateLimits: normalizeRateLimits(parsed.rateLimits)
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

  getRateLimits(): RateLimits | null {
    return this.data.rateLimits ? structuredClone(this.data.rateLimits) : null
  }

  /** Últimos límites de 5 h y 7 d (con escritura agrupada). */
  setRateLimits(limits: RateLimits): void {
    this.data.rateLimits = structuredClone(limits)
    this.scheduleSave()
  }

  getSettings(): AppSettings {
    return { ...this.data.settings }
  }

  /** Cambio parcial (ya validado); devuelve los ajustes completos. */
  setSettings(patch: Partial<AppSettings>): AppSettings {
    const next = { ...this.data.settings }
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) Object.assign(next, { [k]: v })
    }
    this.data.settings = AppSettingsSchema.parse(next)
    this.scheduleSave()
    return this.getSettings()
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

/** El tema intermedio (`dim`) es oscuro para Windows y los diálogos nativos. */
export function nativeThemeSource(theme: AppSettings['theme']): 'dark' | 'light' | 'system' {
  return theme === 'dim' ? 'dark' : theme
}
