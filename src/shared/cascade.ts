// Ajustes en cascada equipo → space → repo (diseño en `docs/plan-cascada-ajustes.md`). Contrato compartido: los
// niveles, de dónde sale cada cosa heredada, la vista de la cascada y la fusión por campo de «Nuevos agentes».
// Manda siempre el nivel más bajo: repo > space > equipo. Sin Node ni DOM.
//
// Las tres raíces tienen el formato real de Claude Code (`CLAUDE.md`, `.claude/settings.json`, `.claude/agents/`,
// `.claude/skills/`, `.mcp.json`):
// - equipo (`machine`): `<userData>/cascade/equipo/`, en el anfitrión de esa máquina;
// - space: la carpeta del space;
// - repo: la del repo, como siempre.
// El renderer manda el nivel (el id del space o la ruta del repo, como en el resto de canales) y main resuelve la raíz
// (`requireSpace`, `requireRepo` o la carpeta del equipo): nunca llega otra ruta.

import { CLAUDE_MD_FILES, SETTINGS_SCOPES, SUBAGENT_ENV } from './config'
import type {
  AgentFileSummary,
  ClaudeMdFile,
  ConfigEdit,
  ConfigFileRef,
  ConfigOverview,
  HookEntry,
  JsonValue,
  McpServerSummary,
  SettingsScope,
  SkillSummary
} from './config'
import { CAP_CONFIG_LEVELS, CAP_PROVIDER_SETTINGS } from './protocol'
import { PROVIDER_INFO, providerAcceptsEffort, providerAcceptsPermissionMode } from './providers'
import type { AgentEffort, AgentPermissionMode, ProviderId } from './providers'
import { linksSeeAllowedAt, type LinksSee } from './agentLinks'
import { AGENT_DEFAULTS_KEYS, DEFAULT_AGENT_DEFAULTS, EFFORT_LEVELS, PERMISSION_MODES } from './types'
import type { AgentDefaults, AgentDefaultsKey, AgentDefaultsPatch, PermissionMode } from './types'

// ── Niveles ──

/** Los niveles, de arriba abajo: cada uno hereda de los de antes y manda sobre ellos. */
export const CONFIG_LEVEL_KINDS = ['machine', 'space', 'repo'] as const
export type ConfigLevelKind = (typeof CONFIG_LEVEL_KINDS)[number]

/** Un nivel de ajustes. `projectPath`: la ruta del repo, como en `config:*` (main la comprueba con `requireRepo`). */
export type ConfigLevel = { kind: 'machine' } | { kind: 'space'; spaceId: string } | { kind: 'repo'; projectPath: string }

/** Los que se heredan (equipo y space): sus MCP van por `--mcp-config` y necesitan la aprobación de Orquesta. */
export type UpperLevel = Extract<ConfigLevel, { kind: 'machine' | 'space' }>
/** Los que heredan (space y repo): solo en ellos hay «No usar aquí». */
export type InheritingLevel = Extract<ConfigLevel, { kind: 'space' | 'repo' }>

export const MACHINE_LEVEL: { kind: 'machine' } = { kind: 'machine' }

/**
 * Clave estable de un nivel en `orquesta.json` (parches de «Nuevos agentes», «No usar aquí» y aprobaciones de MCP):
 * `machine`, `space:<id>` o `repo:<ruta>`. Main pone antes la ruta canónica del repo (la de `findRegisteredRepo`).
 */
export function levelKey(level: ConfigLevel): string {
  switch (level.kind) {
    case 'machine':
      return 'machine'
    case 'space':
      return `space:${level.spaceId}`
    case 'repo':
      return `repo:${level.projectPath}`
  }
}

/** La inversa de `levelKey`; null si la clave no tiene esa forma. */
export function parseLevelKey(key: string): ConfigLevel | null {
  if (key === 'machine') return { kind: 'machine' }
  if (key.startsWith('space:') && key.length > 'space:'.length) return { kind: 'space', spaceId: key.slice('space:'.length) }
  if (key.startsWith('repo:') && key.length > 'repo:'.length) return { kind: 'repo', projectPath: key.slice('repo:'.length) }
  return null
}

/** ¿El mismo nivel? Las rutas de repo se comparan con `samePath` (en Windows, sin mayúsculas: la de main o la del renderer). */
export function sameLevel(
  a: ConfigLevel,
  b: ConfigLevel,
  samePath: (x: string, y: string) => boolean = (x, y) => x === y
): boolean {
  if (a.kind === 'machine' || b.kind === 'machine') return a.kind === b.kind
  if (a.kind === 'space' || b.kind === 'space') return a.kind === b.kind && levelKey(a) === levelKey(b)
  return samePath(a.projectPath, b.projectPath)
}

/** Prioridad de un nivel: el mayor manda (equipo 0, space 1, repo 2). */
export function levelRank(kind: ConfigLevelKind): number {
  return CONFIG_LEVEL_KINDS.indexOf(kind)
}

/** Niveles de los que hereda `kind`, del más cercano al más lejano (repo → space, equipo). */
export function inheritedKinds(kind: ConfigLevelKind): ConfigLevelKind[] {
  return CONFIG_LEVEL_KINDS.slice(0, levelRank(kind)).reverse()
}

/**
 * ¿El anfitrión tiene ajustes por nivel? (`MachineInfo.hostCaps`, de su `welcome`). Sin ellos, la interfaz solo
 * ofrece los del repo (`config:*`).
 */
export function hasConfigLevels(caps: readonly string[] | null | undefined): boolean {
  return caps?.includes(CAP_CONFIG_LEVELS) ?? false
}

/**
 * ¿El anfitrión tiene ajustes por IA (`AGENTS.md`, «Pasar a AGENTS.md», subagentes de Grok y «Nuevos agentes» por
 * proveedor)? Sin ellos, la interfaz no los ofrece en esa máquina.
 */
export function hasProviderSettings(caps: readonly string[] | null | undefined): boolean {
  return caps?.includes(CAP_PROVIDER_SETTINGS) ?? false
}

// ── Qué hay en cada nivel ──

/** CLAUDE.md de cada nivel. En el space y el equipo, solo `CLAUDE.md`: lo personal de un repo no se cascadea. */
export const LEVEL_CLAUDE_MD_FILES: Readonly<Record<ConfigLevelKind, readonly ClaudeMdFile[]>> = {
  machine: ['CLAUDE.md'],
  space: ['CLAUDE.md'],
  repo: CLAUDE_MD_FILES
}

/** Settings de cada nivel. En el space y el equipo, un solo archivo (`.claude/settings.json`), sin «Solo yo». */
export const LEVEL_SETTINGS_SCOPES: Readonly<Record<ConfigLevelKind, readonly SettingsScope[]>> = {
  machine: ['shared'],
  space: ['shared'],
  repo: SETTINGS_SCOPES
}

export const LEVEL_SETTINGS_LOCAL_MESSAGE = 'Los ajustes «Solo yo» (settings.local.json) solo existen en un repo.'

export const LEVEL_GROK_AGENTS_MESSAGE = 'Los subagentes de Grok solo existen en un repo: Grok no los busca más arriba.'

/** Motivo (en español) por el que ese archivo no existe en ese nivel; null si existe. `AGENTS.md`, en todos. */
export function levelRefError(kind: ConfigLevelKind, ref: ConfigFileRef): string | null {
  if (ref.kind === 'claudeMd' && !LEVEL_CLAUDE_MD_FILES[kind].includes(ref.file)) {
    return `${ref.file} solo existe en un repo; aquí, CLAUDE.md.`
  }
  if (ref.kind === 'settings' && !LEVEL_SETTINGS_SCOPES[kind].includes(ref.scope)) return LEVEL_SETTINGS_LOCAL_MESSAGE
  if (ref.kind === 'grokAgent' && kind !== 'repo') return LEVEL_GROK_AGENTS_MESSAGE
  return null
}

/** Motivo (en español) por el que un cambio no vale en ese nivel; null si vale. Main lo mira al previsualizar y al aplicar. */
export function levelEditError(kind: ConfigLevelKind, edit: ConfigEdit): string | null {
  switch (edit.kind) {
    case 'text':
      return levelRefError(kind, edit.ref)
    case 'settingsSet':
    case 'hookAdd':
    case 'hookUpdate':
    case 'hookDelete':
    case 'hookDisable':
      return LEVEL_SETTINGS_SCOPES[kind].includes(edit.scope) ? null : LEVEL_SETTINGS_LOCAL_MESSAGE
    case 'delete':
      return levelRefError(kind, edit.ref)
    case 'grokAgentSave':
    case 'agentCopyToGrok':
      return kind === 'repo' ? null : LEVEL_GROK_AGENTS_MESSAGE
    case 'agentSave':
    case 'skillSave':
    case 'mcpSet':
    case 'hookEnable':
    case 'migrateToAgentsMd':
      return null
  }
}

/** Resumen de los archivos de un nivel (`config:level-overview` y `config:level-apply`). */
export interface LevelConfigOverview extends ConfigOverview {
  level: ConfigLevel
}

// ── Lo heredado ──

/** Secciones con elementos con nombre que se heredan y se pueden quitar con «No usar aquí». */
export const CASCADE_SECTIONS = ['agents', 'skills', 'mcp', 'hooks'] as const
export type CascadeSection = (typeof CASCADE_SECTIONS)[number]

/**
 * «No usar aquí» de un space o un repo, por sección: los nombres de lo heredado que no se usa. Agentes y skills, por
 * `cascadeItemName`; MCP, por nombre del servidor; hooks, por su huella. Vale para ese nivel y los de debajo: lo que
 * un space no usa tampoco llega a sus repos.
 */
export type CascadeOptOuts = Record<CascadeSection, string[]>

export function emptyOptOuts(): CascadeOptOuts {
  return { agents: [], skills: [], mcp: [], hooks: [] }
}

/**
 * Identidad de un agente o una skill en la cascada: el `name` del frontmatter (lo que usan `--agent` y `/skill`) o, sin
 * él, el archivo sin `.md` (o la carpeta de la skill). Dos con la misma identidad chocan: gana el del nivel más bajo.
 */
export function cascadeItemName(item: Pick<AgentFileSummary, 'name' | 'file'> | Pick<SkillSummary, 'name' | 'dir'>): string {
  const name = item.name?.trim()
  if (name) return name
  return 'file' in item ? item.file : item.dir
}

/** Huella de un servidor MCP o de un hook: sha256 en hex de su `canonicalJson`. La calcula main (aquí no hay crypto). */
export const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/

/**
 * JSON canónico (claves ordenadas, sin espacios) del que sale una huella:
 * - servidor MCP (aprobación): `canonicalJson(config)`, la entrada tal cual está en `.mcp.json`;
 * - hook («No usar aquí» y sustitución): `canonicalJson({ event, matcher, hook })`. Un handler idéntico en dos niveles
 *   es el mismo hook (Claude Code lo ejecuta una vez).
 */
export function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key] ?? null)}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

interface InheritedBase {
  /** Identidad en la cascada (ver `CascadeOptOuts`): lo que se manda a `cascade:set-opt-out`. */
  name: string
  /** Nivel de origen: «Abrir el nivel de origen». */
  from: UpperLevel
  /** Nombre del space de origen, para «Heredado del space self»; null si viene del equipo. */
  fromName: string | null
  /**
   * Lo sustituye el del mismo nombre de un nivel más bajo (el visto o uno intermedio): se pinta tachado. En hooks, un
   * handler idéntico más abajo. null si se usa este.
   */
  overriddenBy: ConfigLevelKind | null
  /** «No usar aquí» del nivel visto o de uno intermedio (el space); null si no. */
  optedOutAt: InheritingLevel['kind'] | null
}

/** Un agente, skill, servidor MCP o hook de un nivel de encima, visto desde `CascadeView.level`. */
export type InheritedItem =
  /** Incluye el `orquestador.md` heredado (con su `name`): con él, el diálogo ofrece el tipo Orquestador. */
  | (InheritedBase & { section: 'agents'; agent: AgentFileSummary })
  | (InheritedBase & { section: 'skills'; skill: SkillSummary })
  /** Solo los aprobados (`approved`) se pasan a los agentes; uno cambiado fuera de la app queda pendiente. */
  | (InheritedBase & { section: 'mcp'; server: McpServerSummary; fingerprint: string; approved: boolean })
  /** `name` es su huella. */
  | (InheritedBase & { section: 'hooks'; hook: HookEntry })

/** El CLAUDE.md de un nivel de encima, que Claude Code lee antes que el de este nivel. */
export interface InheritedClaudeMd {
  from: UpperLevel
  fromName: string | null
  /** Para «Antes se lee: equipo (12 líneas) · space self (30)». El texto, con `config:level-read` en `from`. */
  lines: number
}

/** El settings de un nivel de encima: sus claves de primer nivel (`permissions`, `env`, `hooks`…). */
export interface InheritedSettings {
  from: UpperLevel
  fromName: string | null
  keys: string[]
}

/** Un servidor MCP propio del equipo o de un space y su aprobación en Orquesta (en el repo los aprueba Claude Code). */
export interface McpApprovalState {
  name: string
  fingerprint: string
  approved: boolean
}

/**
 * La cascada vista desde un nivel (`cascade:view`): lo heredado y de dónde sale cada cosa. La calcula la misma
 * resolución que el lanzamiento (`main/cascade/resolve.ts`), así que lo que se ve es lo que recibe un agente nuevo.
 * Lo propio del nivel va en `config:level-overview`.
 */
export interface CascadeView {
  level: ConfigLevel
  /** De arriba abajo. En el equipo, vacío. */
  claudeMd: InheritedClaudeMd[]
  /**
   * Los `AGENTS.md` de encima, de arriba abajo, con el mismo formato (el texto, con `config:level-read` y
   * `{ kind: 'agentsMd' }` en `from`). Aditivo: un anfitrión anterior no lo manda.
   */
  agentsMd?: InheritedClaudeMd[]
  /** De arriba abajo. En el equipo, vacío. */
  settings: InheritedSettings[]
  /** Todo lo heredado, también lo sustituido y lo quitado («No usar aquí»), para pintarlo atenuado o tachado. */
  inherited: InheritedItem[]
  /** «No usar aquí» de este nivel (en el equipo, vacío). */
  optOuts: CascadeOptOuts
  /** MCP propios de este nivel con su aprobación; en el repo, vacío. */
  ownMcp: McpApprovalState[]
  agentDefaults: AgentDefaultsView
}

// ── «Nuevos agentes» en cascada ──

/**
 * De dónde sale un campo de «Nuevos agentes», de más a menos prioridad:
 * - `dialog`: lo elegido a mano en el diálogo de nuevo agente;
 * - `repoFile`, `spaceFile`, `machineFile`: el settings de ese nivel (`repoFileDefaults`), justo encima de lo fijado
 *   en ese mismo nivel. Con estos orígenes no se pasa el flag (`--model`, `--effort`, `--permission-mode`) ni la
 *   variable de subagentes: Claude Code lo lee del archivo (el del repo, o el `--settings` con lo heredado);
 * - `repo`, `space`, `machine`: lo fijado en ese nivel (en el equipo, `HostSettings.agentDefaults`);
 * - `factory`: `DEFAULT_AGENT_DEFAULTS` (si el equipo no lo fija; en la práctica, solo en «↺» del equipo).
 */
export const AGENT_DEFAULTS_ORIGINS = [
  'dialog',
  'repoFile',
  'repo',
  'spaceFile',
  'space',
  'machineFile',
  'machine',
  'factory'
] as const
export type AgentDefaultsOrigin = (typeof AGENT_DEFAULTS_ORIGINS)[number]

/** Los orígenes que son el settings de un nivel: lo lee Claude Code, sin flag. */
export const SETTINGS_FILE_ORIGINS = [
  'machineFile',
  'spaceFile',
  'repoFile'
] as const satisfies readonly AgentDefaultsOrigin[]

export function isSettingsFileOrigin(origin: AgentDefaultsOrigin): boolean {
  return (SETTINGS_FILE_ORIGINS as readonly AgentDefaultsOrigin[]).includes(origin)
}

/** Las capas de «Nuevos agentes», cada una un parche por campo; las que faltan no fijan nada. */
export interface AgentDefaultsLayers {
  machine?: AgentDefaultsPatch | null
  /** El settings del equipo (`repoFileDefaults`). */
  machineFile?: AgentDefaultsPatch | null
  space?: AgentDefaultsPatch | null
  /** El settings del space (`repoFileDefaults`). */
  spaceFile?: AgentDefaultsPatch | null
  repo?: AgentDefaultsPatch | null
  repoFile?: AgentDefaultsPatch | null
  dialog?: AgentDefaultsPatch | null
}

type AgentDefaultsLayer = keyof AgentDefaultsLayers

/**
 * De menos a más prioridad: cada capa pisa a las anteriores campo a campo. El settings de cada nivel va justo encima de
 * lo fijado en ese nivel y por debajo de todo lo del nivel de abajo: manda el nivel más bajo.
 */
const LAYER_ORDER = [
  'machine',
  'machineFile',
  'space',
  'spaceFile',
  'repo',
  'repoFile',
  'dialog'
] as const satisfies readonly AgentDefaultsLayer[]

export interface ResolvedAgentDefaults {
  value: AgentDefaults
  origin: Record<AgentDefaultsKey, AgentDefaultsOrigin>
}

const defined = (patch: AgentDefaultsPatch, key: AgentDefaultsKey): boolean =>
  Object.hasOwn(patch, key) && patch[key] !== undefined

/** Fusión por campo: para cada uno, el de la capa de más prioridad que lo fija; si ninguna, el de fábrica. */
export function resolveAgentDefaults(layers: AgentDefaultsLayers): ResolvedAgentDefaults {
  const value: AgentDefaults = { ...DEFAULT_AGENT_DEFAULTS }
  const origin = Object.fromEntries(AGENT_DEFAULTS_KEYS.map((key) => [key, 'factory'])) as Record<
    AgentDefaultsKey,
    AgentDefaultsOrigin
  >
  for (const layer of LAYER_ORDER) {
    const patch = layers[layer]
    if (!patch) continue
    for (const key of AGENT_DEFAULTS_KEYS) {
      if (!defined(patch, key)) continue
      // Ver otras máquinas solo se decide en el equipo: un space o un repo no puede pedirlo.
      if (key === 'linksSee' && layer !== 'machine' && !linksSeeAllowedAt('repo', patch[key] as LinksSee)) continue
      Object.assign(value, { [key]: patch[key] })
      origin[key] = layer
    }
  }
  return { value, origin }
}

/** Qué cambia `agent-defaults:set-level` en un nivel. Un campo no puede ir en los dos. */
export interface AgentDefaultsChange {
  /** Campos que se fijan en este nivel. */
  set: AgentDefaultsPatch
  /** Campos que dejan de fijarse aquí y vuelven a heredarse («↺ Usar el heredado»); en el equipo, vuelven al de fábrica. */
  unset: AgentDefaultsKey[]
}

/**
 * Lo propio de un nivel tras un cambio (solo campos conocidos; lo demás se descarta). En el equipo, que siempre los
 * tiene todos, el resultado completo es `resolveAgentDefaults({ machine: applyAgentDefaultsChange(actual, cambio) }).value`.
 */
export function applyAgentDefaultsChange(own: AgentDefaultsPatch, change: AgentDefaultsChange): AgentDefaultsPatch {
  const next: AgentDefaultsPatch = {}
  for (const key of AGENT_DEFAULTS_KEYS) {
    if (change.unset.includes(key)) continue
    const source = defined(change.set, key) ? change.set : own
    if (defined(source, key)) Object.assign(next, { [key]: source[key] })
  }
  return next
}

/** «Nuevos agentes» vistos desde un nivel (`agent-defaults:get-level`, `CascadeView.agentDefaults`). */
export interface AgentDefaultsView {
  level: ConfigLevel
  /** Lo que fija este nivel: en el space y el repo, su parche; en el equipo, todos los campos. */
  own: AgentDefaultsPatch
  /**
   * Lo que tendría un agente nuevo lanzado aquí sin tocar el diálogo: las capas hasta este nivel, cada una con su
   * settings (`machineFile`, `spaceFile`, `repoFile`).
   */
  resolved: AgentDefaults
  origin: Record<AgentDefaultsKey, AgentDefaultsOrigin>
  /**
   * Lo que quedaría sin lo propio de este nivel (lo que enseña «↺ Usar el heredado»), con el settings de este nivel;
   * en el equipo, lo de fábrica (y lo que fije su settings).
   */
  inherited: AgentDefaults
  inheritedOrigin: Record<AgentDefaultsKey, AgentDefaultsOrigin>
  /** Nombre del space de este nivel o del de encima, para «del space self»; null en el equipo o sin space. */
  spaceName: string | null
}

/** Capa propia de cada nivel (lo que se edita en él: sus settings son `machineFile`, `spaceFile` y `repoFile`). */
const OWN_LAYER: Record<ConfigLevelKind, AgentDefaultsLayer> = { machine: 'machine', space: 'space', repo: 'repo' }

/** Las capas que cuentan en un nivel: las suyas y las de encima (el diálogo nunca entra en una vista). */
function layersUpTo(kind: ConfigLevelKind, layers: AgentDefaultsLayers): AgentDefaultsLayers {
  const machine = { machine: layers.machine ?? null, machineFile: layers.machineFile ?? null }
  switch (kind) {
    case 'machine':
      return machine
    case 'space':
      return { ...machine, space: layers.space ?? null, spaceFile: layers.spaceFile ?? null }
    case 'repo':
      return {
        ...machine,
        space: layers.space ?? null,
        spaceFile: layers.spaceFile ?? null,
        repo: layers.repo ?? null,
        repoFile: layers.repoFile ?? null
      }
  }
}

/** La vista de «Nuevos agentes» de un nivel a partir de todas las capas (se ignoran las de debajo y el diálogo). */
export function agentDefaultsView(
  level: ConfigLevel,
  layers: AgentDefaultsLayers,
  spaceName: string | null = null
): AgentDefaultsView {
  const upTo = layersUpTo(level.kind, layers)
  const ownLayer = OWN_LAYER[level.kind]
  const own = applyAgentDefaultsChange(upTo[ownLayer] ?? {}, { set: {}, unset: [] })
  const resolved = resolveAgentDefaults(upTo)
  const inherited = resolveAgentDefaults({ ...upTo, [ownLayer]: null })
  return {
    level,
    own,
    resolved: resolved.value,
    origin: resolved.origin,
    inherited: inherited.value,
    inheritedOrigin: inherited.origin,
    spaceName: level.kind === 'machine' ? null : spaceName
  }
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/** Modos de `permissions.defaultMode` que valen desde un repo (`auto` y `bypassPermissions` solo en user o managed). */
const REPO_PERMISSION_MODES: readonly PermissionMode[] = PERMISSION_MODES.filter((m) => m !== 'auto')

/** Entero positivo de una variable de entorno (texto o número); null si no se entiende. */
function positiveInt(value: unknown): number | null {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  if (!/^\d+$/.test(text)) return null
  const n = Number(text)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * Lo que fijan los settings del repo para «Nuevos agentes» (la capa `repoFile`); con las mismas reglas, el del equipo y
 * el del space (`machineFile` y `spaceFile`). `settings`: los objetos ya leídos, de menos a más prioridad
 * (`.claude/settings.json` y después `.claude/settings.local.json`; null si falta o no vale).
 * - `model` → `model`; `effortLevel` → `effort`.
 * - `permissions.defaultMode` → `permissionMode`, salvo `auto` y `bypassPermissions`, que Claude Code no acepta desde
 *   un repo (entonces no cuenta; tampoco en el equipo ni en el space).
 * - `env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`, `…_MAX_SUBAGENT_SPAWN_DEPTH` y `…_SUBAGENT_MODEL` (`SUBAGENT_ENV`).
 * En cuanto el repo define la clave, manda él; si el valor no se entiende (o es `inherit`), queda null, que es «lo
 * decide Claude Code» (y Claude Code lo lee del archivo).
 */
export function repoFileDefaults(settings: readonly unknown[]): AgentDefaultsPatch {
  const patch: AgentDefaultsPatch = {}
  for (const raw of settings) {
    const file = plainObject(raw)
    if (!file) continue
    if (Object.hasOwn(file, 'model')) {
      const model = typeof file['model'] === 'string' ? file['model'].trim() : ''
      patch.model = model === '' ? null : model
    }
    if (Object.hasOwn(file, 'effortLevel')) {
      const effort = file['effortLevel']
      patch.effort = EFFORT_LEVELS.find((e) => e === effort) ?? null
    }
    const permissions = plainObject(file['permissions'])
    if (permissions && Object.hasOwn(permissions, 'defaultMode')) {
      const mode = permissions['defaultMode']
      if (mode !== 'auto' && mode !== 'bypassPermissions') {
        patch.permissionMode = REPO_PERMISSION_MODES.find((m) => m === mode) ?? null
      }
    }
    const env = plainObject(file['env'])
    if (!env) continue
    if (Object.hasOwn(env, SUBAGENT_ENV.maxConcurrent)) {
      patch.maxConcurrentSubagents = positiveInt(env[SUBAGENT_ENV.maxConcurrent])
    }
    if (Object.hasOwn(env, SUBAGENT_ENV.maxDepth)) patch.maxSpawnDepth = positiveInt(env[SUBAGENT_ENV.maxDepth])
    if (Object.hasOwn(env, SUBAGENT_ENV.model)) {
      const model = typeof env[SUBAGENT_ENV.model] === 'string' ? (env[SUBAGENT_ENV.model] as string).trim() : ''
      patch.subagentModel = model === '' || model === 'inherit' ? null : model
    }
  }
  return patch
}

// ── «Nuevos agentes» de los demás proveedores ──
//
// Claude sigue con `AgentDefaults` (equipo en `HostSettings`, parches por space y repo y los settings de cada nivel).
// Los demás proveedores (hoy, Grok) no tienen un archivo de proyecto para esto: modelo, esfuerzo y modo de permisos se
// guardan en `orquesta.json` en los tres niveles, cada uno un parche, y nunca se mezclan con los de Claude. Manda el
// nivel más bajo y, por encima de todo, lo elegido en el diálogo. Lo que ningún nivel fija es lo de su CLI (null).

/** Proveedores con «Nuevos agentes» propios en `orquesta.json` (todos menos Claude). */
export type DefaultsProviderId = Exclude<ProviderId, 'claude'>

export function isDefaultsProvider(provider: ProviderId): provider is DefaultsProviderId {
  return provider !== 'claude'
}

export const CLAUDE_DEFAULTS_MESSAGE = 'Los «Nuevos agentes» de Claude van en agent-defaults:*.'

export interface ProviderAgentDefaults {
  /** `-m` en Grok; null = el de su CLI. */
  model: string | null
  /** Uno de los `efforts` del proveedor; null = el de su CLI. */
  effort: AgentEffort | null
  /** Uno de los `permissionModes` del proveedor; null = el de su CLI. */
  permissionMode: AgentPermissionMode | null
}

export const PROVIDER_DEFAULTS_KEYS = ['model', 'effort', 'permissionMode'] as const satisfies readonly (keyof ProviderAgentDefaults)[]
export type ProviderDefaultsKey = (typeof PROVIDER_DEFAULTS_KEYS)[number]

/** Lo que fija un nivel; `null` es un valor (= lo de su CLI), no «heredar»: para heredar, el campo se quita. */
export type ProviderAgentDefaultsPatch = Partial<ProviderAgentDefaults>

/** Sin nada fijado: lo de su CLI. */
export const CLI_PROVIDER_DEFAULTS: ProviderAgentDefaults = { model: null, effort: null, permissionMode: null }

/** De dónde sale un campo, de más a menos prioridad; `cli` = ningún nivel lo fija (null). */
export const PROVIDER_DEFAULTS_ORIGINS = ['dialog', 'repo', 'space', 'machine', 'cli'] as const
export type ProviderDefaultsOrigin = (typeof PROVIDER_DEFAULTS_ORIGINS)[number]

export interface ProviderDefaultsLayers {
  machine?: ProviderAgentDefaultsPatch | null
  space?: ProviderAgentDefaultsPatch | null
  repo?: ProviderAgentDefaultsPatch | null
  dialog?: ProviderAgentDefaultsPatch | null
}

const PROVIDER_LAYER_ORDER = ['machine', 'space', 'repo', 'dialog'] as const satisfies readonly (keyof ProviderDefaultsLayers)[]

export interface ResolvedProviderDefaults {
  value: ProviderAgentDefaults
  origin: Record<ProviderDefaultsKey, ProviderDefaultsOrigin>
}

const definedIn = (patch: ProviderAgentDefaultsPatch, key: ProviderDefaultsKey): boolean =>
  Object.hasOwn(patch, key) && patch[key] !== undefined

/** Fusión por campo: el de la capa de más prioridad que lo fija; si ninguna, lo de su CLI (null). */
export function resolveProviderDefaults(layers: ProviderDefaultsLayers): ResolvedProviderDefaults {
  const value: ProviderAgentDefaults = { ...CLI_PROVIDER_DEFAULTS }
  const origin = Object.fromEntries(PROVIDER_DEFAULTS_KEYS.map((key) => [key, 'cli'])) as Record<
    ProviderDefaultsKey,
    ProviderDefaultsOrigin
  >
  for (const layer of PROVIDER_LAYER_ORDER) {
    const patch = layers[layer]
    if (!patch) continue
    for (const key of PROVIDER_DEFAULTS_KEYS) {
      if (!definedIn(patch, key)) continue
      Object.assign(value, { [key]: patch[key] })
      origin[key] = layer
    }
  }
  return { value, origin }
}

/** `provider-defaults:set-level`: campos que se fijan y campos que vuelven a heredarse (nunca el mismo en los dos). */
export interface ProviderDefaultsChange {
  set: ProviderAgentDefaultsPatch
  unset: ProviderDefaultsKey[]
}

/** Lo propio de un nivel tras un cambio (solo campos conocidos). */
export function applyProviderDefaultsChange(
  own: ProviderAgentDefaultsPatch,
  change: ProviderDefaultsChange
): ProviderAgentDefaultsPatch {
  const next: ProviderAgentDefaultsPatch = {}
  for (const key of PROVIDER_DEFAULTS_KEYS) {
    if (change.unset.includes(key)) continue
    const source = definedIn(change.set, key) ? change.set : own
    if (definedIn(source, key)) Object.assign(next, { [key]: source[key] })
  }
  return next
}

/** Motivo (en español) por el que un parche no vale para ese proveedor (sus catálogos); null si vale. */
export function providerDefaultsError(provider: DefaultsProviderId, patch: ProviderAgentDefaultsPatch): string | null {
  if (!providerAcceptsEffort(provider, patch.effort)) return `Ese esfuerzo no vale para ${PROVIDER_INFO[provider].name}.`
  if (!providerAcceptsPermissionMode(provider, patch.permissionMode)) {
    return `Ese modo de permisos no vale para ${PROVIDER_INFO[provider].name}.`
  }
  return null
}

/** «Nuevos agentes» de un proveedor vistos desde un nivel (`provider-defaults:get-level`). */
export interface ProviderDefaultsView {
  provider: DefaultsProviderId
  level: ConfigLevel
  /** Lo que fija este nivel. */
  own: ProviderAgentDefaultsPatch
  /** Lo que tendría un agente nuevo lanzado aquí sin tocar el diálogo (lo que rellena el diálogo de nuevo agente). */
  resolved: ProviderAgentDefaults
  origin: Record<ProviderDefaultsKey, ProviderDefaultsOrigin>
  /** Lo que quedaría sin lo propio de este nivel («↺ Usar el heredado»); en el equipo, lo de su CLI. */
  inherited: ProviderAgentDefaults
  inheritedOrigin: Record<ProviderDefaultsKey, ProviderDefaultsOrigin>
  /** Nombre del space de este nivel o del de encima; null en el equipo o sin space. */
  spaceName: string | null
}

/** La vista de un nivel a partir de las capas (se ignoran las de debajo y el diálogo). */
export function providerDefaultsView(
  provider: DefaultsProviderId,
  level: ConfigLevel,
  layers: ProviderDefaultsLayers,
  spaceName: string | null = null
): ProviderDefaultsView {
  const upTo: ProviderDefaultsLayers = {
    machine: layers.machine ?? null,
    space: level.kind === 'machine' ? null : (layers.space ?? null),
    repo: level.kind === 'repo' ? (layers.repo ?? null) : null
  }
  const own = applyProviderDefaultsChange(upTo[level.kind] ?? {}, { set: {}, unset: [] })
  const resolved = resolveProviderDefaults(upTo)
  const inherited = resolveProviderDefaults({ ...upTo, [level.kind]: null })
  return {
    provider,
    level,
    own,
    resolved: resolved.value,
    origin: resolved.origin,
    inherited: inherited.value,
    inheritedOrigin: inherited.origin,
    spaceName: level.kind === 'machine' ? null : spaceName
  }
}
