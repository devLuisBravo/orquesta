// Raíces de docs de esta máquina (`docs/rediseno/05-documentacion.md` §D1): la carpeta de cada nivel sale siempre de
// aquí, nunca del renderer. Repo y space: relativa a su dueño (`docs/` por defecto). Equipo: absoluta, elegida por el
// usuario y fuera de las zonas de credenciales (`isFolderExcluded` de `fsBrowse`). Assist: `<userData>/assist/notas`.

import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { levelKey } from '@shared/cascade'
import type { ConfigLevel } from '@shared/cascade'
import { DOC_NO_FOLDER_MESSAGE, DOCS_DEFAULT_DIR, docsLevelKey } from '@shared/docs'
import type { DocsLevel, DocsLevelSettings, DocsRootInfo } from '@shared/docs'
import type { Project, Space } from '@shared/types'
import { joinInside } from '../config/paths'
import { NO_SPACE_MESSAGE, NOT_A_REPO_MESSAGE } from '../config/levels'
import { isFolderExcluded } from '../host/fsBrowse'
import type { FolderRules } from '../host/fsBrowse'
import { findRegisteredRepoSpace, scanRepos } from '../spaces/scanRepos'

export const MACHINE_DOCS_EXCLUDED_MESSAGE =
  'Esa carpeta no se puede usar para docs (datos de Orquesta, de las cuentas o del sistema).'

/** Las notas de Assist, si existe (doc 04 §5.3). */
export function assistNotesDir(userDataDir: string): string {
  return join(userDataDir, 'assist', 'notas')
}

export interface DocsRootsDeps {
  userDataDir: string
  getSpaces(): Space[]
  getDocsLevel(level: ConfigLevel): DocsLevelSettings
  /** Reglas de las carpetas que nunca se usan (las del explorador de carpetas). */
  folderRules(): FolderRules
  /** Repos de un space (por defecto, `scanRepos`). */
  scan?(space: Space): Promise<Project[]>
}

/** Una raíz resuelta: carpeta absoluta (null = sin carpeta) y lo que no se lista dentro. */
export interface ResolvedDocsRoot {
  level: DocsLevel
  key: string
  /** Carpeta del dueño (repo, space) o null (equipo, Assist). */
  owner: string | null
  dir: string | null
  /** Carpetas dentro de la raíz que no se listan ni se vigilan (los repos de un space con `.`). */
  skip: string[]
  settings: DocsLevelSettings
}

async function isDirectory(path: string): Promise<boolean> {
  const st = await fs.stat(path).catch(() => null)
  return st?.isDirectory() ?? false
}

/** Carpeta de docs dentro del dueño: `.` es el propio dueño. Lanza si sale de él. */
export function ownDocsDir(owner: string, dir: string | null): string {
  const rel = dir ?? DOCS_DEFAULT_DIR
  return rel === '.' ? owner : joinInside(owner, rel)
}

/** Etiqueta de la carpeta relativa (`docs/`, `.` → `./`). */
function relLabel(dir: string | null): string {
  const rel = dir ?? DOCS_DEFAULT_DIR
  return rel === '.' ? './' : `${rel.replace(/\/+$/, '')}/`
}

export class DocsRoots {
  constructor(private readonly deps: DocsRootsDeps) {}

  private scan(space: Space): Promise<Project[]> {
    return this.deps.scan ? this.deps.scan(space) : scanRepos(space)
  }

  private requireSpace(spaceId: string): Space {
    const space = this.deps.getSpaces().find((s) => s.id === spaceId)
    if (!space) throw new Error(NO_SPACE_MESSAGE)
    return space
  }

  /** ¿Se puede usar esa carpeta absoluta como docs del equipo? */
  machineDirAllowed(dir: string): boolean {
    return !isFolderExcluded(resolve(dir), this.deps.folderRules())
  }

  /** El nivel con la ruta canónica del repo (la de `orquesta.json`). Lanza si no existe. */
  async canonical(level: DocsLevel): Promise<DocsLevel> {
    switch (level.kind) {
      case 'assist':
      case 'machine':
        return { kind: level.kind }
      case 'space':
        return { kind: 'space', spaceId: this.requireSpace(level.spaceId).id }
      case 'repo': {
        const found = await findRegisteredRepoSpace(level.projectPath, this.deps.getSpaces())
        if (!found) throw new Error(NOT_A_REPO_MESSAGE)
        return { kind: 'repo', projectPath: found.repo }
      }
    }
  }

  /** La raíz de un nivel. La carpeta puede no existir todavía (`exists` lo dice en `list`). */
  async resolve(level: DocsLevel): Promise<ResolvedDocsRoot> {
    const canonical = await this.canonical(level)
    const key = docsLevelKey(canonical)
    switch (canonical.kind) {
      case 'assist':
        return { level: canonical, key, owner: null, dir: assistNotesDir(this.deps.userDataDir), skip: [], settings: noSettings() }
      case 'machine': {
        const settings = this.deps.getDocsLevel(canonical)
        const dir = settings.dir !== null && this.machineDirAllowed(settings.dir) ? resolve(settings.dir) : null
        return { level: canonical, key, owner: null, dir, skip: [], settings }
      }
      case 'space': {
        const space = this.requireSpace(canonical.spaceId)
        const owner = resolve(space.path)
        const settings = this.deps.getDocsLevel(canonical)
        const dir = ownDocsDir(owner, settings.dir)
        // La carpeta entera del space: sus repos son su propio nivel y no se listan aquí.
        const skip = dir === owner ? (await this.scan(space)).map((p) => resolve(p.path)).filter((p) => p !== owner) : []
        return { level: canonical, key, owner, dir, skip, settings }
      }
      case 'repo': {
        const owner = canonical.projectPath
        const settings = this.deps.getDocsLevel(canonical)
        return { level: canonical, key, owner, dir: ownDocsDir(owner, settings.dir), skip: [], settings }
      }
    }
  }

  /** La raíz con carpeta (lanza si no tiene, p. ej. el equipo sin elegir). */
  async require(level: DocsLevel): Promise<ResolvedDocsRoot & { dir: string }> {
    const root = await this.resolve(level)
    if (root.dir === null) throw new Error(DOC_NO_FOLDER_MESSAGE)
    return root as ResolvedDocsRoot & { dir: string }
  }

  private async info(root: ResolvedDocsRoot, name: string, spaceId: string | null): Promise<DocsRootInfo> {
    const exists = root.dir !== null && (await isDirectory(root.dir))
    const hasObsidian = exists && root.dir !== null && (await isDirectory(join(root.dir, '.obsidian')))
    const dirLabel =
      root.level.kind === 'machine' ? root.dir : root.level.kind === 'assist' ? root.dir : relLabel(root.settings.dir)
    return { level: root.level, key: root.key, name, spaceId, dirLabel, exists, hasObsidian, settings: { ...root.settings } }
  }

  /**
   * Todas las raíces de esta máquina: el equipo (con o sin carpeta), Assist (si existe), y cada space con sus repos.
   * Un space cuya carpeta ya no existe sale sin repos.
   */
  async list(): Promise<DocsRootInfo[]> {
    const out: DocsRootInfo[] = []
    out.push(await this.info(await this.resolve({ kind: 'machine' }), 'Este equipo', null))
    const assist = await this.resolve({ kind: 'assist' })
    if (assist.dir !== null && (await isDirectory(assist.dir))) out.push(await this.info(assist, 'Assist', null))
    for (const space of this.deps.getSpaces()) {
      try {
        out.push(await this.info(await this.resolve({ kind: 'space', spaceId: space.id }), space.name, null))
      } catch {
        continue
      }
      const repos = await this.scan(space).catch(() => [] as Project[])
      for (const repo of repos) {
        const level: ConfigLevel = { kind: 'repo', projectPath: repo.path }
        try {
          const owner = resolve(repo.path)
          const settings = this.deps.getDocsLevel(level)
          const root: ResolvedDocsRoot = {
            level: { kind: 'repo', projectPath: repo.path },
            key: levelKey(level),
            owner,
            dir: ownDocsDir(owner, settings.dir),
            skip: [],
            settings
          }
          out.push(await this.info(root, repo.name, space.id))
        } catch {
          // Una carpeta guardada que ya no vale: el repo sale sin docs.
        }
      }
    }
    return out
  }
}

function noSettings(): DocsLevelSettings {
  return { dir: null, tellAgents: false, grantAccess: false }
}
