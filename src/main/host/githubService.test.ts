import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GithubDeviceEvent, GithubStatus } from '@shared/github'
import type { ProcDataEvent, SetupTaskInfo } from '@shared/types'
import type { PtySpawnOptions } from '../pty/ptyFactory'
import { ProcRunner } from '../procs/procRunner'
import { SetupManager } from '../procs/setupTasks'
import type { GhCommand } from './github'
import {
  GITHUB_STATUS_CACHE_MS,
  GithubService,
  INSTALL_RUNNING_MESSAGE,
  LOGIN_RUNNING_MESSAGE,
  NO_GH_MESSAGE,
  NO_WINGET_MESSAGE,
  sameGithubStatus,
  validGithubStatus
} from './githubService'
import type { GithubServiceDeps } from './githubService'
import { FakePty } from './testing'

const NOT_LOGGED_IN: GithubStatus = {
  installed: true,
  version: '2.106.1',
  loggedIn: false,
  host: 'github.com',
  problem: 'not-logged-in'
}
const LOGGED_IN: GithubStatus = { installed: true, version: '2.106.1', loggedIn: true, login: 'octo', host: 'github.com' }
const NOT_INSTALLED: GithubStatus = { installed: false, loggedIn: false, host: 'github.com', problem: 'not-installed' }

const GH = 'C:\\Program Files\\GitHub CLI\\gh.exe'
const LOGIN_CMD: GhCommand = { file: GH, args: ['auth', 'login', '--web'], extraEnv: {} }
const INSTALL_CMD: GhCommand = { file: 'C:\\winget.exe', args: ['install', '--id', 'GitHub.cli'], extraEnv: {} }

afterEach(() => {
  vi.restoreAllMocks()
})

/** Servicio con un `SetupManager` real sobre PTYs falsos y un cliente de `gh` falso. */
function setup(opts: Partial<GithubServiceDeps> & { statuses?: GithubStatus[]; env?: Record<string, string> } = {}) {
  const ptys: FakePty[] = []
  const spawns: PtySpawnOptions[] = []
  const data: ProcDataEvent[] = []
  const procs = new ProcRunner({
    ptyFactory: (options) => {
      spawns.push(options)
      const pty = new FakePty(options)
      ptys.push(pty)
      return pty
    },
    emitData: (event) => data.push(event)
  })
  const updates: SetupTaskInfo[] = []
  let nextId = 0
  const setupManager = new SetupManager({
    procs,
    platform: 'win32',
    homeDir: 'C:\\Users\\yo',
    getEnv: async () => ({}),
    getClaudePath: async () => null,
    emitUpdate: (info) => updates.push(info),
    newId: () => `aaaaaaaa-2222-4333-8444-${String(++nextId).padStart(12, '0')}`
  })
  const statuses = [...(opts.statuses ?? [NOT_LOGGED_IN])]
  const status = vi.fn(async () => (statuses.length > 1 ? (statuses.shift() as GithubStatus) : (statuses[0] as GithubStatus)))
  const client = {
    status,
    loginCommand: vi.fn(async (): Promise<GhCommand | null> => LOGIN_CMD),
    installCommand: vi.fn(async (): Promise<GhCommand | null> => INSTALL_CMD)
  }
  const changed: GithubStatus[] = []
  const devices: GithubDeviceEvent[] = []
  const refreshPath = vi.fn(async () => undefined)
  let now = 1_000
  const env = opts.env ?? {
    Path: 'C:\\Windows',
    GH_DEBUG: 'api',
    ORQUESTA_FAKE_GH_STATE: 'C:\\estado.json',
    ELECTRON_RUN_AS_NODE: '1'
  }
  const service = new GithubService({
    client,
    setup: setupManager,
    getEnv: async () => env,
    refreshPath,
    emitChanged: (s) => changed.push(s),
    emitDevice: (d) => devices.push(d),
    platform: 'win32',
    execPath: 'C:\\Program Files\\Orquesta\\Orquesta.exe',
    electron: true,
    now: () => now,
    ...opts
  })
  return {
    service,
    client,
    procs,
    ptys,
    spawns,
    data,
    updates,
    changed,
    devices,
    refreshPath,
    advance: (ms: number) => (now += ms)
  }
}

describe('GithubService: estado', () => {
  it('caché corta: dentro de ella no se vuelve a preguntar a `gh`; con `refresh` o pasada, sí', async () => {
    const t = setup({ statuses: [NOT_LOGGED_IN, NOT_LOGGED_IN, NOT_LOGGED_IN] })
    expect(await t.service.status()).toEqual(NOT_LOGGED_IN)
    expect(await t.service.status()).toEqual(NOT_LOGGED_IN)
    expect(t.client.status).toHaveBeenCalledTimes(1)
    await t.service.status({ refresh: true })
    expect(t.client.status).toHaveBeenCalledTimes(2)
    t.advance(GITHUB_STATUS_CACHE_MS)
    await t.service.status()
    expect(t.client.status).toHaveBeenCalledTimes(3)
    // Siempre el mismo estado: nadie se entera de nada.
    expect(t.changed).toEqual([])
  })

  it('las llamadas de mientras esperan a la misma comprobación', async () => {
    const t = setup()
    const [a, b] = await Promise.all([t.service.status({ refresh: true }), t.service.status({ refresh: true })])
    expect(a).toEqual(NOT_LOGGED_IN)
    expect(b).toEqual(NOT_LOGGED_IN)
    expect(t.client.status).toHaveBeenCalledTimes(1)
  })

  it('si una comprobación da otro estado que el que había, se avisa (`github:changed`); la primera no', async () => {
    const t = setup({ statuses: [NOT_LOGGED_IN, LOGGED_IN] })
    await t.service.status()
    expect(t.changed).toEqual([])
    expect(await t.service.status({ refresh: true })).toEqual(LOGGED_IN)
    expect(t.changed).toEqual([LOGGED_IN])
  })

  it('un estado que no tiene la forma esperada sale como error (nunca algo sin validar)', async () => {
    const bad = { ...LOGGED_IN, login: 'no vale; rm -rf' } as GithubStatus
    const t = setup({ statuses: [bad] })
    expect(await t.service.status()).toEqual({
      installed: true,
      loggedIn: false,
      host: 'github.com',
      problem: 'error',
      message: 'GitHub CLI devolvió un estado que no se entiende.'
    })
    expect(validGithubStatus(LOGGED_IN)).toEqual(LOGGED_IN)
    expect(sameGithubStatus(LOGGED_IN, { ...LOGGED_IN })).toBe(true)
    expect(sameGithubStatus(LOGGED_IN, { ...LOGGED_IN, version: '2.107.0' })).toBe(false)
  })
})

describe('GithubService: tareas', () => {
  it('`gh-login`: terminal con el comando de `gh`, sin depuración, sin telemetría y sin navegador en esta máquina', async () => {
    const t = setup()
    const info = await t.service.run('gh-login', 100, 20)
    expect(info).toMatchObject({ task: 'gh-login', status: 'running', exitCode: null })
    const spawn = t.spawns[0] as PtySpawnOptions
    // Windows: la línea ya entrecomillada, para que node-pty no la toque.
    expect(spawn.file).toBe(GH)
    expect(spawn.args).toBe('auth login --web')
    expect(spawn.cwd).toBe('C:\\Users\\yo')
    expect([spawn.cols, spawn.rows]).toEqual([100, 20])
    expect(spawn.env['GH_TELEMETRY']).toBe('0')
    expect(spawn.env['GH_DEBUG']).toBeUndefined()
    expect(spawn.env['GH_BROWSER']).toBe('"C:\\\\Program Files\\\\Orquesta\\\\Orquesta.exe" -e 0')
    // El `GH_BROWSER` que no hace nada es el anfitrión en modo Node.
    expect(spawn.env['ELECTRON_RUN_AS_NODE']).toBe('1')
    // Sin CLIs de pruebas, nada de las variables de las falsas.
    expect(spawn.env['ORQUESTA_FAKE_GH_STATE']).toBeUndefined()
    expect(spawn.env['TERM']).toBe('xterm-256color')
    expect(t.service.tasks()).toEqual({ install: null, login: info, device: null })
  })

  it('con las CLIs de pruebas, sus variables `ORQUESTA_FAKE_*` y su `extraEnv` llegan a la terminal', async () => {
    const t = setup({ testCli: true, electron: false })
    t.client.loginCommand.mockResolvedValueOnce({
      file: 'C:\\node.exe',
      args: ['C:\\fake gh.mjs', 'auth', 'login'],
      extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
    })
    await t.service.run('gh-login', 80, 24)
    const spawn = t.spawns[0] as PtySpawnOptions
    expect(spawn.args).toBe('"C:\\fake gh.mjs" auth login')
    expect(spawn.env['ORQUESTA_FAKE_GH_STATE']).toBe('C:\\estado.json')
    expect(spawn.env['ELECTRON_RUN_AS_NODE']).toBe('1')
  })

  it('con las CLIs de pruebas en Windows con Electron, el script va con el `node` del PATH (en ConPTY Electron no saca nada)', async () => {
    const findNode = vi.fn(() => 'C:\\nodejs\\node.exe')
    const t = setup({ testCli: true, findNode })
    const script = { file: 'C:\\Program Files\\Orquesta\\Orquesta.exe', args: ['C:\\e2e\\gh.mjs', 'auth', 'login'], extraEnv: { ELECTRON_RUN_AS_NODE: '1' } }
    t.client.loginCommand.mockResolvedValueOnce(script)
    await t.service.run('gh-login', 80, 24)
    expect((t.spawns[0] as PtySpawnOptions).file).toBe('C:\\nodejs\\node.exe')
    expect((t.spawns[0] as PtySpawnOptions).args).toBe('C:\\e2e\\gh.mjs auth login')
    expect(findNode).toHaveBeenCalledWith(expect.objectContaining({ Path: 'C:\\Windows' }))
    // Sin `node` en el PATH, como estaba; y nunca fuera de pruebas.
    ;(t.ptys[0] as FakePty).exit(0)
    await vi.waitFor(() => expect(t.changed).toHaveLength(1))
    findNode.mockReturnValueOnce(null as never)
    t.client.loginCommand.mockResolvedValueOnce(script)
    await t.service.run('gh-login', 80, 24)
    expect((t.spawns[1] as PtySpawnOptions).file).toBe(script.file)
    const real = setup({ findNode })
    real.client.loginCommand.mockResolvedValueOnce(script)
    await real.service.run('gh-login', 80, 24)
    expect((real.spawns[0] as PtySpawnOptions).file).toBe(script.file)
    expect(findNode).toHaveBeenCalledTimes(2)
  })

  it('un `GH_BROWSER` del usuario (con otras mayúsculas) no se queda al lado del de Orquesta', async () => {
    const t = setup({ env: { gh_browser: 'firefox', Path: 'C:\\Windows' } })
    await t.service.run('gh-login', 80, 24)
    const env = (t.spawns[0] as PtySpawnOptions).env
    expect(Object.keys(env).filter((k) => k.toUpperCase() === 'GH_BROWSER')).toEqual(['GH_BROWSER'])
  })

  it('el código y la página salen en `github:device` (validados) y Enter llega a su terminal', async () => {
    const t = setup()
    const info = await t.service.run('gh-login', 80, 24)
    const pty = t.ptys[0] as FakePty
    pty.emit('? Authenticate Git with your GitHub credentials? (Y/n) ')
    expect(t.devices).toEqual([])
    pty.emit('\r\n\x1b[33m!\x1b[0m First copy your one-time code: \x1b[1mABCD-1234\x1b[0m\r\n')
    expect(t.devices).toEqual([{ taskId: info.id, code: 'ABCD-1234', url: null }])
    pty.emit('\x1b[1mPress Enter\x1b[0m to open https://github.com/login/device in your browser... ')
    expect(t.devices.at(-1)).toEqual({ taskId: info.id, code: 'ABCD-1234', url: 'https://github.com/login/device' })
    expect(t.service.tasks().device).toEqual(t.devices.at(-1))
    // Lo que se repite no vuelve a avisar.
    pty.emit('\r\n')
    expect(t.devices).toHaveLength(2)
    // «Abrir GitHub» del visor: Enter a la terminal de la tarea (canal `proc:write`).
    t.procs.write(info.id, '\r')
    expect(pty.written).toEqual(['\r'])
  })

  it('una página que no es de github.com no sale nunca', async () => {
    const t = setup()
    await t.service.run('gh-login', 80, 24)
    const pty = t.ptys[0] as FakePty
    pty.emit('First copy your one-time code: WXYZ-9876\nPress Enter to open https://evil.example/login/device in your browser...\n')
    expect(t.devices.map((d) => d.url)).toEqual([null])
  })

  it('al terminar el inicio de sesión: sin código y con el estado nuevo, avisado siempre', async () => {
    const t = setup({ statuses: [NOT_LOGGED_IN, LOGGED_IN] })
    await t.service.status()
    const info = await t.service.run('gh-login', 80, 24)
    const pty = t.ptys[0] as FakePty
    pty.emit('First copy your one-time code: ABCD-1234\n')
    pty.exit(0)
    await vi.waitFor(() => expect(t.changed).toEqual([LOGGED_IN]))
    expect(t.refreshPath).not.toHaveBeenCalled()
    expect(t.service.tasks()).toEqual({ install: null, login: { ...info, status: 'exited', exitCode: 0 }, device: null })
    // Ya en la caché.
    expect(await t.service.status()).toEqual(LOGGED_IN)
    expect(t.client.status).toHaveBeenCalledTimes(2)
  })

  it('al terminar, aunque el estado sea el mismo (p. ej. se canceló), se avisa una vez', async () => {
    const t = setup()
    await t.service.status()
    await t.service.run('gh-login', 80, 24)
    ;(t.ptys[0] as FakePty).exit(1)
    await vi.waitFor(() => expect(t.changed).toEqual([NOT_LOGGED_IN]))
  })

  it('`install-gh`: winget en una terminal; al terminar, relee el Path y avisa del estado nuevo', async () => {
    const t = setup({ statuses: [NOT_INSTALLED, NOT_LOGGED_IN] })
    await t.service.status()
    const info = await t.service.run('install-gh', 80, 24)
    const spawn = t.spawns[0] as PtySpawnOptions
    expect(spawn.file).toBe('C:\\winget.exe')
    expect(spawn.args).toBe('install --id GitHub.cli')
    // Sin `GH_BROWSER`: solo el inicio de sesión lo lleva.
    expect(spawn.env['GH_BROWSER']).toBeUndefined()
    ;(t.ptys[0] as FakePty).exit(0)
    await vi.waitFor(() => expect(t.changed).toEqual([NOT_LOGGED_IN]))
    expect(t.refreshPath).toHaveBeenCalledTimes(1)
    expect(t.refreshPath.mock.invocationCallOrder[0]).toBeLessThan(t.client.status.mock.invocationCallOrder[1] as number)
    expect(t.service.tasks().install).toEqual({ ...info, status: 'exited', exitCode: 0 })
  })

  it('una comprobación que empezó antes de terminar la tarea no vale: se hace otra', async () => {
    const t = setup({ statuses: [NOT_INSTALLED, NOT_LOGGED_IN] })
    await t.service.status()
    let release: (s: GithubStatus) => void = () => undefined
    t.client.status.mockImplementationOnce(() => new Promise<GithubStatus>((resolve) => (release = resolve)))
    const slow = t.service.status({ refresh: true })
    await t.service.run('install-gh', 80, 24)
    ;(t.ptys[0] as FakePty).exit(0)
    await vi.waitFor(() => expect(t.refreshPath).toHaveBeenCalled())
    release(NOT_INSTALLED)
    expect(await slow).toEqual(NOT_INSTALLED)
    await vi.waitFor(() => expect(t.changed).toEqual([NOT_LOGGED_IN]))
  })

  it('una sola de cada a la vez: si ya está en marcha, devuelve esa', async () => {
    const t = setup()
    const [a, b] = await Promise.all([t.service.run('gh-login', 80, 24), t.service.run('gh-login', 80, 24)])
    expect(a).toEqual(b)
    expect(await t.service.run('gh-login', 80, 24)).toEqual(a)
    expect(t.spawns).toHaveLength(1)
  })

  it('no se inicia sesión mientras se instala, ni se instala con un inicio de sesión en marcha', async () => {
    const t = setup()
    await t.service.run('install-gh', 80, 24)
    await expect(t.service.run('gh-login', 80, 24)).rejects.toThrow(INSTALL_RUNNING_MESSAGE)
    ;(t.ptys[0] as FakePty).exit(0)
    await t.service.run('gh-login', 80, 24)
    await expect(t.service.run('install-gh', 80, 24)).rejects.toThrow(LOGIN_RUNNING_MESSAGE)
  })

  it('sin `gh` no hay inicio de sesión; sin winget, no se instala (y no se lanza nada)', async () => {
    const t = setup()
    t.client.loginCommand.mockResolvedValueOnce(null)
    t.client.installCommand.mockResolvedValueOnce(null)
    await expect(t.service.run('gh-login', 80, 24)).rejects.toThrow(NO_GH_MESSAGE)
    await expect(t.service.run('install-gh', 80, 24)).rejects.toThrow(NO_WINGET_MESSAGE)
    expect(t.spawns).toEqual([])
    expect(t.service.tasks()).toEqual({ install: null, login: null, device: null })
  })
})
