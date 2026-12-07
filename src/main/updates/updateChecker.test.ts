import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse as parseYaml } from 'yaml'
import type { UpdateCheckResult } from '@shared/types'
import {
  CHECK_INTERVAL_MS,
  compareVersions,
  FIRST_CHECK_DELAY_MS,
  MAX_NOTES_LENGTH,
  parseRelease,
  parseReleasesRepo,
  UpdateChecker,
  type FetchLike,
  type UpdateCheckerDeps
} from './updateChecker'

const REPO = 'acme/orquesta-releases'

function release(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: 'v1.2.0',
    html_url: `https://github.com/${REPO}/releases/tag/v1.2.0`,
    body: 'Novedades',
    published_at: '2026-12-01T10:00:00Z',
    assets: [
      { name: 'Orquesta-1.2.0-mac-arm64.zip', browser_download_url: `https://github.com/${REPO}/releases/download/v1.2.0/Orquesta-1.2.0-mac-arm64.zip` },
      { name: 'Orquesta-1.2.0-win-x64.zip', browser_download_url: `https://github.com/${REPO}/releases/download/v1.2.0/Orquesta-1.2.0-win-x64.zip` },
      { name: 'Orquesta-1.2.0.AppImage', browser_download_url: `https://github.com/${REPO}/releases/download/v1.2.0/Orquesta-1.2.0.AppImage` }
    ],
    ...overrides
  }
}

function okResponse(json: unknown): Awaited<ReturnType<FetchLike>> {
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => json }
}

function statusResponse(status: number, headers: Record<string, string> = {}): Awaited<ReturnType<FetchLike>> {
  return { ok: false, status, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, json: async () => ({}) }
}

function makeChecker(overrides: Partial<UpdateCheckerDeps> = {}) {
  const fetch = vi.fn<FetchLike>(async () => okResponse(release()))
  const emitAvailable = vi.fn<(r: UpdateCheckResult) => void>()
  const openExternal = vi.fn(async (_url: string) => {})
  const checker = new UpdateChecker({
    releasesRepo: REPO,
    currentVersion: '1.0.1',
    platform: 'win32',
    fetch,
    isAutoEnabled: () => true,
    emitAvailable,
    openExternal,
    ...overrides
  })
  return { checker, fetch: (overrides.fetch as typeof fetch | undefined) ?? fetch, emitAvailable, openExternal }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('compareVersions', () => {
  it('compara por números, con o sin v', () => {
    expect(compareVersions('v1.0.10', '1.0.9')).toBe(1)
    expect(compareVersions('1.0.9', 'v1.0.10')).toBe(-1)
    expect(compareVersions('v2.0.0', '1.99.99')).toBe(1)
  })
  it('iguales', () => {
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
  })
  it('una prerelease va por detrás de su versión final', () => {
    expect(compareVersions('1.2.0-beta.1', '1.2.0')).toBe(-1)
    expect(compareVersions('1.2.0-beta.2', '1.2.0-beta.1')).toBe(1)
    expect(compareVersions('1.2.0-beta.1', '1.1.9')).toBe(1)
  })
  it('basura: null', () => {
    expect(compareVersions('latest', '1.0.0')).toBeNull()
    expect(compareVersions('1.0', '1.0.0')).toBeNull()
    expect(compareVersions('1.0.0', '')).toBeNull()
  })
})

describe('parseReleasesRepo', () => {
  it('acepta owner/nombre y rechaza el resto', () => {
    expect(parseReleasesRepo({ orquesta: { releasesRepo: 'acme/orq.releases_1' } })).toBe('acme/orq.releases_1')
    expect(parseReleasesRepo({ orquesta: { releasesRepo: null } })).toBeNull()
    expect(parseReleasesRepo({ orquesta: { releasesRepo: '../x' } })).toBeNull()
    expect(parseReleasesRepo({ orquesta: { releasesRepo: 'a/b/c' } })).toBeNull()
    expect(parseReleasesRepo({})).toBeNull()
    expect(parseReleasesRepo(null)).toBeNull()
  })
})

describe('parseRelease', () => {
  it('elige el asset de cada plataforma', () => {
    expect(parseRelease(release(), 'win32').downloadUrl).toMatch(/-win-x64\.zip$/)
    expect(parseRelease(release(), 'darwin').downloadUrl).toMatch(/-mac-arm64\.zip$/)
    expect(parseRelease(release(), 'linux').downloadUrl).toMatch(/\.AppImage$/)
    expect(parseRelease(release({ assets: [] }), 'win32').downloadUrl).toBeNull()
  })
  it('quita la v y lee fecha y notas', () => {
    const info = parseRelease(release(), 'win32')
    expect(info.version).toBe('1.2.0')
    expect(info.notes).toBe('Novedades')
    expect(info.publishedAt).toBe('2026-12-01T10:00:00Z')
  })
  it('rechaza una página que no es de github.com', () => {
    expect(() => parseRelease(release({ html_url: 'https://evil.example/x' }), 'win32')).toThrow(/github\.com/)
  })
  it('ignora una descarga que no es de github.com/.../releases/download/', () => {
    const info = parseRelease(
      release({ assets: [{ name: 'Orquesta-1.2.0-win-x64.zip', browser_download_url: 'https://evil.example/a-win-x64.zip' }] }),
      'win32'
    )
    expect(info.downloadUrl).toBeNull()
  })
  it('recorta las notas', () => {
    const info = parseRelease(release({ body: 'x'.repeat(5000) }), 'win32')
    expect(info.notes.length).toBe(MAX_NOTES_LENGTH)
  })
  it('respuesta rara: lanza', () => {
    expect(() => parseRelease('hola', 'win32')).toThrow()
    expect(() => parseRelease(release({ tag_name: 'latest' }), 'win32')).toThrow()
  })
})

describe('UpdateChecker.check', () => {
  it('pide /releases/latest sin datos del usuario y avisa si es mayor', async () => {
    const { checker, fetch } = makeChecker()
    const result = await checker.check()
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe(`https://api.github.com/repos/${REPO}/releases/latest`)
    expect(init.headers).toEqual({ Accept: 'application/vnd.github+json', 'User-Agent': 'Orquesta-App' })
    expect(result).toMatchObject({ current: '1.0.1', source: REPO, error: null, update: { version: '1.2.0' } })
  })
  it('misma versión o menor: sin aviso', async () => {
    const { checker } = makeChecker({ currentVersion: '1.2.0' })
    expect((await checker.check()).update).toBeNull()
  })
  it('404 → error en español', async () => {
    const { checker } = makeChecker({ fetch: vi.fn<FetchLike>(async () => statusResponse(404)) })
    const result = await checker.check()
    expect(result.update).toBeNull()
    expect(result.error).toBe('No hay versiones publicadas o el repo no es público.')
  })
  it('límite de la API → error', async () => {
    const { checker } = makeChecker({ fetch: vi.fn<FetchLike>(async () => statusResponse(403, { 'x-ratelimit-remaining': '0' })) })
    expect((await checker.check()).error).toMatch(/limitado/)
  })
  it('red caída → error, sin lanzar', async () => {
    const { checker } = makeChecker({
      fetch: vi.fn<FetchLike>(async () => {
        throw new TypeError('fetch failed')
      })
    })
    const result = await checker.check()
    expect(result.error).toMatch(/No se pudo conectar con GitHub/)
  })
  it('JSON raro → error', async () => {
    const { checker } = makeChecker({
      fetch: vi.fn<FetchLike>(async () => ({ ...okResponse(null), json: async () => Promise.reject(new SyntaxError('x')) }))
    })
    expect((await checker.check()).error).toMatch(/no se entiende/)
  })
  it('canInstall: lo decide la dependencia y solo con versión nueva; sin ella, false; lastResult guarda la última', async () => {
    const canInstall = vi.fn(() => true)
    const { checker } = makeChecker({ canInstall })
    expect(checker.lastResult).toBeNull()
    const result = await checker.check()
    expect(result.canInstall).toBe(true)
    expect(canInstall).toHaveBeenCalledWith(expect.objectContaining({ version: '1.2.0' }))
    expect(checker.lastResult).toBe(result)
    expect((await makeChecker({ canInstall, currentVersion: '1.2.0' }).checker.check()).canInstall).toBe(false)
    expect((await makeChecker().checker.check()).canInstall).toBe(false)
    const throwing = makeChecker({
      canInstall: () => {
        throw new Error('x')
      }
    })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await throwing.checker.check()).canInstall).toBe(false)
    spy.mockRestore()
  })
  it('releasesRepo null → ninguna petición', async () => {
    const { checker, fetch } = makeChecker({ releasesRepo: null })
    const result = await checker.check()
    expect(fetch).not.toHaveBeenCalled()
    expect(result).toMatchObject({ source: null, update: null, error: null })
  })
})

describe('UpdateChecker.open', () => {
  it('abre la URL de la última comprobación', async () => {
    const { checker, openExternal } = makeChecker()
    await expect(checker.open('download')).rejects.toThrow()
    await checker.check()
    await checker.open('download')
    await checker.open('page')
    expect(openExternal.mock.calls.map((c) => c[0])).toEqual([
      `https://github.com/${REPO}/releases/download/v1.2.0/Orquesta-1.2.0-win-x64.zip`,
      `https://github.com/${REPO}/releases/tag/v1.2.0`
    ])
  })
})

describe('UpdateChecker: programación', () => {
  it('15 s tras arrancar y cada 6 h; un solo aviso por versión', async () => {
    vi.useFakeTimers()
    const { checker, fetch, emitAvailable } = makeChecker()
    checker.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1)
    expect(fetch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(emitAvailable).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(emitAvailable).toHaveBeenCalledTimes(1)
    // Otra versión más nueva: se avisa una vez más.
    fetch.mockImplementation(async () => okResponse(release({ tag_name: 'v1.3.0' })))
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    expect(emitAvailable).toHaveBeenCalledTimes(2)
    expect(emitAvailable.mock.calls[1]![0].update?.version).toBe('1.3.0')
    checker.stop()
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('con checkUpdates desactivado no comprueba solo, pero sí a mano', async () => {
    vi.useFakeTimers()
    const { checker, fetch, emitAvailable } = makeChecker({ isAutoEnabled: () => false })
    checker.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + CHECK_INTERVAL_MS)
    expect(fetch).not.toHaveBeenCalled()
    expect((await checker.check()).update?.version).toBe('1.2.0')
    expect(emitAvailable).not.toHaveBeenCalled()
    checker.stop()
  })

  it('sin releasesRepo no programa peticiones', async () => {
    vi.useFakeTimers()
    const { checker, fetch } = makeChecker({ releasesRepo: null })
    checker.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + CHECK_INTERVAL_MS * 2)
    expect(fetch).not.toHaveBeenCalled()
    checker.stop()
  })

  it('tiempo límite de 10 s: aborta y da error', async () => {
    vi.useFakeTimers()
    const { checker } = makeChecker({
      fetch: vi.fn<FetchLike>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')))
          })
      )
    })
    const pending = checker.check()
    await vi.advanceTimersByTimeAsync(10_000)
    expect((await pending).error).toBe('GitHub no respondió a tiempo.')
  })
})

describe('nombre del ZIP de Windows', () => {
  it('el artifactName de electron-builder.yml lo encuentra parseRelease', () => {
    const builder = parseYaml(readFileSync(join(__dirname, '../../../electron-builder.yml'), 'utf8')) as {
      win: { artifactName: string }
    }
    const name = builder.win.artifactName.replace('${productName}', 'Orquesta').replace('${version}', '1.2.0').replace('${arch}', 'x64').replace('${ext}', 'zip')
    const url = `https://github.com/${REPO}/releases/download/v1.2.0/${name}`
    const info = parseRelease(release({ assets: [{ name, browser_download_url: url }] }), 'win32')
    expect(info.downloadUrl).toBe(url)
  })
})
