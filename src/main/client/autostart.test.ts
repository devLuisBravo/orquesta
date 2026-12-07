import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostAutostart } from '@shared/types'
import { WINDOWS_RUN_NAME } from '../host/autostart/windows'
import type { WindowsLaunchItem, WindowsLoginItem } from '../host/autostart/windows'
import {
  AUTOSTART_ENV,
  AutostartController,
  UNSUPPORTED_DEV_MESSAGE,
  UNSUPPORTED_ENV_MESSAGE,
  UNSUPPORTED_PLATFORM_MESSAGE,
  UNSUPPORTED_PROFILE_MESSAGE,
  autostartSupport,
  runHostOnly
} from './autostart'
import type { AutostartDeps } from './autostart'
import type { InstallKind } from './clientStore'

const EXE = 'C:\\Orquesta portátil\\Orquesta.exe'
const DATA = 'C:\\Users\\yo\\AppData\\Roaming\\Orquesta'

/** La clave Run falsa: lo que se escribe y lo que Windows tiene desactivado en «Aplicaciones de arranque». */
function fakeLoginItems(initial: WindowsLaunchItem[] = []) {
  const items = [...initial]
  const writes: WindowsLoginItem[] = []
  return {
    items,
    writes,
    api: {
      get: vi.fn(() => ({ openAtLogin: items.length > 0, launchItems: items.map((i) => ({ ...i })) })),
      set: vi.fn((item: WindowsLoginItem) => {
        writes.push(item)
        const i = items.findIndex((x) => x.name === item.name)
        if (i >= 0) items.splice(i, 1)
        if (item.openAtLogin) items.push({ name: item.name, path: item.path, args: item.args, scope: 'user', enabled: item.enabled })
      })
    }
  }
}

function setup(
  options: {
    enabled?: boolean | null
    installKind?: InstallKind
    answered?: boolean
    items?: WindowsLaunchItem[]
    deps?: Partial<AutostartDeps>
  } = {}
) {
  let host: HostAutostart = { enabled: options.enabled ?? null }
  let answered = options.answered ?? false
  const login = fakeLoginItems(options.items)
  const hostApi = {
    get: vi.fn(async () => ({ ...host })),
    set: vi.fn(async (enabled: boolean) => {
      host = { enabled }
      return { ...host }
    })
  }
  const controller = new AutostartController({
    platform: 'win32',
    isPackaged: true,
    env: {},
    customUserDataDir: false,
    execPath: EXE,
    userDataDir: DATA,
    loginItems: login.api,
    host: hostApi,
    marks: { offerAnswered: () => answered, markOfferAnswered: () => (answered = true) },
    installKind: options.installKind ?? 'existing',
    ...options.deps
  })
  return { controller, login, hostApi, answered: () => answered, host: () => host }
}

let info: ReturnType<typeof vi.spyOn>
let error: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  info = vi.spyOn(console, 'info').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  info.mockRestore()
  error.mockRestore()
})

describe('autostartSupport', () => {
  const ok = { platform: 'win32' as const, isPackaged: true, env: {}, customUserDataDir: false }
  it('solo Windows, empaquetada, sin el interruptor de entorno y con la carpeta de siempre', () => {
    expect(autostartSupport(ok)).toEqual({ supported: true, reason: null })
    expect(autostartSupport({ ...ok, platform: 'darwin' })).toEqual({ supported: false, reason: UNSUPPORTED_PLATFORM_MESSAGE })
    expect(autostartSupport({ ...ok, env: { [AUTOSTART_ENV]: ' OFF ' } })).toEqual({
      supported: false,
      reason: UNSUPPORTED_ENV_MESSAGE
    })
    expect(autostartSupport({ ...ok, env: { [AUTOSTART_ENV]: 'on' } }).supported).toBe(true)
    expect(autostartSupport({ ...ok, isPackaged: false })).toEqual({ supported: false, reason: UNSUPPORTED_DEV_MESSAGE })
    expect(autostartSupport({ ...ok, customUserDataDir: true })).toEqual({
      supported: false,
      reason: UNSUPPORTED_PROFILE_MESSAGE
    })
  })
})

describe('AutostartController', () => {
  describe('sin soporte (desarrollo, e2e, perfil propio): nunca toca la clave Run', () => {
    for (const deps of [
      { isPackaged: false },
      { env: { [AUTOSTART_ENV]: 'off' } },
      { customUserDataDir: true },
      { platform: 'linux' as const }
    ]) {
      it(JSON.stringify(deps), async () => {
        const { controller, login, hostApi } = setup({ installKind: 'new', deps })
        await controller.syncOnStart()
        expect(hostApi.set).not.toHaveBeenCalled()
        const result = await controller.set(true)
        expect(result).toMatchObject({ supported: false, enabled: true, offer: false, disabledBySystem: false })
        expect(result.unsupportedReason).toEqual(expect.any(String))
        await controller.set(false)
        expect(login.api.set).not.toHaveBeenCalled()
        expect(login.api.get).not.toHaveBeenCalled()
      })
    }
  })

  it('instalación nueva sin decidir: se activa y se registra con --host y la carpeta de datos', async () => {
    const { controller, login, host, answered } = setup({ installKind: 'new' })
    await controller.syncOnStart()
    expect(host()).toEqual({ enabled: true })
    expect(answered()).toBe(true)
    expect(login.writes).toEqual([
      {
        openAtLogin: true,
        path: EXE,
        args: ['--host', `--user-data-dir=${DATA}`],
        name: WINDOWS_RUN_NAME,
        enabled: true
      }
    ])
    expect(await controller.info()).toMatchObject({ enabled: true, offer: false, disabledBySystem: false })
  })

  it('quien actualiza, sin decidir: no se registra nada y se le ofrece una vez', async () => {
    const { controller, login, hostApi } = setup({ installKind: 'upgrade' })
    await controller.syncOnStart()
    expect(hostApi.set).not.toHaveBeenCalled()
    expect(login.api.set).not.toHaveBeenCalled()
    expect(await controller.info()).toEqual({
      supported: true,
      unsupportedReason: null,
      enabled: false,
      offer: true,
      disabledBySystem: false
    })
  })

  it('«Ahora no»: guardado como desactivado, sin aviso y sin clave Run', async () => {
    const { controller, login, host } = setup({ installKind: 'upgrade' })
    expect(await controller.set(false)).toMatchObject({ enabled: false, offer: false })
    expect(host()).toEqual({ enabled: false })
    expect(login.items).toEqual([])
  })

  it('ya contestado (sin decidir en host.json): no se vuelve a ofrecer', async () => {
    const { controller } = setup({ installKind: 'existing', answered: true })
    expect((await controller.info()).offer).toBe(false)
  })

  it('activado: en cada arranque se vuelve a registrar con la ruta actual (el ZIP se puede mover)', async () => {
    const old: WindowsLaunchItem = {
      name: WINDOWS_RUN_NAME,
      path: 'D:\\vieja\\Orquesta.exe',
      args: ['--host'],
      scope: 'user',
      enabled: true
    }
    const { controller, login } = setup({ enabled: true, items: [old] })
    await controller.syncOnStart()
    expect(login.items).toEqual([
      { name: WINDOWS_RUN_NAME, path: EXE, args: ['--host', `--user-data-dir=${DATA}`], scope: 'user', enabled: true }
    ])
  })

  it('desactivado en «Aplicaciones de arranque»: se respeta al volver a registrar y se avisa; activarlo lo reactiva', async () => {
    const off: WindowsLaunchItem = {
      name: WINDOWS_RUN_NAME,
      path: EXE,
      args: ['--host', `--user-data-dir=${DATA}`],
      scope: 'user',
      enabled: false
    }
    const { controller, login } = setup({ enabled: true, items: [off] })
    await controller.syncOnStart()
    expect(login.writes.at(-1)?.enabled).toBe(false)
    expect((await controller.info()).disabledBySystem).toBe(true)
    await controller.set(true)
    expect(login.writes.at(-1)?.enabled).toBe(true)
    expect((await controller.info()).disabledBySystem).toBe(false)
  })

  it('desactivado: se quita la entrada por su nombre', async () => {
    const item: WindowsLaunchItem = { name: WINDOWS_RUN_NAME, path: EXE, args: [], scope: 'user', enabled: true }
    const { controller, login } = setup({ enabled: false, items: [item] })
    await controller.syncOnStart()
    expect(login.writes).toEqual([expect.objectContaining({ openAtLogin: false, name: WINDOWS_RUN_NAME })])
    expect(login.items).toEqual([])
  })

  it('el interruptor: guarda en el anfitrión, marca el aviso y registra o quita', async () => {
    const { controller, login, host, answered } = setup({ installKind: 'upgrade' })
    expect(await controller.set(true)).toMatchObject({ enabled: true, offer: false })
    expect(host()).toEqual({ enabled: true })
    expect(answered()).toBe(true)
    expect(login.items).toHaveLength(1)
    await controller.set(false)
    expect(login.items).toEqual([])
  })

  it('si el anfitrión o la clave Run fallan al arrancar, no lanza', async () => {
    const broken = setup({ deps: { host: { get: () => Promise.reject(new Error('sin anfitrión')), set: vi.fn() } } })
    await expect(broken.controller.syncOnStart()).resolves.toBeUndefined()
    const { controller, login } = setup({ enabled: true })
    login.api.set.mockImplementation(() => {
      throw new Error('acceso denegado')
    })
    await expect(controller.syncOnStart()).resolves.toBeUndefined()
    expect(error).toHaveBeenCalled()
  })
})

describe('runHostOnly', () => {
  const options = { userDataDir: DATA, execPath: EXE, hostScript: 'C:\\app\\out\\main\\host.js' }
  it('se asegura del anfitrión con esa carpeta y sale con 0', async () => {
    const ensureHost = vi.fn(async () => ({ launched: true }))
    expect(await runHostOnly({ ...options, ensureHost })).toBe(0)
    expect(ensureHost).toHaveBeenCalledWith(options)
    expect(await runHostOnly({ ...options, ensureHost: async () => ({ launched: false }) })).toBe(0)
  })
  it('si no arranca, sale con 1 sin lanzar', async () => {
    expect(await runHostOnly({ ...options, ensureHost: () => Promise.reject(new Error('no')) })).toBe(1)
  })
})
