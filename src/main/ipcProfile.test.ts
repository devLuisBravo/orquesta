// Canales del visor del «Perfil» (`profile:*`) y de las páginas de inicio de sesión (`github:open-device` y
// `account:open-device`): solo de nuestra ventana, validados con zod; la página, solo https de github.com o de los
// dominios de inicio de sesión de cada proveedor (con Electron de mentira).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIENT_INVOKE } from '@shared/ipc'
import type { IpcResult } from '@shared/ipc'
import type { ClientProfile } from '@shared/types'

type Handler = (event: unknown, ...args: unknown[]) => Promise<IpcResult<unknown>>
const handlers = vi.hoisted(() => new Map<string, (event: unknown, ...args: unknown[]) => unknown>())
const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => undefined))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(channel, fn),
    on: () => undefined
  },
  clipboard: {},
  dialog: {},
  nativeTheme: {},
  shell: { openExternal }
}))

const { accountDeviceUrlToOpen, githubDeviceUrlToOpen, registerProfileAndGithubIpc } = await import('./ipc')

const frame = {}
const window = { isDestroyed: () => false, webContents: { id: 7, mainFrame: frame } }
const fromWindow = { sender: { id: 7 }, senderFrame: frame }

let profile: ClientProfile
const store = {
  getProfile: vi.fn(() => ({ ...profile })),
  setProfileAlias: vi.fn((alias: string | null) => (profile = { alias })) as (alias: string | null) => ClientProfile
}

function call(channel: string, ...args: unknown[]): Promise<IpcResult<unknown>> {
  const handler = handlers.get(channel) as Handler | undefined
  if (!handler) throw new Error(`Sin handler para ${channel}`)
  return handler(fromWindow, ...args)
}

beforeEach(() => {
  handlers.clear()
  openExternal.mockClear()
  vi.mocked(store.setProfileAlias).mockClear()
  profile = { alias: null }
  registerProfileAndGithubIpc({ getWindow: () => window as never, profile: store })
})

describe('profile:*', () => {
  it('lee y guarda el alias (recortado; vacío o null, sin alias)', async () => {
    expect([...handlers.keys()].sort()).toEqual(
      [
        CLIENT_INVOKE.accountOpenDevice,
        CLIENT_INVOKE.githubOpenDevice,
        CLIENT_INVOKE.profileGet,
        CLIENT_INVOKE.profileSet
      ].sort()
    )
    expect(await call(CLIENT_INVOKE.profileGet)).toEqual({ ok: true, value: { alias: null } })
    expect(await call(CLIENT_INVOKE.profileSet, '  Luis ')).toEqual({ ok: true, value: { alias: 'Luis' } })
    expect(store.setProfileAlias).toHaveBeenLastCalledWith('Luis')
    expect(await call(CLIENT_INVOKE.profileSet, '')).toEqual({ ok: true, value: { alias: null } })
    expect(await call(CLIENT_INVOKE.profileSet, null)).toEqual({ ok: true, value: { alias: null } })
    expect(await call(CLIENT_INVOKE.profileGet)).toEqual({ ok: true, value: { alias: null } })
  })

  it('datos no válidos: no llega nada a client.json', async () => {
    for (const args of [['x'.repeat(41)], ['a\nb'], [42], [], ['Luis', 'de más']]) {
      const result = await call(CLIENT_INVOKE.profileSet, ...args)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/^Datos no válidos/)
    }
    expect(store.setProfileAlias).not.toHaveBeenCalled()
  })

  it('de otra ventana: rechazado', async () => {
    const handler = handlers.get(CLIENT_INVOKE.profileSet) as Handler
    expect(await handler({ sender: { id: 8 }, senderFrame: frame }, 'Luis')).toEqual({ ok: false, error: 'Origen no permitido' })
    expect(store.setProfileAlias).not.toHaveBeenCalled()
  })
})

describe('github:open-device', () => {
  it('abre en el navegador de este equipo la página de github.com (normalizada)', async () => {
    expect(await call(CLIENT_INVOKE.githubOpenDevice, 'https://github.com/login/device')).toEqual({ ok: true, value: undefined })
    expect(openExternal).toHaveBeenCalledWith('https://github.com/login/device')
    expect(githubDeviceUrlToOpen('https://GitHub.com/login/device')).toBe('https://github.com/login/device')
  })

  it('cualquier otra cosa, ni se abre', async () => {
    for (const url of [
      'http://github.com/login/device',
      'https://github.com.evil.example/login/device',
      'https://evil.example/?u=https://github.com/login/device',
      'https://user@github.com/login/device',
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      'github.com/login/device',
      42
    ]) {
      expect((await call(CLIENT_INVOKE.githubOpenDevice, url)).ok).toBe(false)
    }
    expect(openExternal).not.toHaveBeenCalled()
    expect(() => githubDeviceUrlToOpen('https://gist.github.io/')).toThrow('Solo se abren páginas https de github.com.')
  })
})

describe('account:open-device', () => {
  it('abre la página de inicio de sesión de un proveedor (normalizada)', async () => {
    const url = 'https://accounts.x.ai/oauth2/device?user_code=ABCD-1234'
    expect(await call(CLIENT_INVOKE.accountOpenDevice, url)).toEqual({ ok: true, value: undefined })
    expect(openExternal).toHaveBeenCalledWith(url)
    expect(accountDeviceUrlToOpen('https://Auth.X.ai/device')).toBe('https://auth.x.ai/device')
  })

  it('cualquier otra cosa, ni se abre', async () => {
    for (const url of [
      'http://accounts.x.ai/oauth2/device',
      'https://accounts.x.ai.evil.example/oauth2/device',
      'https://evil.example/?u=https://accounts.x.ai/',
      'https://user@accounts.x.ai/oauth2/device',
      'https://accounts.x.ai:8443/oauth2/device',
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      42
    ]) {
      expect((await call(CLIENT_INVOKE.accountOpenDevice, url)).ok).toBe(false)
    }
    expect(openExternal).not.toHaveBeenCalled()
  })
})
