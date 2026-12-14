// Qué entra en una copia, decidido en Node antes de que git lea nada: fuera los repos anidados, las carpetas que se
// regeneran, los nombres de secretos, Git LFS, lo grande, lo que no cabe y lo que lleva un secreto por dentro.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { BACKUP_LIMITS, findSecret, isSecretFileName, looksLikeText } from '@shared/backup'
import type { BackupExcluded } from '@shared/backup'
import { isRegenerable } from '../agents/worktreeStatus'
import type { BackupGitRun } from './git'
import { splitZ } from './git'

export interface FilterInput {
  dir: string
  /** Con seguimiento y distintos de la base (preparados o no, también los borrados). */
  changed: readonly string[]
  /** Nuevos sin seguimiento y no ignorados. */
  untracked: readonly string[]
  git: BackupGitRun
  limits?: Partial<typeof BACKUP_LIMITS>
}

export interface FilterResult {
  /** Rutas que van al índice temporal (existentes: se añaden; borradas: se quitan). */
  include: string[]
  excluded: BackupExcluded[]
}

interface Candidate {
  path: string
  size: number | null
  untracked: boolean
  /** Enlace simbólico: va tal cual (su destino) y no se lee por dentro. */
  link?: boolean
  /** Carpeta (un submódulo): se queda como en la base. */
  dir?: boolean
}

/** Las rutas que llevan `filter=lfs` (`git check-attr`): en v1 no se copian. */
async function lfsPaths(git: BackupGitRun, dir: string, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const result = await git(['check-attr', '-z', '--stdin', 'filter'], { cwd: dir, input: `${paths.join('\0')}\0` })
  const out = new Set<string>()
  if (result.code !== 0) return out
  const parts = splitZ(result.stdout)
  for (let i = 0; i + 2 < parts.length; i += 3) {
    if (parts[i + 2] === 'lfs') out.add(parts[i]!)
  }
  return out
}

/** Lee un archivo pequeño de texto y busca secretos; null si no hay o no es texto. */
async function contentSecret(file: string, size: number, scanBytes: number): Promise<string | null> {
  if (size > scanBytes) return null
  let bytes: Buffer
  try {
    bytes = await fs.readFile(file)
  } catch {
    return null
  }
  if (!looksLikeText(bytes)) return null
  return findSecret(bytes.toString('utf8'))
}

export async function filterCandidates(input: FilterInput): Promise<FilterResult> {
  const limits = { ...BACKUP_LIMITS, ...input.limits }
  const excluded: BackupExcluded[] = []
  const seen = new Set<string>()
  const candidates: Candidate[] = []
  const add = (path: string, untracked: boolean): void => {
    // Repos anidados y worktrees sin ignorar salen como `carpeta/`: no se copian (cada worktree va aparte).
    if (path.endsWith('/') || seen.has(path) || isRegenerable(path)) return
    seen.add(path)
    if (isSecretFileName(path)) {
      excluded.push({ path, reason: 'secret-name' })
      return
    }
    candidates.push({ path, size: null, untracked })
  }
  input.changed.forEach((p) => add(p, false))
  input.untracked.forEach((p) => add(p, true))

  // Tamaño de cada uno; los que no existen son borrados (se quitan del índice). Las carpetas (submódulos), fuera.
  const existing: Candidate[] = []
  const deleted: string[] = []
  await Promise.all(
    candidates.map(async (c) => {
      try {
        const stat = await fs.lstat(join(input.dir, c.path))
        if (stat.isDirectory()) {
          c.dir = true
          return
        }
        c.size = stat.size
        c.link = stat.isSymbolicLink()
      } catch {
        c.size = null
      }
    })
  )
  for (const c of candidates) {
    if (c.dir) continue
    if (c.size === null) {
      if (!c.untracked) deleted.push(c.path)
      continue
    }
    if (c.size > limits.fileBytes) {
      excluded.push({ path: c.path, reason: 'size' })
      continue
    }
    existing.push(c)
  }

  const lfs = await lfsPaths(input.git, input.dir, existing.map((c) => c.path))
  const scanned: Candidate[] = []
  const secrets = await Promise.all(existing.map((c) => (lfs.has(c.path) || c.link ? null : contentSecret(join(input.dir, c.path), c.size ?? 0, limits.scanBytes))))
  existing.forEach((c, i) => {
    if (lfs.has(c.path)) excluded.push({ path: c.path, reason: 'lfs' })
    else if (secrets[i]) excluded.push({ path: c.path, reason: 'secret-content' })
    else scanned.push(c)
  })

  // Demasiados archivos nuevos: ¿falta un .gitignore? Entran los primeros por orden.
  const untracked = scanned.filter((c) => c.untracked).sort((a, b) => (a.path < b.path ? -1 : 1))
  const tooMany = new Set(untracked.slice(limits.newFiles).map((c) => c.path))
  const kept = scanned.filter((c) => {
    if (!tooMany.has(c.path)) return true
    excluded.push({ path: c.path, reason: 'too-many' })
    return false
  })

  // Presupuesto: fuera los más grandes hasta que quepa.
  let total = kept.reduce((sum, c) => sum + (c.size ?? 0), 0)
  const bySize = [...kept].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
  const overBudget = new Set<string>()
  for (const c of bySize) {
    if (total <= limits.copyBytes) break
    overBudget.add(c.path)
    total -= c.size ?? 0
    excluded.push({ path: c.path, reason: 'budget' })
  }

  const include = [...kept.filter((c) => !overBudget.has(c.path)).map((c) => c.path), ...deleted].sort()
  excluded.sort((a, b) => (a.path < b.path ? -1 : 1))
  return { include, excluded }
}
