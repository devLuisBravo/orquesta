// Remoto de push de una rama y su `dueño/repo` de GitHub, con un solo `git config --get-regexp`:
// `branch.<r>.pushRemote` → `remote.pushDefault` → `branch.<r>.remote` → `origin`. La URL es la configurada
// (`remote.<r>.pushurl` o `.url`), tal cual: solo vale github.com por https o ssh.

import { parseGithubRemote } from '@shared/backup'
import type { BackupGitRun } from './git'

export interface RepoRemote {
  /** Nombre del remoto (`origin`). */
  name: string
  /** URL de push configurada (git aplica sus `insteadOf` al usarla). */
  url: string
  /** `dueño/repo` si es de github.com; null si es de otro host. */
  nameWithOwner: string | null
}

const CONFIG_PATTERN = '^(branch\\..*\\.(pushremote|remote)|remote\\.pushdefault|remote\\..*\\.(url|pushurl))$'

/** `git config -z --get-regexp`: `clave\nvalor\0` por entrada (la clave en minúsculas salvo la subsección). */
export function parseConfigZ(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const entry of text.split('\0')) {
    if (entry === '') continue
    const nl = entry.indexOf('\n')
    const key = nl < 0 ? entry : entry.slice(0, nl)
    const value = nl < 0 ? '' : entry.slice(nl + 1)
    // La primera gana como en git… salvo que git usa la última: se sobrescribe.
    out.set(key, value)
  }
  return out
}

/** Clave de una variable con subsección: la sección y la variable en minúsculas, la subsección tal cual. */
function subKey(section: string, sub: string, variable: string): string {
  return `${section}.${sub}.${variable}`
}

export function pickPushRemote(config: Map<string, string>, branch: string | null): RepoRemote | null {
  const name =
    (branch ? config.get(subKey('branch', branch, 'pushremote')) : undefined) ??
    config.get('remote.pushdefault') ??
    (branch ? config.get(subKey('branch', branch, 'remote')) : undefined) ??
    'origin'
  // `branch.x.remote = .` es el propio repo: no hay remoto.
  if (name === '.' || name === '') return null
  const url = config.get(subKey('remote', name, 'pushurl')) ?? config.get(subKey('remote', name, 'url'))
  if (!url) return null
  return { name, url, nameWithOwner: parseGithubRemote(url) }
}

/** El remoto de push de esa rama (o de `origin`); null si no hay ninguno. */
export async function resolvePushRemote(git: BackupGitRun, dir: string, branch: string | null): Promise<RepoRemote | null> {
  const result = await git(['config', '-z', '--get-regexp', CONFIG_PATTERN], { cwd: dir })
  // Código 1: ninguna clave (sin remotos).
  if (result.code !== 0) return null
  return pickPushRemote(parseConfigZ(result.stdout), branch)
}
