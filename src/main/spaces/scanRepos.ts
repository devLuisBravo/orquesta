// Repos de un space: subcarpetas de primer nivel con `.git` (carpeta o archivo) y la raíz si es repo.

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

export async function scanRepos(space: Pick<Space, 'id' | 'path'>): Promise<Project[]> {
  const root = resolve(space.path)
  const projects: Project[] = []

  if (await isGitRepo(root)) {
    projects.push({ path: root, name: basename(root) || root, spaceId: space.id, isSpaceRoot: true })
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
    projects.push({ path, name: basename(path), spaceId: space.id, isSpaceRoot: false })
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
 * Si `projectPath` es un repo de alguno de los spaces (la raíz o una subcarpeta de primer nivel
 * no ignorada), devuelve la ruta canónica (como la da `scanRepos`). Si no, null.
 */
export async function findRegisteredRepo(projectPath: string, spaces: Space[]): Promise<string | null> {
  const target = resolve(projectPath)
  for (const space of spaces) {
    const root = resolve(space.path)
    if (samePath(target, root)) {
      if (await isGitRepo(root)) return root
      continue
    }
    if (samePath(dirname(target), root) && !isIgnoredName(basename(target))) {
      const canonical = join(root, basename(target))
      if (await isGitRepo(canonical)) return canonical
    }
  }
  return null
}
