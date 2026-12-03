// Aviso de versión nueva vía GitHub Releases. Solo comprueba: la descarga e instalación (si se pide) van en
// `updateInstaller.ts`.
// La petición no lleva datos del usuario (ni token, ni identificador): solo Accept y User-Agent.

import type { UpdateCheckResult, UpdateInfo, UpdateOpenKind } from '@shared/types'

export const FIRST_CHECK_DELAY_MS = 15_000
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
export const REQUEST_TIMEOUT_MS = 10_000
export const MAX_NOTES_LENGTH = 2000

const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/
const PAGE_PREFIX = 'https://github.com/'
/** Descarga de un asset de GitHub Releases (la única URL que se descarga o se abre como descarga). */
export const DOWNLOAD_RE = /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//

/** `orquesta.releasesRepo` del package.json; null si falta o no tiene el formato `owner/nombre`. */
export function parseReleasesRepo(pkg: unknown): string | null {
  if (typeof pkg !== 'object' || pkg === null) return null
  const section = (pkg as Record<string, unknown>)['orquesta']
  if (typeof section !== 'object' || section === null) return null
  const repo = (section as Record<string, unknown>)['releasesRepo']
  return typeof repo === 'string' && REPO_RE.test(repo) ? repo : null
}

interface ParsedVersion {
  core: [number, number, number]
  pre: string[]
}

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

function parseVersion(raw: string): ParsedVersion | null {
  const m = VERSION_RE.exec(raw.trim())
  if (!m) return null
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] }
}

/** Quita la `v` del tag si la versión es válida; null si no lo es. */
export function normalizeVersion(raw: string): string | null {
  return parseVersion(raw) ? raw.trim().replace(/^v/, '') : null
}

function comparePre(a: string[], b: string[]): number {
  // Sin prerelease va por delante de cualquier prerelease (1.0.0 > 1.0.0-beta).
  if (a.length === 0 || b.length === 0) return Math.sign(b.length - a.length)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i]
    const y = b[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      const d = Number(x) - Number(y)
      if (d !== 0) return Math.sign(d)
    } else if (xn !== yn) {
      return xn ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

/** Semver numérico: <0, 0 o >0. null si alguna de las dos no es una versión. */
export function compareVersions(a: string, b: string): number | null {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) {
    const d = x.core[i]! - y.core[i]!
    if (d !== 0) return Math.sign(d)
  }
  return comparePre(x.pre, y.pre)
}

function assetMatches(name: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') return name.endsWith('-win-x64.zip')
  if (platform === 'darwin') return name.includes('-mac-')
  if (platform === 'linux') return name.endsWith('.AppImage')
  return false
}

/** Lee la respuesta de `/releases/latest`. Lanza un Error con el mensaje en español si no sirve. */
export function parseRelease(json: unknown, platform: NodeJS.Platform): UpdateInfo {
  if (typeof json !== 'object' || json === null) throw new Error('GitHub devolvió una respuesta que no se entiende.')
  const r = json as Record<string, unknown>
  const tag = typeof r['tag_name'] === 'string' ? r['tag_name'] : ''
  const version = normalizeVersion(tag)
  if (!version) throw new Error(`La última versión publicada tiene un tag que no es una versión: «${tag.slice(0, 40)}».`)
  const pageUrl = r['html_url']
  if (typeof pageUrl !== 'string' || !pageUrl.startsWith(PAGE_PREFIX)) {
    throw new Error('La página de la versión no es de github.com.')
  }
  let downloadUrl: string | null = null
  if (Array.isArray(r['assets'])) {
    for (const asset of r['assets'] as unknown[]) {
      if (typeof asset !== 'object' || asset === null) continue
      const a = asset as Record<string, unknown>
      const name = a['name']
      const url = a['browser_download_url']
      if (typeof name !== 'string' || typeof url !== 'string') continue
      if (assetMatches(name, platform) && DOWNLOAD_RE.test(url)) {
        downloadUrl = url
        break
      }
    }
  }
  const body = typeof r['body'] === 'string' ? r['body'] : ''
  const notes = body.length > MAX_NOTES_LENGTH ? `${body.slice(0, MAX_NOTES_LENGTH - 1)}…` : body
  const publishedAt = typeof r['published_at'] === 'string' ? r['published_at'] : null
  return { version, pageUrl, downloadUrl, notes, publishedAt }
}

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  json(): Promise<unknown>
}>

export interface UpdateCheckerDeps {
  /** `owner/nombre` o null (función desactivada: ninguna petición). */
  releasesRepo: string | null
  currentVersion: string
  platform: NodeJS.Platform
  fetch: FetchLike
  /** Ajuste `checkUpdates`: solo afecta a las comprobaciones automáticas. */
  isAutoEnabled(): boolean
  emitAvailable(result: UpdateCheckResult): void
  openExternal(url: string): Promise<void>
  /** ¿Se puede actualizar sola a esta versión? (ver `updateInstaller.ts`). Omitido = no. */
  canInstall?(update: UpdateInfo): boolean
  now?: () => Date
}

function httpError(status: number, headers: { get(name: string): string | null }): string {
  if (status === 404) return 'No hay versiones publicadas o el repo no es público.'
  if ((status === 403 || status === 429) && (headers.get('x-ratelimit-remaining') === '0' || status === 429)) {
    return 'GitHub ha limitado las consultas por ahora. Prueba más tarde.'
  }
  return `GitHub respondió con un error (${status}).`
}

export class UpdateChecker {
  private last: UpdateCheckResult | null = null
  private inFlight: Promise<UpdateCheckResult> | null = null
  private readonly notified = new Set<string>()
  private firstTimer: ReturnType<typeof setTimeout> | null = null
  private interval: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: UpdateCheckerDeps) {}

  get source(): string | null {
    return this.deps.releasesRepo
  }

  /** Última comprobación terminada (null si aún no hay ninguna). */
  get lastResult(): UpdateCheckResult | null {
    return this.last
  }

  /** Primera comprobación a los 15 s y luego cada 6 h (solo si el ajuste y el repo lo permiten). */
  start(): void {
    this.stop()
    this.firstTimer = setTimeout(() => {
      this.firstTimer = null
      void this.autoCheck()
      this.interval = setInterval(() => void this.autoCheck(), CHECK_INTERVAL_MS)
    }, FIRST_CHECK_DELAY_MS)
  }

  stop(): void {
    if (this.firstTimer) clearTimeout(this.firstTimer)
    if (this.interval) clearInterval(this.interval)
    this.firstTimer = null
    this.interval = null
  }

  private async autoCheck(): Promise<void> {
    if (!this.deps.releasesRepo || !this.deps.isAutoEnabled()) return
    const result = await this.check()
    const version = result.update?.version
    if (!version || this.notified.has(version)) return
    this.notified.add(version)
    try {
      this.deps.emitAvailable(result)
    } catch (error) {
      console.error('[updates] No se pudo avisar de la versión nueva:', error)
    }
  }

  /** Comprueba ahora. Nunca lanza: los fallos van en `error`. */
  check(): Promise<UpdateCheckResult> {
    if (!this.inFlight) {
      this.inFlight = this.run().finally(() => {
        this.inFlight = null
      })
    }
    return this.inFlight
  }

  private async run(): Promise<UpdateCheckResult> {
    const { releasesRepo: source, currentVersion: current } = this.deps
    const result = (update: UpdateInfo | null, error: string | null): UpdateCheckResult => ({
      current,
      source,
      update,
      error,
      checkedAt: (this.deps.now?.() ?? new Date()).toISOString(),
      canInstall: update ? this.installable(update) : false
    })
    if (!source) {
      this.last = result(null, null)
      return this.last
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      let response: Awaited<ReturnType<FetchLike>>
      try {
        response = await this.deps.fetch(`https://api.github.com/repos/${source}/releases/latest`, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Orquesta-App' },
          signal: controller.signal
        })
      } catch {
        throw new Error(
          controller.signal.aborted
            ? 'GitHub no respondió a tiempo.'
            : 'No se pudo conectar con GitHub. Revisa la conexión a internet.'
        )
      }
      if (!response.ok) throw new Error(httpError(response.status, response.headers))
      let json: unknown
      try {
        json = await response.json()
      } catch {
        throw new Error('GitHub devolvió una respuesta que no se entiende.')
      }
      const info = parseRelease(json, this.deps.platform)
      const cmp = compareVersions(info.version, current)
      this.last = result(cmp !== null && cmp > 0 ? info : null, null)
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : 'No se pudo comprobar si hay versión nueva.'
      this.last = result(null, message)
    } finally {
      clearTimeout(timer)
    }
    return this.last
  }

  private installable(update: UpdateInfo): boolean {
    try {
      return this.deps.canInstall?.(update) ?? false
    } catch (error) {
      console.error('[updates] No se pudo saber si se puede actualizar sola:', error)
      return false
    }
  }

  /** Abre en el navegador la descarga o la página de la última comprobación. */
  async open(kind: UpdateOpenKind): Promise<void> {
    const update = this.last?.update
    if (!update) throw new Error('No hay ninguna versión nueva que abrir.')
    const url = kind === 'download' ? (update.downloadUrl ?? update.pageUrl) : update.pageUrl
    if (!url.startsWith(PAGE_PREFIX)) throw new Error('Solo se abren enlaces de github.com.')
    await this.deps.openExternal(url)
  }
}
