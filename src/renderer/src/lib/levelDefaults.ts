// «Nuevos agentes» por nivel (máquina → space → repo, `@shared/cascade`): el borrador del formulario de un nivel, de
// dónde sale cada campo, «↺ Usar el heredado» y lo que se guarda (`AgentDefaultsChange`). También lo que manda el
// diálogo de nuevo agente cuando la cascada la resuelve main. Puro: sin DOM ni store.
import type { AgentDefaultsChange, AgentDefaultsOrigin, AgentDefaultsView, ConfigLevel } from '@shared/cascade'
import {
  AGENT_DEFAULTS_KEYS,
  type AgentDefaults,
  type AgentDefaultsKey,
  type AgentDefaultsPatch,
  type IsolationMode
} from '@shared/types'
import { defaultsFromForm, formFromDefaults, type AgentDefaultsForm } from './agentDefaults'
import { EFFORT_LABELS, PERMISSION_LABELS } from './format'
import { linksValueText } from './agentLinks'

/** Borrador de un nivel: los valores que se ven y qué campos fija este nivel. */
export interface LevelDefaultsDraft {
  form: AgentDefaultsForm
  /** Campos que fija este nivel; los demás se heredan. */
  own: AgentDefaultsKey[]
}

const hasKey = (patch: AgentDefaultsPatch, key: AgentDefaultsKey): boolean =>
  Object.hasOwn(patch, key) && patch[key] !== undefined

/** El borrador de una vista recién leída: lo resuelto en el nivel y lo que fija él. */
export function levelDraftFromView(view: AgentDefaultsView): LevelDefaultsDraft {
  return { form: formFromDefaults(view.resolved), own: AGENT_DEFAULTS_KEYS.filter((key) => hasKey(view.own, key)) }
}

/**
 * Prioridad de cada origen, de menos a más. Los `*File` son los settings.json de cada nivel (`model`, `effortLevel`…),
 * que mandan sobre «Nuevos agentes» de su nivel. Un origen que no se conozca (de un anfitrión más nuevo) no cuenta.
 */
const ORIGIN_RANK: Record<string, number> = {
  factory: 0,
  machine: 1,
  machineFile: 2,
  space: 3,
  spaceFile: 4,
  repo: 5,
  repoFile: 6,
  dialog: 7
}

const FILE_ORIGINS: readonly string[] = ['machineFile', 'spaceFile', 'repoFile']

/** Capa propia de cada nivel. */
const OWN_ORIGIN: Record<ConfigLevel['kind'], string> = { machine: 'machine', space: 'space', repo: 'repo' }

/**
 * Lo fija un settings.json (del repo, o del space o la máquina vistos desde ellos) que manda sobre este nivel: aquí no
 * se cambia.
 */
export function lockedByFile(view: AgentDefaultsView, key: AgentDefaultsKey): boolean {
  const origin: string = view.origin[key]
  if (!FILE_ORIGINS.includes(origin)) return false
  return (ORIGIN_RANK[origin] ?? -1) > (ORIGIN_RANK[OWN_ORIGIN[view.level.kind]] ?? 0)
}

/** Editar campos: pasan a fijarse en este nivel (salvo los que fija un settings que manda). */
export function editLevelDraft(
  view: AgentDefaultsView,
  draft: LevelDefaultsDraft,
  patch: Partial<AgentDefaultsForm>
): LevelDefaultsDraft {
  const keys = (Object.keys(patch) as AgentDefaultsKey[]).filter((key) => !lockedByFile(view, key))
  if (keys.length === 0) return draft
  const form = { ...draft.form }
  for (const key of keys) Object.assign(form, { [key]: patch[key] })
  return { form, own: AGENT_DEFAULTS_KEYS.filter((key) => draft.own.includes(key) || keys.includes(key)) }
}

/** «↺ Usar el heredado»: el campo deja de fijarse aquí y vuelve a verse el de encima (en la máquina, el de serie). */
export function resetLevelField(view: AgentDefaultsView, draft: LevelDefaultsDraft, key: AgentDefaultsKey): LevelDefaultsDraft {
  const inherited = formFromDefaults(view.inherited)
  return { form: { ...draft.form, [key]: inherited[key] }, own: draft.own.filter((k) => k !== key) }
}

/**
 * Lo que se guarda: se fijan los campos propios que cambian (los que fija un settings del repo se dejan como están) y
 * se quitan los que dejan de ser propios. Formulario ya validado.
 */
export function levelDraftChange(view: AgentDefaultsView, draft: LevelDefaultsDraft): AgentDefaultsChange {
  const values = defaultsFromForm(draft.form)
  const set: AgentDefaultsPatch = {}
  for (const key of draft.own) {
    if (lockedByFile(view, key)) continue
    if (hasKey(view.own, key) && view.own[key] === values[key]) continue
    Object.assign(set, { [key]: values[key] })
  }
  const unset = AGENT_DEFAULTS_KEYS.filter((key) => hasKey(view.own, key) && !draft.own.includes(key))
  return { set, unset }
}

export function isEmptyChange(change: AgentDefaultsChange): boolean {
  return Object.keys(change.set).length === 0 && change.unset.length === 0
}

/**
 * De dónde sale un valor, corto y en minúsculas: «del space self», «de la máquina», «de serie»… Acepta orígenes que
 * aún no estén en el contrato (`machineFile`, `spaceFile`) y uno desconocido no rompe nada.
 */
export function originText(origin: AgentDefaultsOrigin | (string & {}), spaceName: string | null): string {
  const space = spaceName ? `del space ${spaceName}` : 'del space'
  switch (origin) {
    case 'machine':
      return 'de la máquina'
    case 'machineFile':
      return 'del settings de la máquina'
    case 'space':
      return space
    case 'spaceFile':
      return `del settings ${space}`
    case 'repo':
      return 'del repo'
    case 'repoFile':
      return 'del settings del repo'
    case 'factory':
      return 'de serie'
    case 'dialog':
      return 'elegido'
    default:
      return 'heredado'
  }
}

/** Dónde se cambia lo que fija un settings.json (tooltip de un campo bloqueado). */
function lockedTip(origin: string, spaceName: string | null): string {
  const where =
    origin === 'machineFile'
      ? 'el settings.json de la máquina'
      : origin === 'spaceFile'
        ? `el settings.json ${spaceName ? `del space ${spaceName}` : 'del space'}`
        : '.claude/settings.json del repo'
  return `Lo fija ${where}, que manda.`
}

/** Cómo se ve un campo en el formulario de un nivel. */
export interface LevelFieldState {
  /** Lo fija este nivel (en el borrador). */
  own: boolean
  /** Lo fija un settings del repo: no se cambia aquí. */
  locked: boolean
  /** De dónde sale si no es propio («del space self»); null si es propio. */
  origin: string | null
  /** «↺ Usar el heredado»: el tooltip con lo que quedaría; null si no hay qué quitar. */
  resetTip: string | null
  /** Bloqueado: dónde se cambia (tooltip); null si no. */
  lockedTip: string | null
}

export function levelFieldState(view: AgentDefaultsView, draft: LevelDefaultsDraft, key: AgentDefaultsKey): LevelFieldState {
  const own = draft.own.includes(key)
  const locked = lockedByFile(view, key)
  const machine = view.level.kind === 'machine'
  const inherited = view.inherited[key]
  const inheritedFrom = originText(view.inheritedOrigin[key], view.spaceName)
  // En la máquina, ↺ solo si el valor no es ya el de serie (allí todo es propio).
  const sameAsInherited = defaultsFromForm(draft.form)[key] === inherited
  const resetTip =
    own && !(machine && sameAsInherited)
      ? `${machine ? 'Usar el de serie' : 'Usar el heredado'}: ${defaultsValueText(key, inherited)} (${inheritedFrom})`
      : null
  if (locked) {
    const origin = view.origin[key]
    return {
      own: false,
      locked: true,
      origin: originText(origin, view.spaceName),
      resetTip,
      lockedTip: lockedTip(origin, view.spaceName)
    }
  }
  if (own) return { own: true, locked: false, origin: null, resetTip, lockedTip: null }
  return { own: false, locked: false, origin: originText(view.origin[key], view.spaceName), resetTip: null, lockedTip: null }
}

const ISOLATION_TEXT: Record<IsolationMode, string> = { auto: 'automático', always: 'siempre', never: 'nunca' }

/** Un valor en pocas palabras (tooltips de «↺»). */
export function defaultsValueText<K extends AgentDefaultsKey>(key: K, value: AgentDefaults[K]): string {
  const v = value as AgentDefaults[AgentDefaultsKey]
  switch (key) {
    case 'model':
      return typeof v === 'string' ? v : 'el de Claude Code'
    case 'effort':
      return typeof v === 'string' && v in EFFORT_LABELS ? EFFORT_LABELS[v as keyof typeof EFFORT_LABELS].toLowerCase() : 'el de Claude Code'
    case 'permissionMode':
      return typeof v === 'string' && v in PERMISSION_LABELS
        ? (PERMISSION_LABELS[v as keyof typeof PERMISSION_LABELS].split(' (')[0] ?? v).toLowerCase()
        : 'el de Claude Code'
    case 'isolation':
      return ISOLATION_TEXT[v as IsolationMode] ?? String(v)
    case 'orchestrate':
    case 'summary':
      return v ? 'sí' : 'no'
    case 'instructions':
      return 'sus instrucciones'
    case 'maxConcurrentSubagents':
      return typeof v === 'number' ? String(v) : 'sin límite propio'
    case 'maxSpawnDepth':
      return typeof v === 'number' ? String(v) : 'el de Claude'
    case 'subagentModel':
      return typeof v === 'string' ? v : 'el del agente'
    default:
      return linksValueText(key, v) ?? String(v)
  }
}

/** «2 propios», «todo heredado» o, en la máquina, «opus · alto» (estado de la sección en el índice). */
export function levelDefaultsStatus(view: AgentDefaultsView): string {
  if (view.level.kind === 'machine') {
    return `${defaultsValueText('model', view.resolved.model)} · ${defaultsValueText('effort', view.resolved.effort)}`
  }
  const own = AGENT_DEFAULTS_KEYS.filter((key) => hasKey(view.own, key)).length
  if (own === 0) return 'todo heredado'
  return own === 1 ? '1 propio' : `${own} propios`
}

// ── Diálogo de nuevo agente ──

/** Lo que se puede elegir a mano en el diálogo y viaja en la petición (`LaunchRequest`). */
export type DialogDefaults = Pick<AgentDefaults, 'model' | 'effort' | 'permissionMode' | 'orchestrate'>

const DIALOG_KEYS = ['model', 'effort', 'permissionMode', 'orchestrate'] as const

/**
 * Con la cascada en main, el diálogo manda solo lo que se cambió respecto a lo resuelto: lo demás lo resuelve main (y
 * un valor de un settings del repo no se pasa como flag). `null` no viaja: «el de Claude Code» sobre un valor fijado
 * en la cascada no se puede pedir desde el diálogo.
 */
export function dialogLaunchFields(
  resolved: DialogDefaults,
  chosen: DialogDefaults
): { model?: string; effort?: NonNullable<AgentDefaults['effort']>; permissionMode?: NonNullable<AgentDefaults['permissionMode']>; orchestrate?: boolean } {
  return {
    ...(chosen.model !== resolved.model && chosen.model ? { model: chosen.model } : {}),
    ...(chosen.effort !== resolved.effort && chosen.effort ? { effort: chosen.effort } : {}),
    ...(chosen.permissionMode !== resolved.permissionMode && chosen.permissionMode
      ? { permissionMode: chosen.permissionMode }
      : {}),
    ...(chosen.orchestrate !== resolved.orchestrate ? { orchestrate: chosen.orchestrate } : {})
  }
}

/** ¿El diálogo cambió algo que no puede mandar? (elegir «el de Claude Code» sobre un valor de la cascada). */
export function dialogUnsendable(resolved: DialogDefaults, chosen: DialogDefaults): boolean {
  return DIALOG_KEYS.some((key) => chosen[key] !== resolved[key] && chosen[key] === null)
}

/**
 * «Usar como predeterminado» con la cascada: cada campo cambiado se guarda en el nivel del que sale (el repo, su space
 * o la máquina; si es el de serie, en la máquina), así el próximo agente de este repo nace igual. Lo que fija un
 * settings del repo no se toca.
 */
export function saveAsDefaultChanges(
  view: AgentDefaultsView,
  chosen: Pick<AgentDefaults, 'model' | 'effort' | 'permissionMode' | 'isolation'>,
  spaceLevel: Extract<ConfigLevel, { kind: 'space' }> | null
): { level: ConfigLevel; change: AgentDefaultsChange }[] {
  const byLevel = new Map<string, { level: ConfigLevel; change: AgentDefaultsChange }>()
  for (const key of ['model', 'effort', 'permissionMode', 'isolation'] as const) {
    if (chosen[key] === view.resolved[key]) continue
    const origin: string = view.origin[key]
    let level: ConfigLevel
    // Lo que fija un settings.json manda: no se guarda encima (y el diálogo no es un nivel).
    if (FILE_ORIGINS.includes(origin) || origin === 'dialog') continue
    if (origin === 'repo') level = view.level
    else if (origin === 'space' && spaceLevel) level = spaceLevel
    else level = { kind: 'machine' }
    const id = level.kind
    const entry = byLevel.get(id) ?? { level, change: { set: {}, unset: [] } }
    Object.assign(entry.change.set, { [key]: chosen[key] })
    byLevel.set(id, entry)
  }
  return [...byLevel.values()]
}
