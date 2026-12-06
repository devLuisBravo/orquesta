// Repos de un space: subcarpetas de primer nivel con `.git` (carpeta o archivo), la raíz si es repo
// y los externos añadidos a mano (`Space.extraProjects`).

import { promises as fs } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { Project, Space } from '@shared/types'

const IGNORED = new Set(['node_modules'])

async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch {
    return false
  }
}

/** `.git` como carpeta (repo normal) o archivo (worktree o submódulo). */
export function isGitRepo(dir: string): Promise<boolean> {
  return exists(join(dir, '.git'))
}

function isIgnoredName(name: string): boolean {
  return name.startsWith('.') || IGNORED.has(name.toLowerCase())
}

/** `path` está donde `scanRepos` busca repos: la raíz del space o una subcarpeta de primer nivel no ignorada. */
export function isScanLocation(spaceRoot: string, path: string): boolean {
  const root = resolve(spaceRoot)
  const target = resolve(path)
  if (samePath(target, root)) return true
  return samePath(dirname(target), root) && !isIgnoredName(basename(target))
}

export async function scanRepos(space: Pick<Space, 'id' | 'path' | 'extraProjects'>): Promise<Project[]> {
  const root = resolve(space.path)
  const projects: Project[] = []

  if (await isGitRepo(root)) {
    projects.push({ path: root, name: basename(root) || root, spaceId: space.id, isSpaceRoot: true, isExternal: false })
  }

  let entries
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch {
    throw new Error(`No se puede leer la carpeta del space: ${root}`)
  }

  const children = await Promise.all(
    entries
      .filter((e) => !isIgnoredName(e.name) && (e.isDirectory() || e.isSymbolicLink()))
      .map(async (e) => {
        const path = join(root, e.name)
        return (await isGitRepo(path)) ? path : null
      })
  )

  const found = children
    .filter((p): p is string => p !== null)
    .sort((a, b) => basename(a).localeCompare(basename(b), 'es', { sensitivity: 'base' }))
  for (const path of found) {
    projects.push({ path, name: basename(path), spaceId: space.id, isSpaceRoot: false, isExternal: false })
  }

  // Externos: los que siguen existiendo y siendo repo, sin repetir los ya encontrados.
  const extras = await Promise.all(
    (space.extraProjects ?? []).map(async (p) => {
      const path = resolve(p)
      return (await isGitRepo(path)) ? path : null
    })
  )
  const external: string[] = []
  for (const path of extras) {
    if (path === null) continue
    if (projects.some((p) => samePath(p.path, path)) || external.some((e) => samePath(e, path))) continue
    external.push(path)
  }
  external.sort((a, b) => basename(a).localeCompare(basename(b), 'es', { sensitivity: 'base' }))
  for (const path of external) {
    projects.push({ path, name: basename(path) || path, spaceId: space.id, isSpaceRoot: false, isExternal: true })
  }
  return projects
}

/** Compara rutas como lo hace el sistema de archivos (sin mayúsculas en Windows y macOS). */
export function normalizePath(path: string, platform: NodeJS.Platform = process.platform): string {
  const p = resolve(path).replace(/[\\/]+$/, '')
  return platform === 'linux' ? p : p.toLowerCase()
}

export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return normalizePath(a, platform) === normalizePath(b, platform)
}

/**
 * Si `projectPath` es un repo de alguno de los spaces (la raíz, una subcarpeta de primer nivel
 * no ignorada o uno de sus `extraProjects`), devuelve la ruta canónica (como la da `scanRepos`) y el primer
 * space que lo contiene. Si no, null. Es la única puerta por la que una ruta del renderer llega a usarse en main.
 */
export async function findRegisteredRepoSpace(
  projectPath: string,
  spaces: Space[]
): Promise<{ repo: string; spaceId: string } | null> {
  const target = resolve(projectPath)
  for (const space of spaces) {
    const root = resolve(space.path)
    if (samePath(target, root)) {
      if (await isGitRepo(root)) return { repo: root, spaceId: space.id }
    } else if (samePath(dirname(target), root) && !isIgnoredName(basename(target))) {
      const canonical = join(root, basename(target))
      if (await isGitRepo(canonical)) return { repo: canonical, spaceId: space.id }
    }
    // Solo coincidencia exacta con una ruta guardada (elegida en el diálogo de main): nada de subcarpetas.
    for (const extra of space.extraProjects ?? []) {
      if (!samePath(target, extra)) continue
      const canonical = resolve(extra)
      if (await isGitRepo(canonical)) return { repo: canonical, spaceId: space.id }
    }
  }
  return null
}

/** Como `findRegisteredRepoSpace`, solo la ruta canónica. */
export async function findRegisteredRepo(projectPath: string, spaces: Space[]): Promise<string | null> {
  return (await findRegisteredRepoSpace(projectPath, spaces))?.repo ?? null
}
