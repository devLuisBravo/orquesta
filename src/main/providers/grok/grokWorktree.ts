// Worktrees de Grok (`grok -w <nombre>`). Medido con la CLI real (`grok worktree create|list|rm`, sin sesión):
// - Los crea en `<GROK_HOME>/worktrees/<clave del repo>/<nombre>`, fuera del repo. La clave junta la carpeta padre y la
//   del repo en minúsculas («Sub Dir/My.Repo_X» → `sub-dir-myrepo-x`): espacios y `_` pasan a `-` y se quita lo que no
//   sea a-z, 0-9 o `-`. La ruta real se busca en disco (`locateGrokWorktree`); la clave solo sirve para preverla.
// - Sin rama: HEAD desacoplado. Sin `--worktree-ref` copia los cambios sin commit; con él, checkout limpio de esa ref.
// - Un nombre que ya existe en el repo es un error («A worktree named … already exists»): no se reutiliza.
// - `grok worktree rm` sin `-f` conserva los que tienen cambios; después de `git worktree remove` limpia su registro.

import { promises as fs, realpath } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { runGit } from '../../agents/worktree'
import type { Env } from '../../env/shellEnv'

export const GROK_HOME_ENV = 'GROK_HOME'
export const GROK_WORKTREES_DIR = 'worktrees'

/** `GROK_HOME` del entorno de la cuenta (en Windows, sin distinguir mayúsculas). null si no está. */
export function grokHomeOf(env: Env, platform: NodeJS.Platform = process.platform): string | null {
  const key = Object.keys(env).find((k) => (platform === 'win32' ? k.toUpperCase() === GROK_HOME_ENV : k === GROK_HOME_ENV))
  const value = key ? env[key] : undefined
  return value && value.trim() !== '' ? value : null
}

/** `<GROK_HOME>/worktrees` de la cuenta; null sin `GROK_HOME` (nunca se usa el `~/.grok` real). */
export function grokWorktreesRoot(env: Env, platform: NodeJS.Platform = process.platform): string | null {
  const home = grokHomeOf(env, platform)
  return home ? join(home, GROK_WORKTREES_DIR) : null
}

function keyPart(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

/** Clave del repo como la pone Grok: carpeta padre y repo («wt-test/repo-a» → `wt-test-repo-a`). */
export function grokRepoKey(repo: string): string {
  return [keyPart(basename(dirname(repo))), keyPart(basename(repo))].filter((p) => p !== '').join('-')
}

/** Ruta prevista del worktree (antes de que exista); null sin `GROK_HOME`. */
export function expectedGrokWorktreePath(env: Env, repo: string, slug: string, platform?: NodeJS.Platform): string | null {
  const root = grokWorktreesRoot(env, platform)
  return root ? join(root, grokRepoKey(repo), slug) : null
}

function realpathOrNull(path: string): Promise<string | null> {
  return new Promise((done) => realpath.native(path, (error, real) => done(error ? null : real)))
}

async function subdirs(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }
}

/** Carpeta común de git (`.git` del repo principal) de un checkout, con la ruta real. null si no es un checkout. */
async function commonDir(dir: string, env?: Env): Promise<string | null> {
  const r = await runGit(dir, ['rev-parse', '--git-common-dir'], env)
  if (!r.ok || !r.stdout) return null
  return realpathOrNull(isAbsolute(r.stdout) ? r.stdout : resolve(dir, r.stdout))
}

/** ¿Es `dir` la raíz de un checkout (no una carpeta dentro de otro)? */
async function isCheckoutRoot(dir: string, env?: Env): Promise<boolean> {
  const r = await runGit(dir, ['rev-parse', '--show-toplevel'], env)
  if (!r.ok || !r.stdout) return false
  const [top, real] = await Promise.all([realpathOrNull(r.stdout), realpathOrNull(dir)])
  return top !== null && real !== null && relative(real, top) === ''
}

/**
 * Ruta real del worktree `slug` de `repo`: la carpeta `<root>/<clave>/<slug>` que es la raíz de un checkout del mismo
 * repo (misma carpeta común de git). Primero la prevista y luego las demás claves. null si aún no está (Grok lo crea
 * tras la pregunta de confianza) o sin `GROK_HOME`. `gitEnv` es el entorno con el que se ejecuta git.
 */
export async function locateGrokWorktree(
  env: Env,
  repo: string,
  slug: string,
  gitEnv?: Env,
  platform?: NodeJS.Platform
): Promise<string | null> {
  const root = grokWorktreesRoot(env, platform)
  if (!root || slug === '' || slug.includes('/') || slug.includes('\\') || slug.startsWith('.')) return null
  const expectedKey = grokRepoKey(repo)
  const keys = await subdirs(root)
  const ordered = [...keys.filter((k) => k === expectedKey), ...keys.filter((k) => k !== expectedKey)]
  let repoCommon: string | null | undefined
  for (const key of ordered) {
    const candidate = join(root, key, slug)
    if (!(await fs.stat(candidate).then((s) => s.isDirectory(), () => false))) continue
    repoCommon ??= await commonDir(repo, gitEnv)
    if (!repoCommon) return null
    const [common, isRoot] = await Promise.all([commonDir(candidate, gitEnv), isCheckoutRoot(candidate, gitEnv)])
    if (isRoot && common !== null && relative(common, repoCommon) === '') return candidate
  }
  return null
}

/**
 * Nombres ya usados en `<GROK_HOME>/worktrees/*` (de cualquier repo: sobra alguno, pero así nunca se pide uno que Grok
 * rechazaría). Vacío sin `GROK_HOME`.
 */
export async function grokTakenWorktreeSlugs(env: Env, platform?: NodeJS.Platform): Promise<string[]> {
  const root = grokWorktreesRoot(env, platform)
  if (!root) return []
  const names = await Promise.all((await subdirs(root)).map((key) => subdirs(join(root, key))))
  return Array.from(new Set(names.flat()))
}
