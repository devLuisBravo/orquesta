// Estado de un worktree antes de borrarlo y borrado seguro con `git worktree remove` (nunca `rm`).
// La rama se conserva siempre: lo único que se puede perder son los cambios sin commitear.

import { execFile } from 'node:child_process'
import { promises as fs, realpath } from 'node:fs'
import { isAbsolute, relative } from 'node:path'
import type { AgentWorktree, WorktreeStatus } from '@shared/types'
import type { Env } from '../env/shellEnv'
import { worktreesDir } from './worktree'

const GIT_TIMEOUT_MS = 15000
const GIT_MAX_BUFFER = 16 * 1024 * 1024
export const MAX_UNCOMMITTED_LINES = 50

export const NO_WORKTREE_STATUS: WorktreeStatus = {
  exists: false,
  path: null,
  branch: null,
  uncommitted: [],
  unpushed: null
}

interface GitRun {
  ok: boolean
  /** Sin recortar: en `status --porcelain` el espacio inicial cuenta. */
  stdout: string
  stderr: string
}

function git(cwd: string, args: string[], env?: Env): Promise<GitRun> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, env, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: 'utf8', windowsHide: true },
      (error, stdout, stderr) => resolve({ ok: !error, stdout: stdout ?? '', stderr: (stderr ?? '').trim() })
    )
  })
}

/** Ruta real (enlaces resueltos y, en Windows, nombres largos y mayúsculas reales). null si no existe. */
function realpathOrNull(path: string): Promise<string | null> {
  return new Promise((resolve) => realpath.native(path, (error, real) => resolve(error ? null : real)))
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** `relative` en Windows ya compara sin mayúsculas. '' = la misma ruta. */
function isStrictlyInside(base: string, target: string): boolean {
  const rel = relative(base, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * ¿Es `dir` la raíz de un checkout de git? Una carpeta normal dentro del repo haría que git
 * subiera hasta el repo principal y diera su estado en lugar del del worktree.
 */
async function isCheckoutRoot(dir: string, env?: Env): Promise<boolean> {
  const r = await git(dir, ['rev-parse', '--show-toplevel'], env)
  if (!r.ok) return false
  const [top, real] = await Promise.all([realpathOrNull(r.stdout.trim()), realpathOrNull(dir)])
  return top !== null && real !== null && relative(real, top) === ''
}

/** Estado más lo que hace falta para decidir y explicar un borrado. */
export interface WorktreeInspection {
  status: WorktreeStatus
  /** false si `git status` falló (no se sabe si hay cambios). */
  statusOk: boolean
  /** Si el repo tiene remotos; null si no se pudo saber. */
  hasRemotes: boolean | null
  /** Sin remotos: rama (o `HEAD`) de la raíz del repo con la que se comparan los commits. */
  rootBranch: string | null
}

/**
 * `unpushed`: con remotos, commits de la rama que no están en ninguno (`rev-list --count HEAD --not --remotes`);
 * sin remotos, los que no están en lo que tiene la raíz del repo. null si falla.
 */
async function countUnpushed(
  repo: string,
  dir: string,
  env?: Env
): Promise<{ unpushed: number | null; hasRemotes: boolean | null; rootBranch: string | null }> {
  const remotes = await git(repo, ['remote'], env)
  if (!remotes.ok) return { unpushed: null, hasRemotes: null, rootBranch: null }
  const hasRemotes = remotes.stdout.trim() !== ''
  let args: string[]
  let rootBranch: string | null = null
  if (hasRemotes) {
    args = ['rev-list', '--count', 'HEAD', '--not', '--remotes']
  } else {
    const [rootHead, rootName] = await Promise.all([
      git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'], env),
      git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], env)
    ])
    const sha = rootHead.stdout.trim()
    if (!rootHead.ok || !sha) return { unpushed: null, hasRemotes, rootBranch: null }
    rootBranch = rootName.ok ? rootName.stdout.trim() || null : null
    args = ['rev-list', '--count', 'HEAD', '--not', sha]
  }
  const r = await git(dir, args, env)
  const n = Number.parseInt(r.stdout.trim(), 10)
  return { unpushed: r.ok && Number.isFinite(n) ? n : null, hasRemotes, rootBranch }
}

export async function inspectWorktree(repo: string, worktree: AgentWorktree | null, env?: Env): Promise<WorktreeInspection> {
  if (!worktree) return { status: { ...NO_WORKTREE_STATUS }, statusOk: true, hasRemotes: null, rootBranch: null }
  const base: WorktreeStatus = { ...NO_WORKTREE_STATUS, path: worktree.path }
  if (!(await isDirectory(worktree.path))) {
    return { status: base, statusOk: true, hasRemotes: null, rootBranch: null }
  }
  if (!(await isCheckoutRoot(worktree.path, env))) {
    // La carpeta existe pero no es un worktree (Claude no lo llegó a crear o se rompió).
    return { status: { ...base, exists: true }, statusOk: false, hasRemotes: null, rootBranch: null }
  }
  const [branchRun, statusRun, counted] = await Promise.all([
    git(worktree.path, ['rev-parse', '--abbrev-ref', 'HEAD'], env),
    git(worktree.path, ['status', '--porcelain'], env),
    countUnpushed(repo, worktree.path, env)
  ])
  const uncommitted = statusRun.ok
    ? statusRun.stdout
        .split(/\r?\n/)
        .filter((line) => line.trim() !== '')
        .slice(0, MAX_UNCOMMITTED_LINES)
    : []
  return {
    status: {
      exists: true,
      path: worktree.path,
      branch: branchRun.ok ? branchRun.stdout.trim() || null : null,
      uncommitted,
      unpushed: counted.unpushed
    },
    statusOk: statusRun.ok,
    hasRemotes: counted.hasRemotes,
    rootBranch: counted.rootBranch
  }
}

export async function getWorktreeStatus(repo: string, worktree: AgentWorktree | null, env?: Env): Promise<WorktreeStatus> {
  return (await inspectWorktree(repo, worktree, env)).status
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`
}

/** Por qué no se borra sin `force`; null si se puede. */
export function removalBlocker(inspection: WorktreeInspection): string | null {
  const { status } = inspection
  if (!inspection.statusOk) return 'No se pudo comprobar si el worktree tiene cambios sin commitear.'
  const reasons: string[] = []
  if (status.uncommitted.length > 0) {
    const n = status.uncommitted.length
    const count = n >= MAX_UNCOMMITTED_LINES ? `${n} o más` : String(n)
    reasons.push(`${count} ${n === 1 ? 'cambio sin commitear' : 'cambios sin commitear'}`)
  }
  if (status.unpushed !== null && status.unpushed > 0) {
    const commits = plural(status.unpushed, 'commit', 'commits')
    if (inspection.hasRemotes === false) {
      const where = inspection.rootBranch && inspection.rootBranch !== 'HEAD' ? `la rama ${inspection.rootBranch}` : 'la raíz'
      reasons.push(`${commits} que no ${status.unpushed === 1 ? 'está' : 'están'} en ${where} del repo`)
    } else {
      reasons.push(`${commits} sin subir a ningún remoto`)
    }
  }
  if (reasons.length === 0) return null
  return `El worktree tiene ${reasons.join(' y ')}. La rama se conserva, pero los cambios sin commitear se pierden. Confirma el borrado forzado si aun así quieres borrarlo.`
}

/**
 * `git worktree remove [--force] <ruta>` desde la raíz del repo. Solo dentro de `<repo>/.claude/worktrees/`
 * (comprobado con realpath) y, sin `force`, solo si no hay cambios sin commitear ni commits sin subir.
 * Nunca borra a mano ni toca la rama. Devuelve el estado nuevo.
 */
export async function removeWorktree(
  repo: string,
  worktree: AgentWorktree,
  force: boolean,
  env?: Env
): Promise<WorktreeStatus> {
  const [root, target] = await Promise.all([realpathOrNull(worktreesDir(repo)), realpathOrNull(worktree.path)])
  if (!target) throw new Error('La carpeta del worktree ya no existe.')
  if (!root || !isStrictlyInside(root, target)) {
    throw new Error('Solo se borran worktrees de la carpeta .claude/worktrees del repo.')
  }
  const inspection = await inspectWorktree(repo, worktree, env)
  if (!(await isCheckoutRoot(target, env))) throw new Error('Esa carpeta no es un worktree de git.')
  if (!force) {
    const blocker = removalBlocker(inspection)
    if (blocker) throw new Error(blocker)
  }
  const r = await git(repo, ['worktree', 'remove', ...(force ? ['--force'] : []), target], env)
  if (!r.ok) throw new Error(`git worktree remove falló${r.stderr ? `: ${r.stderr}` : '.'}`)
  return getWorktreeStatus(repo, worktree, env)
}
