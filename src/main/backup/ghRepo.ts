// Lo que la copia pregunta a la `gh` de esta máquina (sin guardar tokens: `gh` usa su propia sesión):
// - `gh repo view <dueño/repo> --json visibility,viewerPermission,id,owner`: antes de cada push, sin caché.
// - `gh repo create <nombre> --private --source <repo> --remote origin` («Crear repo privado»), sin subir ramas.
// Su salida nunca se registra; los mensajes pasan por `redactTokens`.

import { isNameWithOwner } from '@shared/backup'
import type { BackupVisibility } from '@shared/backup'
import type { Env } from '../env/shellEnv'
import { commandFor, defaultRun, detailOf, ghQueryEnv, isNodeScript, redactTokens } from '../host/github'
import type { RunFn } from '../host/github'

export interface GhRepoInfo {
  id: string
  visibility: BackupVisibility
  viewerPermission: string
  owner: string
}

export type GhRepoView = { ok: true; repo: GhRepoInfo } | { ok: false; reason: 'no-gh' | 'not-found' | 'error'; message: string }

export interface GhRepoClient {
  /** La `gh` de esta máquina (null si no está). */
  cliPath(): Promise<string | null>
  /** ¿Es la `gh` de verdad (no un script de pruebas)? Solo entonces se usa como ayudante de credenciales de git. */
  isRealCli(path: string): boolean
  view(nameWithOwner: string): Promise<GhRepoView>
  /** Crea el repo privado y pone `origin`. Devuelve su `dueño/repo`. Lanza con el motivo. */
  createPrivate(name: string, sourceDir: string): Promise<string>
}

export interface GhRepoOptions {
  findCli(): Promise<string | null>
  getEnv(): Promise<Env>
  run?: RunFn
  nodePath?: string
  timeoutMs?: number
}

const VISIBILITIES = new Set(['PRIVATE', 'PUBLIC', 'INTERNAL'])

/** `gh repo view --json`: lo que importa, validado (null si no tiene esa forma). */
export function parseRepoView(stdout: string): GhRepoInfo | null {
  let json: unknown
  try {
    json = JSON.parse(stdout.trim())
  } catch {
    return null
  }
  if (!json || typeof json !== 'object') return null
  const o = json as Record<string, unknown>
  const visibility = typeof o.visibility === 'string' ? o.visibility.toUpperCase() : ''
  const owner = o.owner && typeof o.owner === 'object' ? (o.owner as Record<string, unknown>).login : undefined
  if (!VISIBILITIES.has(visibility) || typeof o.id !== 'string' || typeof owner !== 'string') return null
  return {
    id: o.id,
    visibility: visibility as BackupVisibility,
    viewerPermission: typeof o.viewerPermission === 'string' ? o.viewerPermission.toUpperCase() : '',
    owner
  }
}

/** Nombre de repo de GitHub a partir de una carpeta (`[A-Za-z0-9._-]`, sin empezar por punto). */
export function githubRepoName(folder: string): string {
  const name = folder
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+|-+$/g, '')
    .slice(0, 100)
  return name || 'repo'
}

export function createGhRepoClient(options: GhRepoOptions): GhRepoClient {
  const run = options.run ?? defaultRun
  const timeout = options.timeoutMs ?? 30_000
  const exec = async (cli: string, args: string[]): ReturnType<RunFn> => {
    const cmd = commandFor(cli, args, options.nodePath)
    const env = { ...ghQueryEnv(await options.getEnv()), ...cmd.extraEnv }
    return run(cmd.file, cmd.args, { timeout, env })
  }
  return {
    cliPath: () => options.findCli(),
    isRealCli: (path) => !isNodeScript(path),
    async view(nameWithOwner) {
      if (!isNameWithOwner(nameWithOwner)) return { ok: false, reason: 'error', message: 'Repo no válido.' }
      const cli = await options.findCli()
      if (!cli) return { ok: false, reason: 'no-gh', message: 'No se encontró GitHub CLI (gh) en esta máquina.' }
      try {
        const r = await exec(cli, ['repo', 'view', nameWithOwner, '--json', 'visibility,viewerPermission,id,owner'])
        if (r.code === 0) {
          const repo = parseRepoView(r.stdout)
          if (repo) return { ok: true, repo }
          return { ok: false, reason: 'error', message: 'GitHub CLI devolvió algo que no se entiende.' }
        }
        const detail = detailOf(r.stderr) || detailOf(r.stdout)
        const notFound = /Could not resolve to a Repository|not found|HTTP 404/i.test(`${r.stderr}${r.stdout}`)
        return { ok: false, reason: notFound ? 'not-found' : 'error', message: redactTokens(detail || 'GitHub CLI falló.') }
      } catch (error) {
        return { ok: false, reason: 'error', message: redactTokens(detailOf(String((error as Error)?.message ?? error))) }
      }
    },
    async createPrivate(name, sourceDir) {
      const cli = await options.findCli()
      if (!cli) throw new Error('No se encontró GitHub CLI (gh) en esta máquina.')
      const repoName = githubRepoName(name)
      const r = await exec(cli, ['repo', 'create', repoName, '--private', '--source', sourceDir, '--remote', 'origin'])
      if (r.code !== 0) {
        const detail = detailOf(r.stderr) || detailOf(r.stdout)
        throw new Error(redactTokens(detail ? `No se pudo crear el repo: ${detail}` : 'No se pudo crear el repo.'))
      }
      const url = /https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)/.exec(`${r.stdout}\n${r.stderr}`)
      return url ? url[1]!.replace(/\.git$/, '') : repoName
    }
  }
}
