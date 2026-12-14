// Ajustes por nivel (`@shared/cascade`): de `ConfigLevel` a su raíz real y, con ella, resumen, lectura, vista previa,
// escritura y vigilancia (`config:level-*`). El renderer manda el nivel (el id del space o la ruta del repo) y la
// carpeta sale de aquí, nunca de él:
// - equipo: `<userData>/cascade/equipo/` (se crea vacía la primera vez que se usa);
// - space: su carpeta, de `orquesta.json`;
// - repo: la ruta canónica de `findRegisteredRepoSpace`, como en `config:*`.
// Lo que existe en cada nivel (`LEVEL_CLAUDE_MD_FILES` y `LEVEL_SETTINGS_SCOPES`, con `levelRefError` y
// `levelEditError`) lo aplica `ConfigService` con el nivel de la raíz.

import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { MACHINE_LEVEL } from '@shared/cascade'
import type { ConfigLevel, LevelConfigOverview } from '@shared/cascade'
import type { ConfigEdit, ConfigFileRef, ConfigFileSnapshot, ConfigPreview } from '@shared/config'
import type { Space } from '@shared/types'
import { findRegisteredRepoSpace, scanRepos } from '../spaces/scanRepos'
import type { ConfigService } from './configService'
import type { ConfigWatcher } from './configWatcher'
import { configRelPath, repoConfigRoot } from './paths'
import type { ConfigRoot } from './paths'

/** Carpeta del equipo dentro de la de datos del anfitrión, con el formato real de Claude Code. */
export const MACHINE_CONFIG_SUBDIR = ['cascade', 'equipo'] as const

export function machineConfigDir(userDataDir: string): string {
  return join(userDataDir, ...MACHINE_CONFIG_SUBDIR)
}

export const NOT_A_REPO_MESSAGE = 'Esa carpeta no es un repo de ninguno de tus spaces.'
export const NO_SPACE_MESSAGE = 'Ese space no existe.'
export const SPACE_FOLDER_MISSING_MESSAGE = 'La carpeta de ese space ya no existe.'

/**
 * Aviso al guardar el CLAUDE.md de un space: con `claude` lanzado a mano (la opción por defecto de Claude Code), un
 * CLAUDE.md por encima hace que el repo deje de leer su AGENTS.md. Los agentes de Orquesta lo leen siempre (su
 * `--settings` lleva `AGENTS_MD_SETTINGS`); a mano, lo arregla un CLAUDE.md con `@AGENTS.md` en el repo.
 */
export function agentsMdWarning(repoNames: readonly string[]): string {
  const list = repoNames.join(', ')
  const fix = 'Los agentes de Orquesta sí lo leen; para claude a mano, añade en el repo un CLAUDE.md con @AGENTS.md.'
  return repoNames.length === 1
    ? `Con claude lanzado a mano, ${list} dejará de leer su AGENTS.md por este CLAUDE.md. ${fix}`
    : `Con claude lanzado a mano, ${list} dejarán de leer su AGENTS.md por este CLAUDE.md. ${fix}`
}

const SPACE_CLAUDE_MD = configRelPath({ kind: 'claudeMd', file: 'CLAUDE.md' })

export interface ConfigLevelsDeps {
  /** Carpeta de datos del anfitrión (absoluta): la del equipo va dentro (`machineConfigDir`). */
  userDataDir: string
  /** Los spaces de `orquesta.json` (`store.getSpaces()`): de aquí sale la carpeta de cada space. */
  getSpaces(): Space[]
  config: ConfigService
  watcher: ConfigWatcher
}

async function isDirectory(path: string): Promise<boolean> {
  const st = await fs.stat(path).catch(() => null)
  return st?.isDirectory() ?? false
}

async function fileExists(path: string): Promise<boolean> {
  return fs.lstat(path).then(
    () => true,
    () => false
  )
}

export class ConfigLevels {
  constructor(private readonly deps: ConfigLevelsDeps) {}

  /** Carpeta del equipo (puede no existir todavía: `root` la crea). */
  get machineDir(): string {
    return machineConfigDir(this.deps.userDataDir)
  }

  private requireSpace(spaceId: string): Space {
    const space = this.deps.getSpaces().find((s) => s.id === spaceId)
    if (!space) throw new Error(NO_SPACE_MESSAGE)
    return space
  }

  /**
   * El nivel tal como se guarda (`levelKey`): el repo, con su ruta canónica. Lanza si el space no existe o el repo no
   * es de ninguno. No mira las carpetas del equipo ni del space (para las claves de `orquesta.json`).
   */
  async canonical(level: ConfigLevel): Promise<ConfigLevel> {
    switch (level.kind) {
      case 'machine':
        return { ...MACHINE_LEVEL }
      case 'space':
        return { kind: 'space', spaceId: this.requireSpace(level.spaceId).id }
      case 'repo':
        return repoConfigRoot((await this.requireRepo(level.projectPath)).repo).level
    }
  }

  private async requireRepo(projectPath: string): Promise<{ repo: string; spaceId: string }> {
    const found = await findRegisteredRepoSpace(projectPath, this.deps.getSpaces())
    if (!found) throw new Error(NOT_A_REPO_MESSAGE)
    return found
  }

  private async machineRoot(): Promise<ConfigRoot> {
    const dir = this.machineDir
    await fs.mkdir(dir, { recursive: true })
    return { dir, level: { ...MACHINE_LEVEL } }
  }

  private async spaceRoot(spaceId: string): Promise<ConfigRoot> {
    const space = this.requireSpace(spaceId)
    const dir = resolve(space.path)
    if (!(await isDirectory(dir))) throw new Error(SPACE_FOLDER_MISSING_MESSAGE)
    return { dir, level: { kind: 'space', spaceId: space.id } }
  }

  /** La raíz de un nivel: su carpeta real y el nivel canónico. Lanza si no existe (en el equipo, la crea). */
  async root(level: ConfigLevel): Promise<ConfigRoot> {
    switch (level.kind) {
      case 'machine':
        return this.machineRoot()
      case 'space':
        return this.spaceRoot(level.spaceId)
      case 'repo':
        return repoConfigRoot((await this.requireRepo(level.projectPath)).repo)
    }
  }

  /**
   * El nivel y los de encima, de arriba abajo: equipo, space (el primero que contiene el repo, como la cuenta) y repo.
   * Lanza si el nivel pedido no existe; un space de encima cuya carpeta ya no existe se omite. Si la carpeta del space
   * es también el repo, las dos raíces tienen el mismo `dir`.
   */
  async chain(level: ConfigLevel): Promise<ConfigRoot[]> {
    switch (level.kind) {
      case 'machine':
        return [await this.machineRoot()]
      case 'space': {
        const space = await this.spaceRoot(level.spaceId)
        return [await this.machineRoot(), space]
      }
      case 'repo': {
        const found = await this.requireRepo(level.projectPath)
        const space = await this.spaceRoot(found.spaceId).catch(() => null)
        return [await this.machineRoot(), ...(space ? [space] : []), repoConfigRoot(found.repo)]
      }
    }
  }

  // ── Canales `config:level-*` ──

  /** `config:level-overview`. */
  async overview(level: ConfigLevel): Promise<LevelConfigOverview> {
    const root = await this.root(level)
    return { level: root.level, ...(await this.deps.config.overviewAt(root)) }
  }

  /** `config:level-read`. */
  async read(level: ConfigLevel, ref: ConfigFileRef): Promise<ConfigFileSnapshot> {
    return this.deps.config.readAt(await this.root(level), ref)
  }

  /** `config:level-preview`. En un space, al tocar su CLAUDE.md, avisa de los repos que dejan de leer su AGENTS.md. */
  async preview(level: ConfigLevel, edit: ConfigEdit): Promise<ConfigPreview> {
    const root = await this.root(level)
    const preview = await this.deps.config.previewAt(root, edit)
    if (root.level.kind === 'space' && preview.changes.some((c) => c.relPath === SPACE_CLAUDE_MD && c.action !== 'delete')) {
      const names = await this.reposHidingAgentsMd(root.level.spaceId)
      if (names.length > 0) preview.warnings.push(agentsMdWarning(names))
    }
    return preview
  }

  /** `config:level-apply`. */
  async apply(level: ConfigLevel, edit: ConfigEdit, baseHashes: Record<string, string | null>): Promise<LevelConfigOverview> {
    const root = await this.root(level)
    return { level: root.level, ...(await this.deps.config.applyAt(root, edit, baseHashes)) }
  }

  /**
   * `config:level-watch`: el nivel y los de encima (`chain`), con el vigilante que comparte `config:watch`; null =
   * nada. Los cambios salen por `config:changed` con su `level` (y `projectPath: ''` fuera del repo).
   */
  watch(level: ConfigLevel | null): Promise<void> {
    return this.deps.watcher.watchRoots(level === null ? null : this.chain(level))
  }

  /**
   * Repos dentro de la carpeta del space (no la raíz ni los externos, que no leen su CLAUDE.md) con AGENTS.md y sin
   * CLAUDE.md propio: con un CLAUDE.md por encima, `claude` a mano deja de leer su AGENTS.md.
   */
  private async reposHidingAgentsMd(spaceId: string): Promise<string[]> {
    try {
      const projects = await scanRepos(this.requireSpace(spaceId))
      const names: string[] = []
      for (const project of projects) {
        if (project.isSpaceRoot || project.isExternal) continue
        if (!(await fileExists(join(project.path, 'AGENTS.md')))) continue
        if (await fileExists(join(project.path, 'CLAUDE.md'))) continue
        if (await fileExists(join(project.path, '.claude', 'CLAUDE.md'))) continue
        names.push(project.name)
      }
      return names
    } catch (error) {
      console.warn('[config] No se pudieron revisar los repos del space:', error)
      return []
    }
  }
}
