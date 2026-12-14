// Subir y borrar copias: un solo `git push --no-verify --atomic --porcelain <url> <sha>:<ref>… :<ref>…` a la URL del
// remoto (no a su nombre: así no cuentan sus `push`/`mirror` configurados ni se tocan refs locales). Sin hooks
// (`--no-verify`: un `pre-push` de husky lanzaría los tests cada 5 min).
//
// Credenciales: las de git de la máquina. Con un remoto https de github.com y la `gh` de verdad, su ayudante solo en
// este comando (`-c credential.https://github.com.helper=` y `…=!"<gh>" auth git-credential`, antes del subcomando):
// el token pasa de `gh` a git por su tubería, sin pasar por Orquesta. Nunca se pregunta nada (`git.ts`).

import type { BackupProblem } from '@shared/backup'
import type { BackupGitRun } from './git'
import { redactSecrets } from './git'

export interface RefUpdate {
  sha: string
  ref: string
}

export interface PushInput {
  dir: string
  url: string
  updates: readonly RefUpdate[]
  deletes: readonly string[]
  /** `-c` del ayudante de `gh` (`ghCredentialConfig`), o vacío. */
  credentialConfig: readonly string[]
}

export type PushOutcome = { ok: true } | { ok: false; problem: Extract<BackupProblem, 'auth' | 'network' | 'rejected' | 'error'>; message: string }

/** `-c` del ayudante de credenciales de `gh` para github.com (lo mismo que `gh auth setup-git`, sin tocar `.gitconfig`). */
export function ghCredentialConfig(ghPath: string | null, url: string): string[] {
  if (!ghPath || !/^https:\/\/([^/@]+@)?github\.com\//i.test(url)) return []
  return ['credential.https://github.com.helper=', `credential.https://github.com.helper=!"${ghPath.replace(/"/g, '')}" auth git-credential`]
}

export function pushArgs(input: Pick<PushInput, 'url' | 'updates' | 'deletes'>): string[] {
  return [
    'push',
    '--no-verify',
    '--atomic',
    '--porcelain',
    '--no-follow-tags',
    '--no-signed',
    input.url,
    ...input.updates.map((u) => `${u.sha}:${u.ref}`),
    ...input.deletes.map((ref) => `:${ref}`)
  ]
}

/**
 * Qué pasó con un push fallido, por su salida (textos comprobados con GitHub real, §3.6):
 * - `auth`: sin sesión (`could not read Username`, `Authentication failed`, `Permission denied (publickey)`, 403).
 * - `network`: sin red o GitHub no responde.
 * - `rejected`: GitHub lo rechazó (push protection, una regla del repo, un archivo demasiado grande o `[rejected]`).
 * - `error`: lo demás.
 */
export function classifyPushError(output: string): { problem: Extract<BackupProblem, 'auth' | 'network' | 'rejected' | 'error'>; message: string } {
  const text = output.replace(/\r/g, '')
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const pick = (re: RegExp): string => redactSecrets(lines.find((l) => re.test(l)) ?? lines[0] ?? 'git push falló').slice(0, 300)
  if (/could not read (Username|Password)|Authentication failed|Permission denied \(publickey|terminal prompts disabled|HTTP 40[13]|requested URL returned error: 40[13]|Invalid username or (password|token)/i.test(text)) {
    return { problem: 'auth', message: pick(/Username|Authentication|Permission|40[13]|Invalid/i) }
  }
  if (/Could not resolve host|unable to access|Failed to connect|Connection (timed out|refused|reset)|Operation timed out|early EOF|unexpected disconnect|Could not read from remote repository/i.test(text)) {
    return { problem: 'network', message: pick(/resolve|access|connect|Connection|timed out|EOF|disconnect|Could not read/i) }
  }
  if (/GH0\d\d|push protection|secret|rule violations|declined|\[remote rejected\]|\[rejected\]|exceeds GitHub's file size limit|large files detected/i.test(text)) {
    return { problem: 'rejected', message: pick(/GH0|protection|secret|rule|declined|rejected|size|large/i) }
  }
  return { problem: 'error', message: pick(/error|fatal/i) }
}

/** Sube y borra en un solo push atómico. Nunca lanza por la red: lo devuelve clasificado. */
export async function pushRefs(git: BackupGitRun, input: PushInput): Promise<PushOutcome> {
  if (input.updates.length === 0 && input.deletes.length === 0) return { ok: true }
  let result
  try {
    result = await git(pushArgs(input), { cwd: input.dir, config: [...input.credentialConfig], timeoutMs: 5 * 60_000 })
  } catch (error) {
    const timedOut = (error as { timedOut?: boolean } | null)?.timedOut === true
    return { ok: false, problem: timedOut ? 'network' : 'error', message: redactSecrets(String((error as Error)?.message ?? error)) }
  }
  // Con `--porcelain`, una ref rechazada sale como `!\t<origen>:<ref>\t[motivo]`, aunque el código sea 0.
  const rejected = result.stdout.split('\n').some((line) => line.startsWith('!\t'))
  if (result.code === 0 && !rejected) return { ok: true }
  return { ok: false, ...classifyPushError(`${result.stdout}\n${result.stderr}`) }
}
