// Ejecutor de git de la copia continua: el único camino por el que la copia llama a git.
// - Entorno: sin preguntas (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, ssh en modo batch), sin tomar el lock
//   del índice ni reescribirlo (`GIT_OPTIONAL_LOCKS=0`) y sin las variables heredadas que cambiarían de repo, de índice
//   o volcarían el tráfico (`GIT_DIR`, `GIT_INDEX_FILE`, `GIT_TRACE*`…).
// - Siempre con `-c gc.auto=0 -c maintenance.auto=false` (antes del subcomando), sin ventana, con prioridad baja y con
//   un tiempo máximo.
// - Lista blanca de órdenes: nunca `checkout`, `reset`, `stash`, `add`, `read-tree -u`… (lo comprueba un test).
//   Las de «Recuperar» (`fetch`, `branch`) solo las pide el usuario.
// Los mensajes de error que salen de aquí pasan por `redactTokens`.

import { spawn } from 'node:child_process'
import { constants as osConstants, setPriority } from 'node:os'
import type { Env } from '../env/shellEnv'

export interface GitRunOptions {
  cwd: string
  /** Entrada estándar (p. ej. la lista de `update-index -z --stdin`). */
  input?: string
  /** Índice temporal (`GIT_INDEX_FILE`, absoluto). */
  indexFile?: string
  /** Variables de más (identidad de `commit-tree`). */
  env?: Record<string, string>
  /** `-c clave=valor` de más, antes del subcomando (el ayudante de credenciales de `gh`). */
  config?: string[]
  timeoutMs?: number
  /** Tope de la salida que se guarda (lo demás se descarta y se marca `truncated`). */
  maxOutput?: number
}

export interface GitRunResult {
  code: number | null
  stdout: string
  stderr: string
  truncated: boolean
}

/** Lo que usa el motor de la copia: ejecutar git (con la lista blanca) y nada más. */
export type BackupGitRun = (args: string[], options: GitRunOptions) => Promise<GitRunResult>

export const GIT_TIMEOUT_MS = 60_000
export const GIT_MAX_OUTPUT = 32 * 1024 * 1024

/** Órdenes de la copia (`snapshot`, `remote`, `push`, listar). */
const BACKUP_COMMANDS = new Set([
  'status',
  'diff',
  'ls-files',
  'check-attr',
  'read-tree',
  'update-index',
  'write-tree',
  'commit-tree',
  'var',
  'rev-parse',
  'rev-list',
  'log',
  'cat-file',
  'for-each-ref',
  'worktree',
  'remote',
  'config',
  'push',
  'ls-remote'
])
/** Las de «Recuperar», que solo pide el usuario. */
const RESTORE_COMMANDS = new Set(['fetch', 'branch', 'check-ref-format'])

/** Nunca, ni siquiera desde «Recuperar»: cambian la rama, el índice, el stash o la carpeta. */
export const FORBIDDEN_COMMANDS = ['checkout', 'switch', 'reset', 'restore', 'stash', 'add', 'rm', 'mv', 'clean', 'commit', 'merge', 'rebase', 'gc', 'prune', 'repack']

/** El subcomando (lo primero que no es `-c clave=valor`). */
function subcommand(args: readonly string[]): { name: string; rest: string[] } {
  let i = 0
  while (args[i] === '-c') i += 2
  return { name: args[i] ?? '', rest: args.slice(i + 1) }
}

/**
 * Lanza si la orden no está permitida: fuera de la lista blanca, `read-tree` con `-u`/`-m`/`--reset`, `config` que no
 * sea de lectura, `worktree` que no sea `list`, `remote` que no sea `get-url`, `push` sin `--no-verify`, `fetch` que
 * escribiría `FETCH_HEAD` o `branch` con opciones (solo crear).
 */
export function assertAllowedGit(args: readonly string[]): void {
  const { name, rest } = subcommand(args)
  const deny = (why: string): never => {
    throw new Error(`Orden de git no permitida en la copia: ${name} (${why})`)
  }
  if (!BACKUP_COMMANDS.has(name) && !RESTORE_COMMANDS.has(name)) deny('fuera de la lista')
  switch (name) {
    case 'read-tree':
      if (rest.some((a) => a === '-u' || a === '-m' || a === '--reset' || a.startsWith('--merge'))) deny('toca la carpeta')
      break
    case 'config':
      if (!rest.some((a) => a === '--get' || a === '--get-regexp' || a === '--get-all')) deny('solo lectura')
      break
    case 'worktree':
      if (rest[0] !== 'list') deny('solo list')
      break
    case 'remote':
      if (rest[0] !== 'get-url') deny('solo get-url')
      break
    case 'push':
      if (!rest.includes('--no-verify')) deny('sin --no-verify')
      break
    case 'fetch':
      if (!rest.includes('--no-write-fetch-head')) deny('escribiría FETCH_HEAD')
      break
    case 'branch':
      if (rest.some((a) => a.startsWith('-') && a !== '--no-track')) deny('solo crear')
      break
  }
}

/** Variables heredadas que nunca pasan a la copia. */
const DROP_EXACT = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CURL_VERBOSE',
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_AUTHOR_DATE',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL',
  'GIT_COMMITTER_DATE'
])

function setVar(env: Record<string, string>, name: string, value: string): void {
  const upper = name.toUpperCase()
  for (const key of Object.keys(env)) if (key.toUpperCase() === upper) delete env[key]
  env[name] = value
}

function hasVar(env: Record<string, string>, name: string): boolean {
  const upper = name.toUpperCase()
  return Object.keys(env).some((key) => key.toUpperCase() === upper && env[key] !== '')
}

/** Entorno de todo git de la copia (ver la cabecera). */
export function backupGitEnv(base: Env, extra: Record<string, string> = {}, indexFile?: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    const upper = key.toUpperCase()
    if (DROP_EXACT.has(upper) || upper.startsWith('GIT_TRACE')) continue
    env[key] = value
  }
  setVar(env, 'GIT_OPTIONAL_LOCKS', '0')
  setVar(env, 'GIT_TERMINAL_PROMPT', '0')
  setVar(env, 'GCM_INTERACTIVE', 'never')
  setVar(env, 'GIT_MERGE_AUTOEDIT', 'no')
  if (!hasVar(env, 'GIT_SSH_COMMAND') && !hasVar(env, 'GIT_SSH')) setVar(env, 'GIT_SSH_COMMAND', 'ssh -o BatchMode=yes')
  if (indexFile) setVar(env, 'GIT_INDEX_FILE', indexFile)
  for (const [key, value] of Object.entries(extra)) setVar(env, key, value)
  return env
}

/** `-c` fijos de toda orden de la copia (antes del subcomando). */
export const BASE_CONFIG = ['gc.auto=0', 'maintenance.auto=false', 'core.fsmonitor=false']

export interface BackupGitOptions {
  getEnv(): Promise<Env>
  /** Ejecutable de git (por defecto, `git` del PATH). */
  gitPath?: string
}

/** El ejecutor de verdad: `spawn` de git con la lista blanca, el entorno y los límites de arriba. */
export function createBackupGit(options: BackupGitOptions): BackupGitRun {
  return async (args, run) => {
    assertAllowedGit(args)
    const base = await options.getEnv()
    const env = backupGitEnv(base, run.env, run.indexFile)
    const config = [...BASE_CONFIG, ...(run.config ?? [])].flatMap((c) => ['-c', c])
    const timeout = run.timeoutMs ?? GIT_TIMEOUT_MS
    const max = run.maxOutput ?? GIT_MAX_OUTPUT
    return new Promise<GitRunResult>((resolve, reject) => {
      let child: ReturnType<typeof spawn>
      try {
        child = spawn(options.gitPath ?? 'git', [...config, ...args], {
          cwd: run.cwd,
          env,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        })
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (child.pid !== undefined) {
        try {
          setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL)
        } catch {
          // Sin permiso o ya terminó: sigue con la normal.
        }
      }
      const out: Buffer[] = []
      const err: Buffer[] = []
      let outBytes = 0
      let errBytes = 0
      let truncated = false
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        child.kill()
        reject(Object.assign(new Error(`git ${subcommand(args).name} no respondió a tiempo`), { timedOut: true }))
      }, timeout)
      child.stdout?.on('data', (chunk: Buffer) => {
        if (outBytes + chunk.length > max) {
          truncated = true
          const room = max - outBytes
          if (room > 0) out.push(chunk.subarray(0, room))
          outBytes = max
          return
        }
        out.push(chunk)
        outBytes += chunk.length
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        if (errBytes < 256 * 1024) {
          err.push(chunk)
          errBytes += chunk.length
        }
      })
      child.once('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      })
      child.once('close', (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({
          code,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
          truncated
        })
      })
      child.stdin?.on('error', () => undefined)
      child.stdin?.end(run.input ?? '')
    })
  }
}

/** Corre y exige código 0; si no, lanza con la primera línea de stderr (sin tokens). */
export async function gitOk(git: BackupGitRun, args: string[], options: GitRunOptions): Promise<string> {
  const result = await git(args, options)
  if (result.code !== 0) {
    const line = result.stderr.split(/\r?\n/).find((l) => l.trim() !== '') ?? `git ${subcommand(args).name} falló`
    throw new Error(redactSecrets(line.trim()))
  }
  return result.stdout
}

/** Tokens de GitHub y contraseñas de URL tapados (lo único de la salida de git que llega a la interfaz). */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(?:gh[opusr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})/g, '[token oculto]')
    .replace(/(:\/\/[^\s:@/]+):[^\s@/]+@/g, '$1:[oculto]@')
}

/** Lista separada por NUL (`-z`), sin el vacío del final. */
export function splitZ(text: string): string[] {
  return text.split('\0').filter((s) => s !== '')
}
