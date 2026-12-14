// Copias en GitHub desde cualquier máquina (`docs/plan-copia-continua.md` §2.8):
// - Listar: `git ls-remote <url> refs/orquesta/backup/*`, sin descargar nada ni crear refs.
// - Recuperar como rama nueva: `git fetch --no-write-fetch-head --no-tags <url> <ref>` (trae solo esa copia, sin tocar
//   `FETCH_HEAD`) y `git branch recuperado/… <sha>`. La carpeta, la rama actual y el índice no se tocan.
// - Borrar: un push atómico con `:ref` por cada una.

import { machineRefKey, parseBackupRef, restoreBranchName } from '@shared/backup'
import type { BackupCopy, BackupRestoreResult } from '@shared/backup'
import type { BackupGitRun } from './git'
import { gitOk } from './git'
import { pushRefs } from './push'

export const BACKUP_REF_PATTERN = 'refs/orquesta/backup/*'

/** `ls-remote`: `<sha>\t<ref>` por línea → copias válidas, de la más nueva a la más vieja. */
export function parseLsRemote(text: string, thisMachineId: string | null): BackupCopy[] {
  const own = thisMachineId ? machineRefKey(thisMachineId) : null
  const copies: BackupCopy[] = []
  for (const line of text.split(/\r?\n/)) {
    const [sha, ref] = line.split('\t')
    if (!sha || !ref || !/^[0-9a-f]{40,64}$/.test(sha)) continue
    const parsed = parseBackupRef(ref)
    if (!parsed) continue
    copies.push({
      ref,
      sha,
      machineKey: parsed.machineKey,
      thisMachine: parsed.machineKey === own,
      branch: parsed.branch,
      date: parsed.date.toISOString()
    })
  }
  return copies.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.ref < b.ref ? -1 : 1))
}

export async function listRemoteCopies(
  git: BackupGitRun,
  dir: string,
  url: string,
  thisMachineId: string | null,
  credentialConfig: readonly string[]
): Promise<BackupCopy[]> {
  const out = await gitOk(git, ['ls-remote', '--refs', url, BACKUP_REF_PATTERN], {
    cwd: dir,
    config: [...credentialConfig],
    timeoutMs: 60_000
  })
  return parseLsRemote(out, thisMachineId)
}

async function branchExists(git: BackupGitRun, dir: string, name: string): Promise<boolean> {
  const result = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { cwd: dir })
  return result.code === 0
}

/** «Rama nueva»: trae la copia y crea `recuperado/…` (con `-2`, `-3`… si ya existe). No toca la carpeta. */
export async function restoreAsBranch(
  git: BackupGitRun,
  dir: string,
  url: string,
  copy: Pick<BackupCopy, 'ref' | 'sha'>,
  credentialConfig: readonly string[]
): Promise<BackupRestoreResult> {
  const parsed = parseBackupRef(copy.ref)
  if (!parsed) throw new Error('Esa no es una copia de Orquesta.')
  await gitOk(git, ['fetch', '--no-write-fetch-head', '--no-tags', '--no-recurse-submodules', url, copy.ref], {
    cwd: dir,
    config: [...credentialConfig],
    timeoutMs: 5 * 60_000
  })
  const type = await git(['cat-file', '-t', copy.sha], { cwd: dir })
  if (type.code !== 0 || type.stdout.trim() !== 'commit') throw new Error('No se pudo traer la copia de GitHub.')
  const base = restoreBranchName(parsed)
  let name = base
  for (let n = 2; await branchExists(git, dir, name); n++) {
    if (n > 50) throw new Error('Ya hay demasiadas ramas recuperadas con ese nombre.')
    name = `${base}-${n}`
  }
  await gitOk(git, ['check-ref-format', '--branch', name], { cwd: dir })
  await gitOk(git, ['branch', '--no-track', name, copy.sha], { cwd: dir })
  return { branch: name }
}

/** Borra esas copias del remoto (un borrado de una que ya no existe no es error). */
export async function deleteRemoteCopies(
  git: BackupGitRun,
  dir: string,
  url: string,
  refs: readonly string[],
  credentialConfig: readonly string[]
): Promise<void> {
  const valid = refs.filter((ref) => parseBackupRef(ref) !== null)
  if (valid.length === 0) return
  const outcome = await pushRefs(git, { dir, url, updates: [], deletes: valid, credentialConfig })
  if (!outcome.ok) throw new Error(outcome.message)
}
