// Estado de un worktree antes de borrarlo y borrado seguro con `git worktree remove` (nunca `rm`).
// La rama se conserva siempre: lo único que se puede perder son los cambios sin commitear. Sin rama (HEAD desacoplado,
// como los worktrees de Grok), también los commits que solo están en ese HEAD.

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
  unpushed: null,
  checked: true,
  ignored: []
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
  /** Si el repo tiene remotos; null si no se pudo saber. */
  hasRemotes: boolean | null
  /** Sin remotos: rama (o `HEAD`) de la raíz del repo con la que se comparan los commits. */
  rootBranch: string | null
  /** HEAD desacoplado: `unpushed` son los commits que no están en ninguna rama, remoto ni tag (se perderían). */
  detached?: boolean
}

/**
 * `unpushed`: con remotos, commits de la rama que no están en ninguno (`rev-list --count HEAD --not --remotes`);
 * sin remotos, los que no están en lo que tiene la raíz del repo. Con HEAD desacoplado, los que no están en ninguna
 * rama, remoto ni tag: lo único que se perdería (un worktree de Grok recién creado da 0 aunque la rama de la que sale
 * tenga commits sin subir). null si falla.
 */
async function countUnpushed(
  repo: string,
  dir: string,
  env?: Env,
  detached = false
): Promise<{ unpushed: number | null; hasRemotes: boolean | null; rootBranch: string | null }> {
  const remotes = await git(repo, ['remote'], env)
  if (!remotes.ok) return { unpushed: null, hasRemotes: null, rootBranch: null }
  const hasRemotes = remotes.stdout.trim() !== ''
  let args: string[]
  let rootBranch: string | null = null
  if (detached) {
    args = ['rev-list', '--count', 'HEAD', '--not', '--branches', '--remotes', '--tags']
  } else if (hasRemotes) {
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

/**
 * Carpetas que se regeneran (dependencias, compilados, cachés): si git las ignora no cuentan como
 * algo que se perdería al borrar el worktree.
 */
export const REGENERABLE_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.turbo',
  'coverage',
  '.cache',
  'target',
  '__pycache__',
  '.venv',
  'venv'
])

/** ¿Está la ruta (de `git status`, con `/`) dentro de una carpeta que se regenera? */
export function isRegenerable(path: string): boolean {
  return path.split('/').some((segment) => REGENERABLE_DIRS.has(segment))
}

/** `git status --porcelain --ignored=matching -uall` (cada archivo y no solo su carpeta) → cambios (todo menos `!!`) e ignorados que importan (sin el `!! `). */
export function parseStatusLines(stdout: string): { uncommitted: string[]; ignored: string[] } {
  const uncommitted: string[] = []
  const ignored: string[] = []
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === '') continue
    if (line.startsWith('!! ')) {
      const path = unquoteGitText(line.slice(3))
      if (!isRegenerable(path) && ignored.length < MAX_UNCOMMITTED_LINES) ignored.push(path)
    } else if (uncommitted.length < MAX_UNCOMMITTED_LINES) {
      uncommitted.push(line)
    }
  }
  return { uncommitted, ignored }
}

export async function inspectWorktree(repo: string, worktree: AgentWorktree | null, env?: Env): Promise<WorktreeInspection> {
  if (!worktree) return { status: { ...NO_WORKTREE_STATUS }, hasRemotes: null, rootBranch: null }
  const base: WorktreeStatus = { ...NO_WORKTREE_STATUS, path: worktree.path }
  if (!(await isDirectory(worktree.path))) {
    // No hay nada que perder: comprobado.
    return { status: base, hasRemotes: null, rootBranch: null }
  }
  if (!(await isCheckoutRoot(worktree.path, env))) {
    // La carpeta existe pero no es un worktree (Claude no lo llegó a crear o se rompió).
    return { status: { ...base, exists: true, checked: false }, hasRemotes: null, rootBranch: null }
  }
  const branchRun = await git(worktree.path, ['rev-parse', '--abbrev-ref', 'HEAD'], env)
  const branch = branchRun.ok ? branchRun.stdout.trim() || null : null
  const detached = branch === 'HEAD'
  const [statusRun, counted] = await Promise.all([
    git(worktree.path, ['status', '--porcelain', '--ignored=matching', '--untracked-files=all'], env),
    countUnpushed(repo, worktree.path, env, detached)
  ])
  const lists = statusRun.ok ? parseStatusLines(statusRun.stdout) : { uncommitted: [], ignored: [] }
  return {
    status: {
      exists: true,
      path: worktree.path,
      branch,
      uncommitted: lists.uncommitted,
      unpushed: counted.unpushed,
      checked: statusRun.ok,
      ignored: lists.ignored
    },
    hasRemotes: counted.hasRemotes,
    rootBranch: counted.rootBranch,
    ...(detached ? { detached: true } : {})
  }
}

export async function getWorktreeStatus(repo: string, worktree: AgentWorktree | null, env?: Env): Promise<WorktreeStatus> {
  return (await inspectWorktree(repo, worktree, env)).status
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`
}

const IGNORED_SHOWN = 5

/** Por qué no se borra sin `force`; null si se puede. */
export function removalBlocker(inspection: WorktreeInspection): string | null {
  const { status } = inspection
  if (!status.checked) return 'No se pudo comprobar si el worktree tiene cambios sin commitear.'
  if (status.unpushed === null && status.branch === 'HEAD') {
    return 'El worktree no está en ninguna rama (HEAD desacoplado) y no se pudo saber si tiene commits que se perderían.'
  }
  const reasons: string[] = []
  const atLimit = (n: number): string => (n >= MAX_UNCOMMITTED_LINES ? `${n} o más` : String(n))
  if (status.uncommitted.length > 0) {
    const n = status.uncommitted.length
    reasons.push(`${atLimit(n)} ${n === 1 ? 'cambio sin commitear' : 'cambios sin commitear'}`)
  }
  if (status.unpushed !== null && status.unpushed > 0) {
    const commits = plural(status.unpushed, 'commit', 'commits')
    if (inspection.detached) {
      reasons.push(`${commits} que no ${status.unpushed === 1 ? 'está' : 'están'} en ninguna rama`)
    } else if (inspection.hasRemotes === false) {
      const where = inspection.rootBranch && inspection.rootBranch !== 'HEAD' ? `la rama ${inspection.rootBranch}` : 'la raíz'
      reasons.push(`${commits} que no ${status.unpushed === 1 ? 'está' : 'están'} en ${where} del repo`)
    } else {
      reasons.push(`${commits} sin subir a ningún remoto`)
    }
  }
  if (status.ignored.length > 0) {
    const n = status.ignored.length
    const shown = status.ignored.slice(0, IGNORED_SHOWN).join(', ') + (n > IGNORED_SHOWN ? '…' : '')
    reasons.push(
      `${atLimit(n)} ${n === 1 ? 'archivo ignorado por git que también se borraría' : 'archivos ignorados por git que también se borrarían'}: ${shown}`
    )
  }
  if (reasons.length === 0) return null
  const loses = inspection.detached
    ? 'No está en ninguna rama (HEAD desacoplado): se pierde lo que no esté commiteado y los commits que solo estén aquí.'
    : 'La rama se conserva, pero lo que no está commiteado en ella se pierde.'
  return `El worktree tiene ${reasons.join('; ')}. ${loses} Confirma el borrado forzado si aun así quieres borrarlo.`
}

/** Bloqueo de `git worktree lock`: null si no está bloqueado; `reason` '' si se bloqueó sin motivo. */
export interface WorktreeLock {
  reason: string
}

/**
 * Deshace el entrecomillado C de git (`"m\303\255o"` → `mío`): lo usa en `--porcelain` para
 * los textos con caracteres no ASCII o de control. Si no va entre comillas, se devuelve igual.
 */
export function unquoteGitText(text: string): string {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text
  const simple: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }
  const bytes: number[] = []
  const body = text.slice(1, -1)
  for (let i = 0; i < body.length; i++) {
    const ch = body[i] as string
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'))
      continue
    }
    const next = body[i + 1] ?? ''
    const octal = /^[0-7]{3}/.exec(body.slice(i + 1, i + 4))
    if (octal) {
      bytes.push(Number.parseInt(octal[0], 8))
      i += 3
    } else if (next in simple) {
      bytes.push(simple[next] as number)
      i += 1
    } else {
      bytes.push(92)
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

/** Lee el bloqueo de la ruta en `git worktree list --porcelain` (bloques separados por una línea vacía). */
export async function readWorktreeLock(repo: string, target: string, env?: Env): Promise<WorktreeLock | null> {
  const r = await git(repo, ['worktree', 'list', '--porcelain'], env)
  if (!r.ok) throw new Error(`No se pudo leer la lista de worktrees del repo.${r.stderr ? ` (git: ${r.stderr})` : ''}`)
  for (const block of r.stdout.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/)
    const head = lines.find((l) => l.startsWith('worktree '))
    if (!head) continue
    const real = await realpathOrNull(unquoteGitText(head.slice('worktree '.length)))
    if (!real || relative(real, target) !== '') continue
    const locked = lines.find((l) => l === 'locked' || l.startsWith('locked '))
    return locked === undefined ? null : { reason: unquoteGitText(locked.slice('locked'.length).trim()) }
  }
  return null
}

/** PID de un bloqueo que pone Claude Code con `-w` («claude session <nombre> (pid N)»); null si no es suyo. */
export function claudeLockPid(reason: string): number | null {
  const m = /^claude session\b.*\(pid (\d+)\)\s*$/i.exec(reason)
  if (!m) return null
  const pid = Number.parseInt(m[1] ?? '', 10)
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null
}

/** `process.kill(pid, 0)`: ESRCH = no existe; EPERM (existe, de otro usuario) y el resto cuentan como vivo. */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code !== 'ESRCH'
  }
}

/**
 * ¿Se puede quitar el bloqueo? Solo el de una sesión de Claude cuyo proceso ya terminó (Claude Code
 * no lo quita al salir). Si no, lanza el error en español. true = hay que hacer `worktree unlock`.
 */
function checkLock(lock: WorktreeLock | null, pidAlive: (pid: number) => boolean): boolean {
  if (!lock) return false
  const pid = claudeLockPid(lock.reason)
  if (pid === null) {
    const why = lock.reason ? `: ${lock.reason}` : ''
    throw new Error(`El worktree está bloqueado a mano${why}. Desbloquéalo con git si quieres borrarlo.`)
  }
  if (pidAlive(pid)) throw new Error(`Una sesión de Claude (PID ${pid}) está usando este worktree.`)
  return true
}

/**
 * `git worktree remove [--force] <ruta>` desde la raíz del repo. Solo dentro de `root` (por defecto
 * `<repo>/.claude/worktrees/`; los de Grok, `<GROK_HOME>/worktrees/` de su cuenta), comprobado con realpath, y, sin
 * `force`, solo si no hay cambios sin commitear ni commits sin subir. Un bloqueo de una sesión de Claude ya terminada
 * se quita antes; cualquier otro bloqueo se respeta (nunca `-f -f`). Nunca borra a mano ni toca la rama. Devuelve el
 * estado nuevo.
 */
export async function removeWorktree(
  repo: string,
  worktree: AgentWorktree,
  force: boolean,
  env?: Env,
  pidAlive: (pid: number) => boolean = isPidAlive,
  root: string = worktreesDir(repo)
): Promise<WorktreeStatus> {
  const [realRoot, target] = await Promise.all([realpathOrNull(root), realpathOrNull(worktree.path)])
  if (!target) throw new Error('La carpeta del worktree ya no existe.')
  if (!realRoot || !isStrictlyInside(realRoot, target)) {
    throw new Error(
      root === worktreesDir(repo)
        ? 'Solo se borran worktrees de la carpeta .claude/worktrees del repo.'
        : 'Solo se borran worktrees de la carpeta de worktrees de la cuenta del agente.'
    )
  }
  const inspection = await inspectWorktree(repo, worktree, env)
  if (!(await isCheckoutRoot(target, env))) throw new Error('Esa carpeta no es un worktree de git.')
  const unlock = checkLock(await readWorktreeLock(repo, target, env), pidAlive)
  if (!force) {
    const blocker = removalBlocker(inspection)
    if (blocker) throw new Error(blocker)
  }
  if (unlock) {
    const u = await git(repo, ['worktree', 'unlock', target], env)
    if (!u.ok) throw new Error(`No se pudo desbloquear el worktree.${u.stderr ? ` (git: ${u.stderr})` : ''}`)
  }
  const r = await git(repo, ['worktree', 'remove', ...(force ? ['--force'] : []), target], env)
  if (!r.ok) throw new Error(`No se pudo borrar el worktree.${r.stderr ? ` (git: ${r.stderr})` : ''}`)
  return getWorktreeStatus(repo, worktree, env)
}
