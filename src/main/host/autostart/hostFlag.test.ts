import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_CONFIG_FILE, ensureHostIdentity } from '../hostLock'
import { AutostartFlag } from './hostFlag'

let base: string

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-autostart-')))
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('AutostartFlag', () => {
  it('sin decidir cuenta como no; al cambiarlo se guarda en host.json', async () => {
    await ensureHostIdentity(base, 'torre')
    const flag = await AutostartFlag.load(base)
    expect(flag.get()).toEqual({ enabled: null })
    expect(flag.enabled).toBe(false)
    expect(await flag.set(true)).toEqual({ enabled: true })
    expect(flag.enabled).toBe(true)
    const saved = JSON.parse(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8')) as Record<string, unknown>
    expect(saved['autostart']).toEqual({ enabled: true })
    expect(saved['name']).toBe('torre')
    expect((await AutostartFlag.load(base)).enabled).toBe(true)
  })

  it('host.json roto: sin decidir al cargar y el cambio falla sin pisarlo', async () => {
    writeFileSync(join(base, HOST_CONFIG_FILE), '{roto')
    const flag = await AutostartFlag.load(base)
    expect(flag.get()).toEqual({ enabled: null })
    await expect(flag.set(true)).rejects.toThrow(/no se entiende/)
    expect(flag.enabled).toBe(false)
  })
})
