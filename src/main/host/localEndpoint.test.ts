import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listenExclusive, localEndpoint } from './localEndpoint'

describe('localEndpoint', () => {
  it('Windows: un pipe por carpeta de datos, sin distinguir mayúsculas ni separadores', () => {
    const a = localEndpoint('C:\\Users\\ana\\AppData\\Roaming\\Orquesta', 'win32')
    expect(a).toMatch(/^\\\\\.\\pipe\\orquesta-host-[0-9a-f]{16}$/)
    expect(localEndpoint('c:/users/ANA/AppData/Roaming/Orquesta/', 'win32')).toBe(a)
    expect(localEndpoint('C:\\Users\\ana\\AppData\\Roaming\\orquesta-dev', 'win32')).not.toBe(a)
  })

  it('macOS y Linux: host.sock dentro de la carpeta de datos', () => {
    expect(localEndpoint('/home/ana/.config/Orquesta', 'linux')).toBe('/home/ana/.config/Orquesta/host.sock')
  })
})

describe.runIf(process.platform === 'win32')('listenExclusive (pipe real)', () => {
  let base: string
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-endpoint-')))
  })
  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('un segundo servidor en el mismo pipe recibe EADDRINUSE; al cerrar el primero, vale', async () => {
    const endpoint = localEndpoint(base)
    const first = createServer()
    await listenExclusive(first, endpoint)
    const second = createServer()
    await expect(listenExclusive(second, endpoint)).rejects.toMatchObject({ code: 'EADDRINUSE' })
    await new Promise<void>((r) => first.close(() => r()))
    await listenExclusive(second, endpoint)
    await new Promise<void>((r) => second.close(() => r()))
  })
})
