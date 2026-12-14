// Instantánea de un objetivo (la carpeta del repo o un worktree) sin tocar nada del usuario
// (`docs/plan-copia-continua.md` §2.1):
// 1. Huella: `git status --porcelain=v2` (con `GIT_OPTIONAL_LOCKS=0`, sin reescribir el índice) y el tamaño y la fecha de
//    cada ruta. Igual que la última: nada más (un solo proceso git).
// 2. Listas: lo que difiere de la base (`diff --name-only`) y lo nuevo no ignorado (`ls-files --others
//    --exclude-standard`).
// 3. Filtro en Node (`filters.ts`).
// 4. Índice temporal (`GIT_INDEX_FILE`): `read-tree <base>`, `update-index --add --remove -z --stdin` y `write-tree`.
// 5. Commit suelto (`commit-tree`, sin hooks ni firma) si el árbol o la base cambiaron.
// Lo único que escribe son objetos sueltos en `.git/objects`, sin ninguna ref que los apunte.
//
// Modo aplanado (§2.3): si algún commit sin subir lleva un posible secreto (por nombre o por contenido), la copia cuelga
// del último commit que ya está en el remoto, con el árbol filtrado.

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { BACKUP_LIMITS, detachedLabel, findSecret, isSecretFileName } from '@shared/backup'
import type { BackupExcluded } from '@shared/backup'
import { filterCandidates } from './filters'
import type { BackupGitRun } from './git'
import { gitOk, splitZ } from './git'

/** Una carpeta que se copia: la del repo o un worktree. */
export interface BackupTarget {
  /** Carpeta de trabajo (absoluta). */
  dir: string
  /** Rama, o `-detached-<carpeta>` con HEAD suelto. */
  label: string
  /** Rama (sin `refs/heads/`); null con HEAD suelto. */
  branch: string | null
  worktree: boolean
}

/** Lo que se recuerda de la última copia subida de un objetivo. */
export interface SnapshotPrevious {
  fingerprint: string
  /** null: aún no se subió ninguna (solo se conoce la huella). */
  tree: string | null
  base: string | null
}

/** Decisión sobre los commits sin subir, por HEAD (se recalcula solo si cambia). */
export interface HistoryCheck {
  head: string
  flatten: boolean
  /** El último commit que ya está en el remoto (la base aplanada); null si no hay ninguno. */
  boundary: string | null
}

export interface SnapshotOptions {
  target: BackupTarget
  /** Índice temporal (absoluto, en la carpeta de datos). Se borra al terminar. */
  indexFile: string
  /** Remoto cuyos `refs/remotes/<remoto>/*` cuentan como «ya subido». null: ninguno. */
  remoteName: string | null
  previous?: SnapshotPrevious | null
  history?: HistoryCheck | null
  machineName: string
  now?: Date
  limits?: Partial<typeof BACKUP_LIMITS>
}

export type SnapshotResult =
  | { kind: 'unchanged'; fingerprint: string }
  | {
      kind: 'same-tree'
      fingerprint: string
      tree: string
      base: string | null
      history: HistoryCheck | null
    }
  | {
      kind: 'commit'
      fingerprint: string
      tree: string
      base: string | null
      commit: string
      head: string | null
      files: number
      excluded: BackupExcluded[]
      flattened: boolean
      history: HistoryCheck | null
    }

interface StatusInfo {
  head: string | null
  branchName: string | null
  paths: string[]
  raw: string
}

/** `git status --porcelain=v2 -z --branch`: HEAD, rama y las rutas de cada entrada. */
export function parseStatusV2(text: string): StatusInfo {
  const parts = text.split('\0')
  let head: string | null = null
  let branchName: string | null = null
  const paths: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]!
    if (line === '') continue
    if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length)
      head = oid === '(initial)' ? null : oid
    } else if (line.startsWith('# branch.head ')) {
      const name = line.slice('# branch.head '.length)
      branchName = name === '(detached)' ? null : name
    } else if (line.startsWith('1 ')) {
      paths.push(afterFields(line, 8))
    } else if (line.startsWith('2 ')) {
      paths.push(afterFields(line, 9))
      // La ruta de origen va en la entrada siguiente.
      const orig = parts[i + 1]
      if (orig) paths.push(orig)
      i++
    } else if (line.startsWith('u ')) {
      paths.push(afterFields(line, 10))
    } else if (line.startsWith('? ') || line.startsWith('! ')) {
      paths.push(line.slice(2))
    }
  }
  return { head, branchName, paths, raw: text }
}

function afterFields(line: string, fields: number): string {
  let index = 0
  for (let n = 0; n < fields; n++) {
    index = line.indexOf(' ', index) + 1
    if (index === 0) return ''
  }
  return line.slice(index)
}

/** Huella: el status entero y, por ruta, tamaño y fecha (un archivo tocado otra vez cambia la huella). */
export async function fingerprintOf(dir: string, status: StatusInfo): Promise<string> {
  const hash = createHash('sha1')
  hash.update(status.raw)
  const stats = await Promise.all(
    [...new Set(status.paths)].sort().map(async (path) => {
      try {
        const s = await fs.lstat(join(dir, path))
        return `${path}\0${s.size}\0${Math.trunc(s.mtimeMs)}`
      } catch {
        return `${path}\0-`
      }
    })
  )
  for (const line of stats) hash.update(`\n${line}`)
  return hash.digest('hex')
}

export async function readStatus(git: BackupGitRun, dir: string): Promise<StatusInfo> {
  const out = await gitOk(git, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { cwd: dir })
  return parseStatusV2(out)
}

/** Etiqueta de un objetivo: la rama o `-detached-<carpeta>`. */
export function targetLabel(branch: string | null, dir: string): string {
  return branch ?? detachedLabel(basename(dir))
}

/** Identidad de los commits de la copia: la del repo (`git var`) o `Orquesta <orquesta@invalid>`. */
async function identityEnv(git: BackupGitRun, dir: string): Promise<Record<string, string>> {
  let name = 'Orquesta'
  let email = 'orquesta@invalid'
  const result = await git(['var', 'GIT_COMMITTER_IDENT'], { cwd: dir }).catch(() => null)
  const m = result?.code === 0 ? /^(.*?) <([^>]*)>/.exec(result.stdout.trim()) : null
  if (m && m[1]!.trim() && m[2]!.trim()) {
    name = m[1]!.trim()
    email = m[2]!.trim()
  }
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email }
}

/**
 * ¿Hay que aplanar? Mira los commits de HEAD que no están en `refs/remotes/<remoto>/*` (hasta 500): sus nombres y lo
 * que añaden. Con más de 500, o si la salida no cabe, se aplana por si acaso.
 */
export async function checkHistory(
  git: BackupGitRun,
  dir: string,
  head: string,
  remoteName: string | null,
  limits: typeof BACKUP_LIMITS
): Promise<HistoryCheck> {
  const not = remoteName ? ['--not', `--remotes=${remoteName}`] : []
  const count = Number((await gitOk(git, ['rev-list', '--count', head, ...not], { cwd: dir })).trim())
  if (!Number.isFinite(count) || count === 0) return { head, flatten: false, boundary: head }
  const boundary = await lastPushed(git, dir, head, remoteName)
  if (count > limits.unpushedCommits) return { head, flatten: true, boundary }
  const range = [head, ...not]
  const names = splitZ(
    await gitOk(git, ['log', '--format=', '--name-only', '-z', '--no-renames', `-n${limits.unpushedCommits}`, ...range], { cwd: dir })
  )
  if (names.some((p) => isSecretFileName(p))) return { head, flatten: true, boundary }
  const patch = await git(
    ['log', '--format=', '-p', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', `-n${limits.unpushedCommits}`, ...range],
    { cwd: dir, maxOutput: 64 * 1024 * 1024 }
  )
  if (patch.code !== 0 || patch.truncated) return { head, flatten: true, boundary }
  const added = patch.stdout
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .join('\n')
  return { head, flatten: findSecret(added) !== null, boundary }
}

/** El commit más reciente de HEAD que ya está en el remoto (`rev-list --boundary`); null si ninguno. */
async function lastPushed(git: BackupGitRun, dir: string, head: string, remoteName: string | null): Promise<string | null> {
  if (!remoteName) return null
  const out = await gitOk(git, ['rev-list', '--boundary', '--topo-order', head, '--not', `--remotes=${remoteName}`], { cwd: dir })
  const line = out.split('\n').find((l) => l.startsWith('-'))
  return line ? line.slice(1).trim() : null
}

function sanitizeLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\r\n\x00-\x1f]+/g, ' ').slice(0, 200)
}

export function snapshotMessage(fields: {
  label: string
  machineName: string
  head: string | null
  files: number
  excluded: number
  flattened: boolean
}): string {
  return [
    `orquesta: copia de ${sanitizeLine(fields.label)}`,
    '',
    `Orquesta-Machine: ${sanitizeLine(fields.machineName)}`,
    `Orquesta-Branch: ${sanitizeLine(fields.label)}`,
    `Orquesta-Head: ${fields.head ?? 'ninguno'}`,
    `Orquesta-Files: ${fields.files}`,
    `Orquesta-Excluded: ${fields.excluded}`,
    ...(fields.flattened ? ['Orquesta-Flattened: true'] : []),
    ''
  ].join('\n')
}

/**
 * La instantánea de un objetivo. Nunca toca la rama, el índice, el stash ni la carpeta: solo escribe objetos sueltos
 * y el índice temporal (que borra al terminar).
 */
export async function takeSnapshot(git: BackupGitRun, options: SnapshotOptions): Promise<SnapshotResult> {
  const limits = { ...BACKUP_LIMITS, ...options.limits }
  const { dir } = options.target
  const status = await readStatus(git, dir)
  const fingerprint = await fingerprintOf(dir, status)
  if (options.previous && options.previous.fingerprint === fingerprint) return { kind: 'unchanged', fingerprint }

  // Base: HEAD o, en modo aplanado, el último commit subido.
  let history: HistoryCheck | null = null
  let base = status.head
  if (status.head) {
    history =
      options.history && options.history.head === status.head
        ? options.history
        : await checkHistory(git, dir, status.head, options.remoteName, limits)
    if (history.flatten) base = history.boundary
  }
  const flattened = history?.flatten === true

  // Listas: lo que difiere de la base (con seguimiento) y lo nuevo no ignorado.
  const changed = base
    ? splitZ(await gitOk(git, ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', base, '--'], { cwd: dir }))
    : splitZ(await gitOk(git, ['ls-files', '-z', '--cached'], { cwd: dir }))
  const untracked = splitZ(await gitOk(git, ['ls-files', '-z', '--others', '--exclude-standard'], { cwd: dir }))
  const { include, excluded } = await filterCandidates({ dir, changed, untracked, git, limits })

  const run = { cwd: dir, indexFile: options.indexFile }
  let tree: string
  try {
    await fs.mkdir(dirname(options.indexFile), { recursive: true })
    await fs.rm(options.indexFile, { force: true })
    await gitOk(git, base ? ['read-tree', base] : ['read-tree', '--empty'], run)
    if (include.length > 0) {
      await gitOk(git, ['update-index', '--add', '--remove', '-z', '--stdin'], { ...run, input: `${include.join('\0')}\0` })
    }
    tree = (await gitOk(git, ['write-tree'], run)).trim()
  } finally {
    await fs.rm(options.indexFile, { force: true }).catch(() => undefined)
  }

  if (options.previous?.tree && options.previous.tree === tree && options.previous.base === base) {
    return { kind: 'same-tree', fingerprint, tree, base, history }
  }
  const message = snapshotMessage({
    label: options.target.label,
    machineName: options.machineName,
    head: status.head,
    files: include.length,
    excluded: excluded.length,
    flattened
  })
  const env = await identityEnv(git, dir)
  const when = `${Math.floor((options.now ?? new Date()).getTime() / 1000)} +0000`
  const commit = (
    await gitOk(git, ['commit-tree', tree, ...(base ? ['-p', base] : []), '-F', '-'], {
      cwd: dir,
      input: message,
      env: { ...env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when }
    })
  ).trim()
  return { kind: 'commit', fingerprint, tree, base, commit, head: status.head, files: include.length, excluded, flattened, history }
}

/** Los worktrees del repo que existen (`git worktree list --porcelain -z`), la carpeta del repo primero. */
export async function listTargets(git: BackupGitRun, repo: string): Promise<BackupTarget[]> {
  const out = await gitOk(git, ['worktree', 'list', '--porcelain', '-z'], { cwd: repo })
  const targets: BackupTarget[] = []
  let current: { dir?: string; branch?: string | null; bare?: boolean; prunable?: boolean } = {}
  const flush = (): void => {
    if (current.dir && !current.bare && !current.prunable) {
      const branch = current.branch ?? null
      targets.push({ dir: current.dir, branch, label: targetLabel(branch, current.dir), worktree: targets.length > 0 })
    }
    current = {}
  }
  for (const field of out.split('\0')) {
    if (field === '') {
      flush()
      continue
    }
    if (field.startsWith('worktree ')) current.dir = field.slice('worktree '.length)
    else if (field.startsWith('branch ')) current.branch = field.slice('branch '.length).replace(/^refs\/heads\//, '')
    else if (field === 'detached') current.branch = null
    else if (field === 'bare') current.bare = true
    else if (field.startsWith('prunable')) current.prunable = true
  }
  flush()
  const existing = await Promise.all(
    targets.map(async (t) => {
      try {
        return (await fs.stat(t.dir)).isDirectory()
      } catch {
        return false
      }
    })
  )
  return targets.filter((_, i) => existing[i])
}

/** ¿Está git a medias (un lock del índice, un rebase, un merge…)? Entonces la copia se aplaza. */
export async function gitBusy(git: BackupGitRun, dir: string): Promise<boolean> {
  const names = ['index.lock', 'rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']
  const result = await git(['rev-parse', ...names.flatMap((n) => ['--git-path', n])], { cwd: dir })
  if (result.code !== 0) return false
  const paths = result.stdout.split(/\r?\n/).filter(Boolean)
  const found = await Promise.all(
    paths.map(async (p) => {
      try {
        await fs.access(resolve(dir, p))
        return true
      } catch {
        return false
      }
    })
  )
  return found.some(Boolean)
}
