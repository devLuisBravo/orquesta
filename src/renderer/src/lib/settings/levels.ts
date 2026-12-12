// Ajustes de Claude Code por nivel (máquina → space → repo, `@shared/cascade`): qué vista se abre en el centro, el
// selector de nivel de su cabecera, qué toca un cambio en disco y por qué canal se lee y escribe cada nivel. Con un
// anfitrión sin `CAP_CONFIG_LEVELS`, solo existe el repo (`config:*`), como siempre. Puro: sin DOM ni store.
import {
  hasConfigLevels,
  levelKey,
  levelRank,
  sameLevel,
  type ConfigLevel,
  type ConfigLevelKind,
  type UpperLevel
} from '@shared/cascade'
import type {
  ConfigChangedEvent,
  ConfigEdit,
  ConfigFileRef,
  ConfigFileSnapshot,
  ConfigOverview,
  ConfigPreview
} from '@shared/config'
import type { MachineApi } from '@shared/ipc'
import type { MachineInfo } from '@shared/types'
import { repoSpace } from '../account'
import type { ProjectRef } from '../machines'
import { samePath } from '../paths'

/** Lo que se ve en el centro: los ajustes de un nivel de una máquina. */
export interface SettingsTarget {
  machineId: string
  level: ConfigLevel
  /** Su anfitrión tiene ajustes por nivel (`hasConfigLevels`): si no, solo hay repo y ni cascada ni selector. */
  levels: boolean
  /**
   * El repo seleccionado al abrirla (en el nivel repo, él mismo; null = ninguno). La vista se ve mientras siga
   * seleccionado, como siempre, y el selector de nivel ofrece la cascada de ese repo.
   */
  context: ProjectRef | null
}

/** Los ajustes de un repo (la entrada de siempre: pestaña Ajustes, atajo o ⚙ del repo). */
export function repoTarget(project: ProjectRef, levels: boolean): SettingsTarget {
  return { machineId: project.machineId, level: { kind: 'repo', projectPath: project.path }, levels, context: project }
}

/** Clave de un nivel de una máquina (resúmenes y cascadas guardados en el store). */
export function targetKey(machineId: string, level: ConfigLevel): string {
  return `${machineId}|${levelKey(level)}`
}

export function sameLevelOn(a: ConfigLevel, b: ConfigLevel, windows: boolean): boolean {
  return sameLevel(a, b, (x, y) => samePath(x, y, windows))
}

function sameProjectRef(a: ProjectRef, b: ProjectRef, windows: boolean): boolean {
  return a.machineId === b.machineId && samePath(a.path, b.path, windows)
}

/** ¿Se ve la vista con este repo seleccionado? Mientras siga el de su contexto (o, sin contexto, ninguno). */
export function settingsVisible(target: SettingsTarget | null, selected: ProjectRef | null, windows: boolean): boolean {
  if (!target) return false
  if (!target.context || !selected) return target.context === null && selected === null
  return sameProjectRef(target.context, selected, windows)
}

/** ¿La vista abierta es la de ese repo? (para marcar su sección en la lista de la derecha). */
export function isRepoTarget(target: SettingsTarget | null, project: ProjectRef, windows: boolean): boolean {
  return (
    target !== null &&
    target.level.kind === 'repo' &&
    target.machineId === project.machineId &&
    samePath(target.level.projectPath, project.path, windows)
  )
}

/** ¿El anfitrión de esa máquina tiene ajustes por nivel? */
export function machineLevels(machines: readonly Pick<MachineInfo, 'machineId' | 'hostCaps'>[], machineId: string): boolean {
  return hasConfigLevels(machines.find((m) => m.machineId === machineId)?.hostCaps)
}

// ── Nombres ──

export const LEVEL_LABELS: Record<ConfigLevelKind, string> = { repo: 'Repo', space: 'Space', machine: 'Máquina' }

/** «del space self» o «de la máquina». */
export function fromText(from: UpperLevel | ConfigLevelKind, fromName: string | null): string {
  const kind = typeof from === 'string' ? from : from.kind
  if (kind === 'machine') return 'de la máquina'
  if (kind === 'space') return fromName ? `del space ${fromName}` : 'del space'
  return 'del repo'
}

interface SpaceLike {
  id: string
  path: string
  name: string
  extraProjects?: readonly string[]
}

/** Lo que hace falta saber de la máquina para nombrar sus niveles. */
export interface LevelContext {
  /** Los spaces de la máquina de la vista. */
  spaces: readonly SpaceLike[]
  windows: boolean
  machineName: string
}

function baseNameOf(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

/** Nombre de un nivel: el del repo (su carpeta), el del space o el de la máquina. */
export function levelName(level: ConfigLevel, ctx: LevelContext): string {
  switch (level.kind) {
    case 'repo':
      return baseNameOf(level.projectPath)
    case 'space':
      return ctx.spaces.find((s) => s.id === level.spaceId)?.name ?? 'space'
    case 'machine':
      return ctx.machineName
  }
}

export interface LevelChoice {
  level: ConfigLevel
  /** «Repo», «Space», «Máquina». */
  label: string
  /** De quién es (tooltip). */
  name: string
}

/**
 * Los niveles a los que lleva el selector de la cabecera, de abajo arriba (Repo · Space · Máquina): el repo de la vista
 * o el de su contexto (si es de esa máquina y, abierto un space, de ese space), su space y la máquina. Sin ajustes por
 * nivel, ninguno (no hay selector).
 */
export function levelChoices(target: SettingsTarget, ctx: LevelContext): LevelChoice[] {
  if (!target.levels) return []
  const { level } = target
  const context = target.context?.machineId === target.machineId ? target.context : null
  let repo: string | null = level.kind === 'repo' ? level.projectPath : (context?.path ?? null)
  const repoSpaceOf = repo ? repoSpace(ctx.spaces, repo, ctx.windows) : null
  if (level.kind === 'space' && repoSpaceOf?.id !== level.spaceId) repo = null
  const spaceId = level.kind === 'space' ? level.spaceId : repo ? (repoSpaceOf?.id ?? null) : null
  const levels: ConfigLevel[] = [
    ...(repo ? [{ kind: 'repo', projectPath: repo } as const] : []),
    ...(spaceId ? [{ kind: 'space', spaceId } as const] : []),
    { kind: 'machine' }
  ]
  return levels.map((l) => ({ level: l, label: LEVEL_LABELS[l.kind], name: levelName(l, ctx) }))
}

// ── Cambios en disco ──

/** Nivel de un cambio en disco (un anfitrión anterior a los niveles no lo manda: entonces es el repo). */
export function eventLevel(event: ConfigChangedEvent): ConfigLevel {
  return event.level ?? { kind: 'repo', projectPath: event.projectPath }
}

/**
 * Qué toca un cambio en disco a la vista de un nivel: sus propios archivos (`own`) o los de un nivel de encima, que
 * cambian lo heredado (`upper`). Un cambio de otro space se toma como de encima: recargar de más no hace daño.
 */
export function changeTouches(
  event: ConfigChangedEvent,
  level: ConfigLevel,
  windows: boolean
): { own: boolean; upper: boolean } {
  const changed = eventLevel(event)
  if (sameLevelOn(changed, level, windows)) return { own: true, upper: false }
  return { own: false, upper: levelRank(changed.kind) < levelRank(level.kind) }
}

// ── Por qué canal ──

export const NO_LEVELS_MESSAGE = 'Esta máquina tiene una versión de Orquesta sin ajustes de space ni de máquina.'

/** Lectura y escritura de los archivos de un nivel, con el canal que toque. */
export interface LevelConfigApi {
  overview(): Promise<ConfigOverview>
  read(ref: ConfigFileRef): Promise<ConfigFileSnapshot>
  preview(edit: ConfigEdit): Promise<ConfigPreview>
  apply(edit: ConfigEdit, baseHashes: Record<string, string | null>): Promise<ConfigOverview>
  /** Vigila este nivel (con niveles, también los de encima); `false` deja de vigilar. */
  watch(on: boolean): Promise<void>
}

/**
 * Con ajustes por nivel, `config:level-*` (cualquier nivel); sin ellos, los `config:*` de siempre (solo el repo; otro
 * nivel falla con `NO_LEVELS_MESSAGE`).
 */
export function levelConfigApi(
  api: Pick<MachineApi, 'config' | 'configLevels'>,
  level: ConfigLevel,
  levels: boolean
): LevelConfigApi {
  if (levels) {
    const l = api.configLevels
    return {
      overview: () => l.overview(level),
      read: (ref) => l.read(level, ref),
      preview: (edit) => l.preview(level, edit),
      apply: (edit, baseHashes) => l.apply(level, edit, baseHashes),
      watch: (on) => l.watch(on ? level : null)
    }
  }
  if (level.kind !== 'repo') {
    const fail = (): Promise<never> => Promise.reject(new Error(NO_LEVELS_MESSAGE))
    return { overview: fail, read: fail, preview: fail, apply: fail, watch: () => Promise.resolve() }
  }
  const c = api.config
  const path = level.projectPath
  return {
    overview: () => c.overview(path),
    read: (ref) => c.read(path, ref),
    preview: (edit) => c.preview(path, edit),
    apply: (edit, baseHashes) => c.apply(path, edit, baseHashes),
    watch: (on) => c.watch(on ? path : null)
  }
}

// ── Agentes de un nivel ──

interface AgentLike {
  machineId: string
  record: { projectPath: string }
}

/**
 * Los agentes que dependen de un nivel: los de ese repo, los de los repos de ese space o todos los de la máquina (a
 * quién ofrecer reiniciar tras guardar).
 */
export function agentsAtLevel<T extends AgentLike>(
  agents: readonly T[],
  machineId: string,
  level: ConfigLevel,
  spaces: readonly SpaceLike[],
  windows: boolean
): T[] {
  return agents.filter((agent) => {
    if (agent.machineId !== machineId) return false
    switch (level.kind) {
      case 'machine':
        return true
      case 'space':
        return repoSpace(spaces, agent.record.projectPath, windows)?.id === level.spaceId
      case 'repo':
        return samePath(agent.record.projectPath, level.projectPath, windows)
    }
  })
}
