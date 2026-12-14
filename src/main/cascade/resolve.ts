// Resolución de la cascada equipo → space → repo (`docs/plan-cascada-ajustes.md`, §2 y §4). Función pura (sin disco):
// recibe lo leído de cada nivel, los «No usar aquí», las aprobaciones de MCP y las capas de «Nuevos agentes», y devuelve
// lo heredado efectivo (lo que recibe un agente lanzado en ese nivel) y la `CascadeView` de la interfaz. La misma
// función alimenta el lanzamiento y la vista. Manda siempre el nivel más bajo: repo > space > equipo.
//
// Cómo gana el nivel de abajo, sección a sección:
// - settings: se quitan las rutas escalares que ya define el repo; las listas se dejan (Claude Code las suma) y `env` va
//   variable a variable. Los hooks se suman: solo se quitan los «No usar aquí» y los que repite un nivel de abajo.
// - agentes, skills y MCP: por nombre. Lo que un nivel de abajo define no se hereda; los MCP, además, solo si están
//   aprobados en Orquesta con la huella actual.
// - instrucciones (CLAUDE.md y AGENTS.md): las del space las lee Claude Code solo (están en una carpeta de encima y sus
//   agentes leen los dos archivos); las del equipo (y las del space para un repo de fuera de su carpeta) van en el
//   prompt añadido, con una cabecera que da prioridad al repo. Los proveedores que no suben por encima del repo (Grok)
//   las reciben todas (`upperInstructions`).

import { createHash } from 'node:crypto'
import {
  canonicalJson,
  cascadeItemName,
  emptyOptOuts,
  isSettingsFileOrigin,
  levelRank,
  MACHINE_LEVEL,
  resolveAgentDefaults,
  agentDefaultsView,
  repoFileDefaults,
  type AgentDefaultsLayers,
  type AgentDefaultsOrigin,
  type CascadeOptOuts,
  type CascadeSection,
  type CascadeView,
  type ConfigLevel,
  type ConfigLevelKind,
  type InheritedItem,
  type InheritingLevel,
  type McpApprovalState,
  type ResolvedAgentDefaults,
  type UpperLevel
} from '@shared/cascade'
import { isAgentsMdBridge, ORCHESTRATOR_FILE, SUBAGENT_ENV } from '@shared/config'
import type { AgentFileSummary, HookEntry, JsonValue, McpServerSummary, SkillSummary } from '@shared/config'
import { isEffortLevel, isPermissionMode } from '@shared/providers'
import type {
  AgentDefaults,
  AgentDefaultsKey,
  AgentDefaultsPatch,
  EffortLevel,
  LaunchRequest,
  PermissionMode
} from '@shared/types'

export type JsonObject = Record<string, unknown>

// ── Huellas ──

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Huella de un servidor MCP: la de su entrada tal cual está en `.mcp.json` (la que se aprueba). */
export function mcpFingerprint(config: { [key: string]: JsonValue }): string {
  return sha256Hex(canonicalJson(config))
}

/** Huella de un hook: evento, matcher y handler. Un handler idéntico en dos niveles es el mismo hook. */
export function hookFingerprint(entry: Pick<HookEntry, 'event' | 'matcher' | 'hook'>): string {
  return sha256Hex(canonicalJson({ event: entry.event, matcher: entry.matcher, hook: entry.hook }))
}

// ── Settings ──

/**
 * Claves de primer nivel que se toman enteras, sin fundir: `fallbackModel` es una cadena ordenada, `modelPicker` tiene
 * sus propias reglas y la status line es un solo comando. https://code.claude.com/docs/en/settings#lists-merge-instead-of-overriding
 */
export const WHOLE_VALUE_KEYS: ReadonlySet<string> = new Set(['fallbackModel', 'modelPicker', 'statusLine'])

/** Claves que nunca se copian (un `__proto__` de `JSON.parse` cambiaría el prototipo al asignarlo). */
const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Copia profunda de un valor JSON sin claves peligrosas. */
function cloneJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneJson)
  if (!isObject(value)) return value
  const out: JsonObject = {}
  for (const [key, item] of Object.entries(value)) if (!UNSAFE_KEYS.has(key)) out[key] = cloneJson(item)
  return out
}

function concatUnique(a: readonly unknown[], b: readonly unknown[]): unknown[] {
  const seen = new Set<string>()
  const out: unknown[] = []
  for (const item of [...a, ...b]) {
    const key = canonicalJson(item as JsonValue)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cloneJson(item))
  }
  return out
}

/**
 * `over` sobre `base`, como hace Claude Code entre dos niveles: los objetos campo a campo (`env`, variable a variable),
 * las listas sumadas sin repetir y lo demás (y las `WHOLE_VALUE_KEYS`), el de `over`. No toca sus argumentos.
 */
export function mergeSettings(base: JsonObject, over: JsonObject, top = true): JsonObject {
  const out = cloneJson(base) as JsonObject
  for (const [key, value] of Object.entries(over)) {
    if (UNSAFE_KEYS.has(key)) continue
    const prev = out[key]
    if (top && WHOLE_VALUE_KEYS.has(key)) out[key] = cloneJson(value)
    else if (isObject(prev) && isObject(value)) out[key] = mergeSettings(prev, value, false)
    else if (Array.isArray(prev) && Array.isArray(value)) out[key] = concatUnique(prev, value)
    else out[key] = cloneJson(value)
  }
  return out
}

/**
 * Lo heredado sin lo que el repo ya define (`repo`: sus settings fundidos, el compartido y el local): un escalar o una
 * clave entera que el repo fija se quita; una lista se deja si en el repo también es una lista (se suman); un objeto,
 * campo a campo (así `env` va variable a variable). Sin `hooks`: se suman aparte (`hooksObject`).
 */
/** Modos que Claude Code no acepta desde un repo: tampoco se heredan de la máquina ni del space (irían en `--settings`). */
const UNSAFE_DEFAULT_MODES: ReadonlySet<string> = new Set(['auto', 'bypassPermissions'])

/** Quita de lo heredado un `permissions.defaultMode` que subiría los permisos (`auto` o `bypassPermissions`). */
export function withoutUnsafeModes(settings: JsonObject): JsonObject {
  const permissions = settings['permissions']
  if (!isObject(permissions)) return settings
  const mode = permissions['defaultMode']
  if (typeof mode !== 'string' || !UNSAFE_DEFAULT_MODES.has(mode)) return settings
  const rest: JsonObject = { ...permissions }
  delete rest['defaultMode']
  const out: JsonObject = { ...settings }
  if (Object.keys(rest).length > 0) out['permissions'] = rest
  else delete out['permissions']
  return out
}

export function withoutRepoDefined(inherited: JsonObject, repo: JsonObject, top = true): JsonObject {
  const out: JsonObject = {}
  for (const [key, value] of Object.entries(inherited)) {
    if (UNSAFE_KEYS.has(key) || (top && key === 'hooks')) continue
    if (!Object.hasOwn(repo, key)) {
      out[key] = cloneJson(value)
      continue
    }
    const theirs = repo[key]
    if (top && WHOLE_VALUE_KEYS.has(key)) continue
    if (Array.isArray(value) && Array.isArray(theirs)) out[key] = cloneJson(value)
    else if (isObject(value) && isObject(theirs)) {
      const rest = withoutRepoDefined(value, theirs, false)
      if (Object.keys(rest).length > 0) out[key] = rest
    }
    // Escalar o de otro tipo: manda el repo.
  }
  return out
}

/** ¿Define `settings` la ruta `path`? */
function definesPath(settings: JsonObject, path: readonly string[]): boolean {
  let current: unknown = settings
  for (const key of path) {
    if (!isObject(current) || !Object.hasOwn(current, key)) return false
    current = current[key]
  }
  return true
}

/** `{hooks: {Evento: [{matcher?, hooks: [...]}]}}` a partir de hooks sueltos, en su orden (sin matcher si es ''). */
export function hooksObject(entries: readonly Pick<HookEntry, 'event' | 'matcher' | 'hook'>[]): JsonObject {
  const root: Record<string, { matcher: string; hooks: unknown[] }[]> = {}
  for (const entry of entries) {
    if (UNSAFE_KEYS.has(entry.event)) continue
    const groups = (root[entry.event] ??= [])
    let group = groups.find((g) => g.matcher === entry.matcher)
    if (!group) {
      group = { matcher: entry.matcher, hooks: [] }
      groups.push(group)
    }
    group.hooks.push(cloneJson(entry.hook))
  }
  const out: JsonObject = {}
  for (const [event, groups] of Object.entries(root)) {
    out[event] = groups.map((g) => (g.matcher === '' ? { hooks: g.hooks } : { matcher: g.matcher, hooks: g.hooks }))
  }
  return out
}

// ── Entrada ──

/** Lo leído de un nivel (sus archivos en formato real de Claude Code). */
export interface LevelSnapshot {
  /** Raíz absoluta del nivel (de aquí se copian agentes y skills). */
  root: string
  /** Texto de su `CLAUDE.md`; null si no existe. Solo cuenta en el equipo y el space. */
  claudeMd: string | null
  /** Texto de su `AGENTS.md`; null u omitido si no existe. Solo cuenta en el equipo y el space. */
  agentsMd?: string | null
  /** Settings ya parseados, de menos a más prioridad (repo: compartido y local; arriba, solo el compartido). */
  settings: (JsonObject | null)[]
  /** Todos sus agentes, también el `orquestador.md`. */
  agents: AgentFileSummary[]
  skills: SkillSummary[]
  mcp: McpServerSummary[]
  /** Hooks de los settings que cuentan en el nivel. */
  hooks: HookEntry[]
}

export function emptySnapshot(root: string): LevelSnapshot {
  return { root, claudeMd: null, agentsMd: null, settings: [], agents: [], skills: [], mcp: [], hooks: [] }
}

export interface CascadeInput {
  /** Nivel desde el que se mira (o en el que se lanza: el repo). */
  level: ConfigLevel
  /** Lo del equipo; null si no hay carpeta. */
  machine: LevelSnapshot | null
  /**
   * El space del nivel (o el del repo). `files`: null si no hay carpeta o si es la misma que la del repo (un space cuya
   * raíz es un repo). `containsRepo`: el repo está dentro de su carpeta, así que Claude Code ya lee su `CLAUDE.md`.
   */
  space: { spaceId: string; name: string; files: LevelSnapshot | null; containsRepo: boolean } | null
  /** Lo del repo (solo en el nivel repo). */
  repo: LevelSnapshot | null
  /** «No usar aquí» guardados del space y del repo. */
  optOuts: { space: CascadeOptOuts | null; repo: CascadeOptOuts | null }
  /** MCP aprobados (nombre → huella) del equipo y del space. */
  approvals: { machine: Record<string, string>; space: Record<string, string> }
  /** «Nuevos agentes»: el equipo (completo), los parches del space y del repo y lo elegido en el diálogo. */
  agentDefaults: {
    machine: AgentDefaults
    space: AgentDefaultsPatch | null
    repo: AgentDefaultsPatch | null
    dialog: AgentDefaultsPatch | null
  }
}

// ── Salida ──

/** Un agente o una skill heredados que se copian a la carpeta de `--add-dir`. */
export interface OverlayItem {
  /** Identidad en la cascada (`cascadeItemName`). */
  name: string
  from: UpperLevel
  /** Raíz del nivel de origen y ruta relativa a ella, con `/`: `.claude/agents/x.md` o `.claude/skills/x`. */
  root: string
  relPath: string
}

/** Las instrucciones de un nivel de encima (su `CLAUDE.md` y su `AGENTS.md`) que van en el prompt añadido. */
export interface InheritedInstructions {
  from: UpperLevel
  fromName: string | null
  text: string
}

/** Lo heredado efectivo para un agente lanzado en el nivel visto (en el repo; arriba, lo que heredaría ese nivel). */
export interface CascadeLaunch {
  /** Settings heredados sin lo que define el repo, con sus hooks; `{}` si nada. Sin las claves de Orquesta. */
  settings: JsonObject
  /** Servidores MCP heredados y aprobados que el repo no define (nombre → entrada). */
  mcpServers: Record<string, JsonObject>
  agents: OverlayItem[]
  skills: OverlayItem[]
  /** De arriba abajo: las que Claude Code no lee solo (el equipo y, con el repo fuera de su carpeta, el space). */
  instructions: InheritedInstructions[]
  /** De arriba abajo: todas las de encima, para los proveedores que no suben por encima del repo (Grok, `--rules`). */
  upperInstructions: InheritedInstructions[]
  /** Nombre (`--agent`) del `orquestador.md` heredado que se usa; null si no hay o lo sustituye uno de abajo. */
  orchestratorAgent: string | null
}

export interface ResolvedCascade {
  view: CascadeView
  launch: CascadeLaunch
  /** «Nuevos agentes» resueltos con todas las capas, también el diálogo y los settings de cada nivel (`*File`). */
  agentDefaults: ResolvedAgentDefaults
}

// ── Resolución ──

interface Upper {
  from: UpperLevel
  fromName: string | null
  files: LevelSnapshot
  approvals: Record<string, string>
}

/** Un nivel por debajo de uno de encima, hasta el visto: el que puede sustituir o quitar lo heredado. */
interface Below {
  kind: ConfigLevelKind
  files: LevelSnapshot | null
  optOuts: CascadeOptOuts | null
}

function namesOf(files: LevelSnapshot | null, section: CascadeSection): Set<string> {
  if (!files) return new Set()
  switch (section) {
    case 'agents':
      return new Set(files.agents.map(cascadeItemName))
    case 'skills':
      return new Set(files.skills.map(cascadeItemName))
    case 'mcp':
      return new Set(files.mcp.map((s) => s.name))
    case 'hooks':
      return new Set(files.hooks.map(hookFingerprint))
  }
}

const lineCount = (text: string): number => text.replace(/\r?\n$/, '').split(/\r?\n/).length

/**
 * Las instrucciones de un nivel de encima: su `CLAUDE.md` (salvo si solo importa `AGENTS.md`: es el puente) y después
 * su `AGENTS.md`, como los lee Claude Code en cada carpeta. '' si no hay nada.
 */
export function levelInstructionsText(files: Pick<LevelSnapshot, 'claudeMd' | 'agentsMd'>): string {
  const claude = files.claudeMd !== null && !isAgentsMdBridge(files.claudeMd) ? files.claudeMd.trim() : ''
  const agents = files.agentsMd?.trim() ?? ''
  return [claude, agents].filter((t) => t !== '').join('\n\n')
}

/** Los settings de un nivel fundidos (en el repo, el compartido y después el local). */
function mergedSettings(files: LevelSnapshot | null): JsonObject {
  return (files?.settings ?? []).reduce<JsonObject>((acc, s) => (s ? mergeSettings(acc, s) : acc), {})
}

export function resolveCascade(input: CascadeInput): ResolvedCascade {
  const { level } = input
  const rank = levelRank(level.kind)
  const spaceFiles = input.space?.files ?? null
  const repoFiles = level.kind === 'repo' ? input.repo : null

  const uppers: Upper[] = []
  if (input.machine && rank > levelRank('machine')) {
    uppers.push({ from: MACHINE_LEVEL, fromName: null, files: input.machine, approvals: input.approvals.machine })
  }
  if (input.space && spaceFiles && rank > levelRank('space')) {
    uppers.push({
      from: { kind: 'space', spaceId: input.space.spaceId },
      fromName: input.space.name,
      files: spaceFiles,
      approvals: input.approvals.space
    })
  }

  /** Los niveles entre `from` (sin él) y el visto (con él), de arriba abajo. */
  const belowOf = (from: UpperLevel): Below[] => {
    const out: Below[] = []
    if (from.kind === 'machine' && rank >= levelRank('space')) {
      out.push({ kind: 'space', files: spaceFiles, optOuts: input.space ? input.optOuts.space : null })
    }
    if (rank >= levelRank('repo')) out.push({ kind: 'repo', files: repoFiles, optOuts: input.optOuts.repo })
    return out
  }

  const inherited: InheritedItem[] = []
  const used = { agents: [] as OverlayItem[], skills: [] as OverlayItem[], mcp: {} as Record<string, JsonObject> }
  const usedHooks: HookEntry[] = []
  const usedHookPrints = new Set<string>()
  let orchestratorAgent: string | null = null

  for (const upper of uppers) {
    const below = belowOf(upper.from)
    const defined = (section: CascadeSection) => below.map((b) => ({ kind: b.kind, names: namesOf(b.files, section) }))
    const bySection = Object.fromEntries(
      (['agents', 'skills', 'mcp', 'hooks'] as const).map((s) => [s, defined(s)])
    ) as Record<CascadeSection, { kind: ConfigLevelKind; names: Set<string> }[]>
    const base = (section: CascadeSection, name: string) => ({
      name,
      from: upper.from,
      fromName: upper.fromName,
      overriddenBy: bySection[section].find((b) => b.names.has(name))?.kind ?? null,
      optedOutAt: (below.find((b) => b.optOuts?.[section].includes(name))?.kind ?? null) as InheritingLevel['kind'] | null
    })
    const isUsed = (item: { overriddenBy: unknown; optedOutAt: unknown }): boolean =>
      item.overriddenBy === null && item.optedOutAt === null

    for (const agent of upper.files.agents) {
      const item = { ...base('agents', cascadeItemName(agent)), section: 'agents' as const, agent }
      inherited.push(item)
      if (!isUsed(item)) continue
      used.agents.push({ name: item.name, from: upper.from, root: upper.files.root, relPath: agent.relPath })
      if (agent.file === ORCHESTRATOR_FILE) orchestratorAgent = item.name
    }
    for (const skill of upper.files.skills) {
      const item = { ...base('skills', cascadeItemName(skill)), section: 'skills' as const, skill }
      inherited.push(item)
      if (!isUsed(item)) continue
      const relPath = skill.relPath.replace(/\/SKILL\.md$/i, '')
      used.skills.push({ name: item.name, from: upper.from, root: upper.files.root, relPath })
    }
    for (const server of upper.files.mcp) {
      const fingerprint = mcpFingerprint(server.config)
      const approved = upper.approvals[server.name] === fingerprint
      const item = { ...base('mcp', server.name), section: 'mcp' as const, server, fingerprint, approved }
      inherited.push(item)
      if (isUsed(item) && approved) used.mcp[server.name] = cloneJson(server.config) as JsonObject
    }
    for (const hook of upper.files.hooks) {
      const fingerprint = hookFingerprint(hook)
      const item = { ...base('hooks', fingerprint), section: 'hooks' as const, hook }
      inherited.push(item)
      if (!isUsed(item) || usedHookPrints.has(fingerprint)) continue
      usedHookPrints.add(fingerprint)
      usedHooks.push(hook)
    }
  }

  // Settings: equipo y space fundidos (gana el space), sin lo que define el repo; después, los hooks heredados.
  const upperSettings = uppers.reduce<JsonObject>((acc, u) => mergeSettings(acc, mergedSettings(u.files)), {})
  const repoSettings = mergedSettings(repoFiles)
  const settings = withoutRepoDefined(withoutUnsafeModes(upperSettings), repoSettings)
  if (usedHooks.length > 0) settings['hooks'] = hooksObject(usedHooks)

  // Instrucciones de encima. Claude Code no lee solas las del equipo ni las del space si el repo está fuera de su
  // carpeta. Que lea también el `AGENTS.md` del repo con un `CLAUDE.md` por encima lo pide siempre el settings de sesión
  // (`AGENTS_MD_SETTINGS`).
  const upperInstructions: InheritedInstructions[] = []
  for (const u of uppers) {
    const text = levelInstructionsText(u.files)
    if (text !== '') upperInstructions.push({ from: u.from, fromName: u.fromName, text })
  }
  const instructions = upperInstructions.filter((i) => !(i.from.kind === 'space' && input.space?.containsRepo))

  // «Nuevos agentes»: cada nivel con su settings justo encima (equipo < su settings < space < su settings < repo < su
  // settings) y el diálogo por encima de todo.
  const layers: AgentDefaultsLayers = {
    machine: input.agentDefaults.machine,
    machineFile: input.machine ? repoFileDefaults(input.machine.settings) : null,
    space: input.agentDefaults.space,
    spaceFile: spaceFiles ? repoFileDefaults(spaceFiles.settings) : null,
    repo: level.kind === 'repo' ? input.agentDefaults.repo : null,
    repoFile: repoFiles ? repoFileDefaults(repoFiles.settings) : null,
    dialog: input.agentDefaults.dialog
  }

  const ownFiles = level.kind === 'machine' ? input.machine : level.kind === 'space' ? spaceFiles : null
  const ownApprovals = level.kind === 'machine' ? input.approvals.machine : input.approvals.space
  const ownMcp: McpApprovalState[] = (ownFiles?.mcp ?? []).map((server) => {
    const fingerprint = mcpFingerprint(server.config)
    return { name: server.name, fingerprint, approved: ownApprovals[server.name] === fingerprint }
  })

  const view: CascadeView = {
    level,
    claudeMd: uppers
      .filter((u) => u.files.claudeMd !== null)
      .map((u) => ({ from: u.from, fromName: u.fromName, lines: lineCount(u.files.claudeMd as string) })),
    agentsMd: uppers
      .filter((u) => u.files.agentsMd != null)
      .map((u) => ({ from: u.from, fromName: u.fromName, lines: lineCount(u.files.agentsMd as string) })),
    settings: uppers
      .filter((u) => u.files.settings[0])
      .map((u) => ({ from: u.from, fromName: u.fromName, keys: Object.keys(u.files.settings[0] as JsonObject) })),
    inherited,
    optOuts: structuredClone(
      (level.kind === 'space' ? input.optOuts.space : level.kind === 'repo' ? input.optOuts.repo : null) ?? emptyOptOuts()
    ),
    ownMcp: level.kind === 'repo' ? [] : ownMcp,
    agentDefaults: agentDefaultsView(level, layers, input.space?.name ?? null)
  }

  return {
    view,
    launch: {
      settings,
      mcpServers: used.mcp,
      agents: used.agents,
      skills: used.skills,
      instructions,
      upperInstructions,
      orchestratorAgent
    },
    agentDefaults: resolveAgentDefaults(layers)
  }
}

// ── Flags ──

/**
 * Lo que se pasa de «Nuevos agentes»: con origen en un settings (`repoFile`, `spaceFile`, `machineFile`: lo lee Claude
 * Code del repo o del `--settings` con lo heredado) o null, nada.
 */
export interface LaunchFlags {
  model: string | null
  effort: EffortLevel | null
  permissionMode: PermissionMode | null
  orchestrate: boolean
  /** Los valores resueltos con los que salen de un settings a null: así `orchestratorEnv` no pone esas variables. */
  defaults: AgentDefaults
}

const SUBAGENT_KEYS = ['maxConcurrentSubagents', 'maxSpawnDepth', 'subagentModel'] as const

/** Dónde lee Claude Code cada campo en un settings (lo mismo que mira `repoFileDefaults`). */
const SETTINGS_PATH: Partial<Record<AgentDefaultsKey, readonly string[]>> = {
  model: ['model'],
  effort: ['effortLevel'],
  permissionMode: ['permissions', 'defaultMode'],
  maxConcurrentSubagents: ['env', SUBAGENT_ENV.maxConcurrent],
  maxSpawnDepth: ['env', SUBAGENT_ENV.maxDepth],
  subagentModel: ['env', SUBAGENT_ENV.model]
}

/**
 * ¿Lo lee Claude Code de un settings? Del repo, siempre. Del equipo o del space, si va de verdad en el `--settings`
 * con lo heredado (`inherited`, `CascadeLaunch.settings`): se quita de ahí cuando el repo define esa clave aunque
 * Claude Code no la acepte (un `defaultMode` `bypassPermissions`), y entonces se pasa el flag. Sin `inherited`, se da
 * por hecho.
 */
function readFromSettings(
  key: AgentDefaultsKey,
  origin: AgentDefaultsOrigin,
  inherited: JsonObject | undefined
): boolean {
  if (origin === 'repoFile') return true
  if (!isSettingsFileOrigin(origin)) return false
  const path = SETTINGS_PATH[key]
  return inherited === undefined || path === undefined || definesPath(inherited, path)
}

export function launchFlags(resolved: ResolvedAgentDefaults, inherited?: JsonObject): LaunchFlags {
  const { value, origin } = resolved
  const fromFile = (key: AgentDefaultsKey): boolean => readFromSettings(key, origin[key], inherited)
  const pass = <T>(key: AgentDefaultsKey, v: T | null): T | null => (fromFile(key) ? null : v)
  const defaults: AgentDefaults = { ...value }
  for (const key of SUBAGENT_KEYS) if (fromFile(key)) defaults[key] = null
  return {
    model: pass('model', value.model),
    effort: pass('effort', value.effort),
    permissionMode: pass('permissionMode', value.permissionMode),
    orchestrate: value.orchestrate,
    defaults
  }
}

/** Capa `dialog` de una petición de lanzamiento: solo lo que trae (lo que se eligió a mano). */
export function dialogLayer(
  request: Pick<LaunchRequest, 'model' | 'effort' | 'permissionMode' | 'orchestrate'>
): AgentDefaultsPatch {
  const patch: AgentDefaultsPatch = {}
  if (request.model !== undefined) patch.model = request.model
  // Solo los de Claude Code: la cascada es suya (la petición ya se validó con los catálogos de su proveedor).
  if (isEffortLevel(request.effort)) patch.effort = request.effort
  if (isPermissionMode(request.permissionMode)) patch.permissionMode = request.permissionMode
  if (request.orchestrate !== undefined) patch.orchestrate = request.orchestrate
  return patch
}
