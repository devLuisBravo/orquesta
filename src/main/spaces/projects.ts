// Alta de proyectos en un space: crear una carpeta nueva con `git init` o añadir una existente.
// Las rutas salen siempre de main (nombre validado o diálogo nativo); el renderer nunca manda una.

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseProjectName } from '@shared/schemas'
import type { Env } from '../env/shellEnv'
import { isGitRepo } from './scanRepos'

const GIT_INIT_TIMEOUT_MS = 15000
const PENDING_TTL_MS = 10 * 60 * 1000

/** `git init` con el git del PATH resuelto de la app. Lanza un Error en español si falla. */
export function gitInit(dir: string, env?: Env): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      ['init', '-q'],
      { cwd: dir, env, timeout: GIT_INIT_TIMEOUT_MS, encoding: 'utf8', windowsHide: true },
      (error, _stdout, stderr) => {
        if (!error) return resolvePromise()
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return reject(new Error('No se encontró git. Instálalo y reinicia Orquesta.'))
        }
        const detail = (stderr ?? '').trim() || error.message
        reject(new Error(`No se pudo ejecutar git init: ${detail}`))
      }
    )
  })
}

/**
 * Crea `<spaceRoot>/<nombre>` (el nombre se valida aquí) y hace `git init`. Devuelve la ruta.
 * Si `git init` falla, borra la carpeta que acaba de crear (estaba vacía).
 */
export async function createProjectFolder(
  spaceRoot: string,
  rawName: string,
  init: (dir: string) => Promise<void>
): Promise<string> {
  const name = parseProjectName(rawName)
  const root = resolve(spaceRoot)
  const target = join(root, name)
  // Defensa extra: el nombre validado no puede salir de la carpeta del space.
  if (dirname(target) !== root) throw new Error('Nombre de repositorio no válido.')
  try {
    await fs.mkdir(target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') throw new Error(`Ya existe «${name}» en la carpeta del space.`, { cause: error })
    if (code === 'ENOENT') throw new Error(`No existe la carpeta del space: ${root}`, { cause: error })
    if (code === 'EACCES' || code === 'EPERM') {
      throw new Error(`Sin permiso para crear carpetas en ${root}`, { cause: error })
    }
    throw error
  }
  try {
    await init(target)
  } catch (error) {
    await fs.rm(target, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  return target
}

/** El repo más cercano que contiene a `dir` (sin contar `dir`), o null. */
export async function findParentRepo(dir: string): Promise<string | null> {
  let current = resolve(dir)
  for (;;) {
    const parent = dirname(current)
    if (parent === current) return null
    if (await isGitRepo(parent)) return parent
    current = parent
  }
}

export interface PendingInit {
  spaceId: string
  path: string
}

/**
 * La carpeta elegida en el diálogo de main mientras el renderer pide confirmación para `git init`.
 * Solo hay una a la vez; el token es de un solo uso y caduca a los 10 minutos.
 */
export class PendingInitStore {
  private pending: (PendingInit & { token: string; expiresAt: number }) | null = null

  constructor(private readonly now: () => number = Date.now) {}

  put(entry: PendingInit): string {
    const token = randomUUID()
    this.pending = { ...entry, token, expiresAt: this.now() + PENDING_TTL_MS }
    return token
  }

  take(token: string): PendingInit | null {
    const p = this.pending
    if (!p || p.token !== token) return null
    this.pending = null
    if (this.now() > p.expiresAt) return null
    return { spaceId: p.spaceId, path: p.path }
  }
}
