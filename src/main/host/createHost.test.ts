import { mkdtempSync, promises as fs, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import type { AgentDataEvent, AgentInfo, MachineIconId } from '@shared/types'
import { DEV_BUILD_ID } from '../buildInfo'
import { SESSION_SETTINGS_FILE } from '../hooks/sessionSettings'
import { RESUME_ON_START_COLS, RESUME_ON_START_ROWS } from './createHost'
import type { Host, HostOptions } from './createHost'
import { SCOPE_DENIED_MESSAGE } from './dispatch'
import { CONFIG_LEVELS_UNAVAILABLE_MESSAGE } from './handlers'
import type { GithubOptions } from './github'
import { agentOutput, createTestHost, FAKE_CLAUDE, FAKE_GH, fakeGithubClient, launchAgent } from './testing'
import type { FakePty } from './testing'

let base: string
let host: Host | null

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'orquesta-host-')))
  host = null
})

afterEach(async () => {
  await host?.shutdown()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

function setup(overrides: Partial<HostOptions> = {}) {
  const created = createTestHost(base, overrides)
  host = created.host
  return created
}

/** Valor de un `IpcResult` correcto (falla el test con el mensaje si no lo es). */
function value<T>(result: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(`Se esperaba ok y llegó: ${result.error}`)
  return result.value
}

describe('createHost', () => {
  it('arranca sin Electron y dice qué máquina es', async () => {
    const { host } = setup()
    await host.start()
    const info = value(await host.dispatch(HOST_INVOKE.hostInfo, [], 'local'))
    expect(info).toMatchObject({ appVersion: '9.9.9', claudePath: FAKE_CLAUDE, claudeVersion: '2.1.200 (Claude Code)' })
    expect(value(await host.dispatch(HOST_INVOKE.spacesList, [], 'full'))).toEqual({ spaces: [], activeSpaceId: null })
    expect(host.paths.userDataDir).toBe(join(base, 'userdata'))
    expect(host.hasLiveWork()).toBe(false)
  })

  it('el tipo de máquina va aparte: ni `host:info` ni el saludo esperan a detectarlo', async () => {
    let detected: (kind: 'laptop') => void = () => undefined
    const machineKind = vi.fn(() => new Promise<'laptop'>((resolve) => (detected = resolve)))
    const { host } = setup({ system: { machineKind } })
    await host.start()
    // Con la detección aún en marcha, `host:info` responde.
    expect(value(await host.dispatch(HOST_INVOKE.hostInfo, [], 'full'))).not.toHaveProperty('kind')
    const kind = host.dispatch(HOST_INVOKE.hostMachineKind, [], 'full')
    detected('laptop')
    expect(value(await kind)).toBe('laptop')
    expect(machineKind).toHaveBeenCalledTimes(1)
  })

  it('si la detección del tipo falla, null', async () => {
    const { host } = setup({ system: { machineKind: () => Promise.reject(new Error('sin CIM')) } })
    expect(value(await host.dispatch(HOST_INVOKE.hostMachineKind, [], 'full'))).toBeNull()
  })

  it('los ajustes por nivel aún no están cableados: responden con un error claro', async () => {
    const { host } = setup()
    await host.start()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const [channel, args] of [
      [HOST_INVOKE.configLevelOverview, [{ kind: 'machine' }]],
      [HOST_INVOKE.cascadeView, [{ kind: 'machine' }]],
      [HOST_INVOKE.agentDefaultsGetLevel, [{ kind: 'machine' }]]
    ] as const) {
      expect(await host.dispatch(channel, args, 'full')).toEqual({ ok: false, error: CONFIG_LEVELS_UNAVAILABLE_MESSAGE })
    }
    error.mockRestore()
  })

  it('exige una carpeta de datos absoluta', () => {
    expect(() => setup({ userDataDir: 'relativa' })).toThrow(/absoluta/)
  })

  it('añadir un space por ruta solo con ámbito local, y con ruta absoluta', async () => {
    const { host, spaceDir, of } = setup()
    await host.start()
    expect(await host.dispatch(HOST_LOCAL_INVOKE.spacesAddPath, [spaceDir], 'full')).toEqual({
      ok: false,
      error: SCOPE_DENIED_MESSAGE
    })
    const logged = vi.spyOn(console, 'error').mockImplementationOnce(() => undefined)
    expect(await host.dispatch(HOST_LOCAL_INVOKE.spacesAddPath, ['space'], 'local')).toEqual({
      ok: false,
      error: 'La ruta tiene que ser absoluta.'
    })
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
    const space = value(await host.dispatch(HOST_LOCAL_INVOKE.spacesAddPath, [spaceDir], 'local'))
    expect(space).toMatchObject({ path: spaceDir, name: 'space' })
    expect(value(await host.dispatch(HOST_INVOKE.spacesList, [], 'full'))).toEqual({
      spaces: [space],
      activeSpaceId: space.id
    })
    // Las cuentas se comprobaron al arrancar (con el `claude auth status` falso).
    await vi.waitFor(() => expect(of(HOST_EVENT.accountsChanged).length).toBeGreaterThan(0))
  })

  it('desde otra máquina: explora con handles, añade el space y un repo con ellos, y nunca acepta una ruta', async () => {
    const { host, spaceDir, userData } = setup()
    await host.start()
    await fs.mkdir(join(spaceDir, 'repo-a', '.git'), { recursive: true })
    // Una ruta en claro no pasa de zod, ni siquiera con ámbito `full`.
    for (const raw of [spaceDir, 'C:\\', '../..']) {
      const denied = await host.dispatch('spaces:add-from-handle', [raw], 'full')
      expect(denied).toMatchObject({ ok: false, error: expect.stringMatching(/^Datos no válidos/) })
      expect(await host.dispatch('fs:browse', [raw], 'full')).toMatchObject({ ok: false })
    }
    // La carpeta personal del anfitrión de pruebas es `base`: ahí están `space` y `userdata` (que no se ve).
    const roots = value(await host.dispatch(HOST_INVOKE.fsBrowse, [null], 'full'))
    const homeEntry = roots.entries.find((e) => e.kind === 'home')
    expect(homeEntry?.path).toBe(base)
    const home = value(await host.dispatch(HOST_INVOKE.fsBrowse, [homeEntry?.handle as string], 'full'))
    expect(home.entries.map((e) => e.name)).toContain('space')
    expect(home.entries.map((e) => e.name)).not.toContain('userdata')
    expect(userData).toBe(join(base, 'userdata'))
    const spaceEntry = home.entries.find((e) => e.name === 'space')
    const space = value(await host.dispatch(HOST_INVOKE.spacesAddFromHandle, [spaceEntry?.handle as string], 'full'))
    expect(space).toMatchObject({ path: spaceDir, name: 'space' })
    // Un repo de fuera del space (otra carpeta de la personal) por su handle.
    await fs.mkdir(join(base, 'fuera', '.git'), { recursive: true })
    const again = value(await host.dispatch(HOST_INVOKE.fsBrowse, [homeEntry?.handle as string], 'full'))
    const outside = again.entries.find((e) => e.name === 'fuera')
    expect(outside?.isRepo).toBe(true)
    const added = value(
      await host.dispatch(HOST_INVOKE.projectAddFromHandle, [space.id, outside?.handle as string], 'full')
    )
    expect(added).toMatchObject({ kind: 'added', project: { path: join(base, 'fuera') } })
    // Un handle que no es de este anfitrión.
    expect(await host.dispatch(HOST_INVOKE.spacesAddFromHandle, ['A'.repeat(22)], 'full')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/caducado/)
    })
  })

  it('lanza un agente en un PTY, emite sus eventos, recibe lo que se escribe y lo cierra al apagar', async () => {
    const { host, userData, spaceDir, ptys, of } = setup()
    await host.start()
    const space = value(await host.dispatch(HOST_LOCAL_INVOKE.spacesAddPath, [spaceDir], 'local'))
    const project = value(await host.dispatch(HOST_INVOKE.projectCreate, [space.id, 'repo-host'], 'full'))
    expect(project.path).toBe(join(spaceDir, 'repo-host'))

    const agent = value(
      await host.dispatch(
        HOST_INVOKE.agentLaunch,
        [{ projectPath: project.path, title: 'Agente del anfitrión', kind: 'claude', worktree: false, cols: 100, rows: 30 }],
        'full'
      )
    )
    const pty = ptys[0] as FakePty
    expect(ptys).toHaveLength(1)
    expect(pty.options.file).toBe(FAKE_CLAUDE)
    expect(pty.options.cwd).toBe(project.path)
    expect(of(HOST_EVENT.agentUpdate).some((info: AgentInfo) => info.record.id === agent.record.id)).toBe(true)
    expect(host.liveWork()).toEqual({ agents: 1, servers: 0 })
    expect(host.agentInfo(agent.record.id)?.record.title).toBe('Agente del anfitrión')
    expect(host.agentInfo('cccccccc-2222-4333-8444-555555555555')).toBeNull()

    // Hooks: el agente recibe el puerto y el token del servidor de hooks, y `--settings` lo apunta a él.
    const settings = JSON.parse(await fs.readFile(join(userData, SESSION_SETTINGS_FILE), 'utf8')) as {
      statusLine: { command: string }
    }
    const port = Number(pty.options.env['ORQUESTA_PORT'])
    expect(port).toBeGreaterThan(0)
    expect(pty.options.env['ORQUESTA_TOKEN']).toMatch(/^[0-9a-f]{64}$/)
    // Con `runtime: 'node'`, la status line usa el mismo ejecutable que el anfitrión.
    expect(settings.statusLine.command).toContain(join(base, 'node-del-anfitrion').replace(/\\/g, '/'))
    await expect(fetch(`http://127.0.0.1:${port}/status`, { method: 'POST' })).resolves.toBeDefined()

    // Salida del PTY → evento `agentData`; `agentWrite` → PTY.
    pty.emit('hola desde el agente')
    await vi.waitFor(() =>
      expect(of(HOST_EVENT.agentData).some((e: AgentDataEvent) => e.data.includes('hola desde el agente'))).toBe(true)
    )
    host.send(HOST_SEND.agentWrite, [agent.record.id, 'escrito'], 'local')
    expect(pty.written).toContain('escrito')
    const buffer = value(await host.dispatch(HOST_INVOKE.agentBuffer, [agent.record.id], 'full'))
    expect(JSON.stringify(buffer)).toContain('hola desde el agente')

    // Apagar: salida limpia del agente (Ctrl+C), queda como «de la última vez», se guarda y se cierran los hooks.
    const shutdown = host.shutdown()
    expect(host.shutdown()).toBe(shutdown)
    await shutdown
    expect(pty.written.filter((d) => d === '\x03').length).toBeGreaterThanOrEqual(2)
    expect(host.hasLiveWork()).toBe(false)
    const saved = JSON.parse(await fs.readFile(host.paths.storeFile, 'utf8')) as {
      agents: { id: string; endedWithApp?: boolean }[]
    }
    expect(saved.agents.find((a) => a.id === agent.record.id)?.endedWithApp).toBe(true)
    await expect(fetch(`http://127.0.0.1:${port}/status`, { method: 'POST' })).rejects.toThrow()
  })

  it('onEmit añade oyentes (uno que falla no corta a los demás) y streamBuffer da lo que falta de una terminal', async () => {
    const th = setup()
    await th.host.start()
    const extra: string[] = []
    const failing = vi.fn(() => {
      throw new Error('oyente roto')
    })
    const offFailing = th.host.onEmit(failing)
    const offExtra = th.host.onEmit((channel) => extra.push(channel))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { id, pty } = await launchAgent(th)
    await agentOutput(th, pty, id, 'uno ')
    await agentOutput(th, pty, id, 'dos')
    expect(failing).toHaveBeenCalled()
    expect(extra).toContain(HOST_EVENT.agentData)
    expect(extra.filter((c) => c === HOST_EVENT.agentData)).toHaveLength(th.of(HOST_EVENT.agentData).length)

    pty.emit(' tres')
    expect(th.host.streamBuffer('agent', id, 1)).toEqual({ data: 'dos tres', seq: 3, epoch: expect.any(String), reset: false })
    expect(th.host.streamBuffer('agent', id)).toEqual({ data: 'uno dos tres', seq: 3, epoch: expect.any(String), reset: true })
    const { epoch } = th.host.streamBuffer('agent', id)
    expect(th.host.streamBuffer('agent', id, 1, epoch)).toMatchObject({ data: 'dos tres', reset: false })
    expect(th.host.streamBuffer('agent', id, 1, 'otro')).toMatchObject({ data: 'uno dos tres', reset: true })
    expect(th.host.streamBuffer('agent', 'cccccccc-2222-4333-8444-555555555555', 0)).toEqual({ data: '', seq: 0, epoch: '', reset: false })
    expect(th.host.streamBuffer('proc', 'cccccccc-2222-4333-8444-555555555555')).toEqual({ data: '', seq: 0, epoch: '', reset: true })

    offFailing()
    logged.mockRestore()
    offExtra()
    const before = extra.length
    await agentOutput(th, pty, id, ' cuatro')
    expect(extra).toHaveLength(before)
  })

  it('`host:status` (solo ámbito local): pid, versión, compilación, desde cuándo, visores y trabajo vivo', async () => {
    let viewers = 2
    const th = setup({ buildId: 'compilacion-1', processStatus: { startedAt: '2026-12-07T09:00:00.000Z', viewers: () => viewers } })
    await th.host.start()
    expect(await th.host.dispatch(HOST_LOCAL_INVOKE.hostStatus, [], 'full')).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
    expect(value(await th.host.dispatch(HOST_LOCAL_INVOKE.hostStatus, [], 'local'))).toEqual({
      pid: process.pid,
      version: '9.9.9',
      buildId: 'compilacion-1',
      startedAt: '2026-12-07T09:00:00.000Z',
      viewers: 2,
      liveWork: { agents: 0, servers: 0 }
    })
    await launchAgent(th)
    viewers = 1
    expect(value(await th.host.dispatch(HOST_LOCAL_INVOKE.hostStatus, [], 'local'))).toMatchObject({
      viewers: 1,
      liveWork: { agents: 1, servers: 0 }
    })
  })

  it('`host:status` sin el proceso (la ventana con el anfitrión dentro): esta compilación, su creación y 0 visores', async () => {
    const before = Date.now()
    const { host } = setup()
    await host.start()
    const status = value(await host.dispatch(HOST_LOCAL_INVOKE.hostStatus, [], 'local'))
    expect(status).toMatchObject({ pid: process.pid, buildId: DEV_BUILD_ID, viewers: 0 })
    expect(Date.parse(status.startedAt)).toBeGreaterThanOrEqual(before - 1000)
  })

  it('`host:stop` valida sus opciones: sin argumentos o con `{ forUpdate }`; nada más', async () => {
    const requestStop = vi.fn()
    const { host } = setup({ requestStop })
    await host.start()
    expect((await host.dispatch(HOST_LOCAL_INVOKE.hostStop, [], 'local')).ok).toBe(true)
    expect((await host.dispatch(HOST_LOCAL_INVOKE.hostStop, [{ forUpdate: true }], 'local')).ok).toBe(true)
    for (const bad of [[null], [{ forUpdate: 'sí' }], [{ otra: true }], [{}, 1]]) {
      const result = await host.dispatch(HOST_LOCAL_INVOKE.hostStop, bad, 'local')
      expect(result.ok).toBe(false)
    }
    await vi.waitFor(() => expect(requestStop).toHaveBeenCalledTimes(2))
    expect(requestStop.mock.calls).toEqual([[{ forUpdate: false }], [{ forUpdate: true }]])
  })

  it('volver a buscar `claude` pone antes el PATH al día (y lo usan los siguientes); si falla, sigue el de antes', async () => {
    const seen: Array<string | undefined> = []
    let refreshed = 0
    const refreshEnv = vi.fn(async (env: Record<string, string>) => {
      refreshed++
      if (refreshed === 2) throw new Error('sin registro')
      return { ...env, ORQUESTA_TEST_PATH: `nuevo-${refreshed}` }
    })
    const findClaude = vi.fn(async (env: Record<string, string>) => {
      seen.push(env['ORQUESTA_TEST_PATH'])
      return FAKE_CLAUDE
    })
    const { host } = setup({ system: { refreshEnv, findClaude } })
    await host.start()
    value(await host.dispatch(HOST_INVOKE.hostInfo, [], 'full'))
    expect(seen).toEqual([undefined])
    value(await host.dispatch(HOST_INVOKE.claudeRecheck, [], 'full'))
    expect(seen.at(-1)).toBe('nuevo-1')
    value(await host.dispatch(HOST_INVOKE.claudeRecheck, [], 'full'))
    expect(seen.at(-1)).toBe('nuevo-1')
    value(await host.dispatch(HOST_INVOKE.claudeRecheck, [], 'full'))
    expect(seen.at(-1)).toBe('nuevo-3')
    expect(refreshEnv).toHaveBeenCalledTimes(3)
  })

  describe('GitHub', () => {
    it('el cliente usa el entorno del anfitrión y, solo en pruebas, las CLIs de `ORQUESTA_GH_CLI`/`ORQUESTA_WINGET_CLI`', async () => {
      const seen: GithubOptions[] = []
      const createGithub = vi.fn((options: GithubOptions) => {
        seen.push(options)
        return fakeGithubClient(true)
      })
      setup({ githubCli: 'C:\\e2e\\gh.mjs', wingetCli: 'C:\\e2e\\winget.mjs', system: { createGithub } })
      expect(seen).toHaveLength(1)
      expect(seen[0]).toMatchObject({ cliPath: 'C:\\e2e\\gh.mjs', wingetPath: 'C:\\e2e\\winget.mjs' })
      expect(await seen[0]?.getEnv?.()).toHaveProperty('PATH')
    })

    it('estado por `dispatch` (con caché) e inicio de sesión: terminal, código, Enter y estado nuevo', async () => {
      const client = fakeGithubClient(true)
      const { host, ptys, of } = setup({ system: { createGithub: () => client } })
      await host.start()
      expect(value(await host.dispatch(HOST_INVOKE.githubStatus, [], 'full'))).toMatchObject({
        installed: true,
        loggedIn: false
      })
      value(await host.dispatch(HOST_INVOKE.githubStatus, [], 'full'))
      expect(client.status).toHaveBeenCalledTimes(1)

      const info = value(await host.dispatch(HOST_INVOKE.setupRun, ['gh-login', 100, 20], 'full'))
      expect(info).toMatchObject({ task: 'gh-login', status: 'running' })
      const pty = ptys.at(-1) as FakePty
      expect(pty.options.file).toBe(FAKE_GH)
      // Sin navegador en el anfitrión: `GH_BROWSER` es su propio ejecutable con `-e 0` (aquí, `runtime: 'node'`).
      expect(pty.options.env['GH_BROWSER']).toBe(`"${join(base, 'node-del-anfitrion').replace(/\\/g, '\\\\')}" -e 0`)
      expect(pty.options.env['ELECTRON_RUN_AS_NODE']).toBeUndefined()
      expect(pty.options.env['GH_TELEMETRY']).toBe('0')
      expect(of(HOST_EVENT.setupUpdate).at(-1)).toEqual(info)

      pty.emit('! First copy your one-time code: ABCD-1234\r\nPress Enter to open https://github.com/login/device in your browser... ')
      expect(of(HOST_EVENT.githubDevice).at(-1)).toEqual({
        taskId: info.id,
        code: 'ABCD-1234',
        url: 'https://github.com/login/device'
      })
      expect(value(await host.dispatch(HOST_INVOKE.githubTasks, [], 'full'))).toEqual({
        install: null,
        login: info,
        device: { taskId: info.id, code: 'ABCD-1234', url: 'https://github.com/login/device' }
      })
      // El Enter del visor llega a la terminal de la tarea.
      host.send(HOST_SEND.procWrite, [info.id, '\r'], 'full')
      expect(pty.written).toEqual(['\r'])

      client.status.mockResolvedValue({ installed: true, version: '2.106.1', loggedIn: true, login: 'octo', host: 'github.com' })
      pty.exit(0)
      await vi.waitFor(() =>
        expect(of(HOST_EVENT.githubChanged)).toEqual([
          { installed: true, version: '2.106.1', loggedIn: true, login: 'octo', host: 'github.com' }
        ])
      )
      expect(value(await host.dispatch(HOST_INVOKE.githubTasks, [], 'full')).device).toBeNull()
    })

    it('tras instalar, el PATH se pone al día (para el anfitrión y los agentes nuevos) antes de comprobar', async () => {
      const refreshEnv = vi.fn(async (env: Record<string, string>) => ({ ...env, ORQUESTA_TEST_PATH: 'con-gh' }))
      const client = fakeGithubClient(false)
      const envs: Array<string | undefined> = []
      const { host, ptys, of } = setup({
        system: {
          refreshEnv,
          createGithub: (options) => ({
            ...client,
            status: vi.fn(async () => {
              envs.push((await options.getEnv?.())?.['ORQUESTA_TEST_PATH'])
              return client.status()
            })
          })
        }
      })
      await host.start()
      value(await host.dispatch(HOST_INVOKE.githubStatus, [], 'full'))
      value(await host.dispatch(HOST_INVOKE.setupRun, ['install-gh', 80, 24], 'full'))
      ;(ptys.at(-1) as FakePty).exit(0)
      await vi.waitFor(() => expect(of(HOST_EVENT.githubChanged)).toHaveLength(1))
      expect(refreshEnv).toHaveBeenCalledTimes(1)
      expect(envs).toEqual([undefined, 'con-gh'])
    })

    it('sin `gh`, iniciar sesión da un error claro y no lanza nada', async () => {
      const { host, ptys } = setup()
      await host.start()
      const before = ptys.length
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const result = await host.dispatch(HOST_INVOKE.setupRun, ['gh-login', 80, 24], 'full')
      expect(result).toEqual({ ok: false, error: 'No se encontró GitHub CLI (gh) en esta máquina: instálala primero.' })
      expect(ptys.length).toBe(before)
      logged.mockRestore()
    })
  })

  it('arranque con el sistema (solo ámbito local): sin la pieza, un error claro; con ella, se lee y se cambia', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const bare = setup()
    await bare.host.start()
    expect(await bare.host.dispatch(HOST_LOCAL_INVOKE.autostartGet, [], 'local')).toEqual({
      ok: false,
      error: 'El arranque con el sistema no está disponible en este anfitrión.'
    })
    await bare.host.shutdown()
    let state: { enabled: boolean | null } = { enabled: null }
    const { host } = setup({
      autostart: () => ({
        get: () => ({ ...state }),
        set: async (enabled: boolean) => (state = { enabled })
      })
    })
    await host.start()
    expect(await host.dispatch(HOST_LOCAL_INVOKE.autostartSet, [true], 'full')).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
    expect((await host.dispatch(HOST_LOCAL_INVOKE.autostartSet, ['sí'], 'local')).ok).toBe(false)
    expect(value(await host.dispatch(HOST_LOCAL_INVOKE.autostartGet, [], 'local'))).toEqual({ enabled: null })
    expect(value(await host.dispatch(HOST_LOCAL_INVOKE.autostartSet, [true], 'local'))).toEqual({ enabled: true })
    expect(value(await host.dispatch(HOST_LOCAL_INVOKE.autostartGet, [], 'local'))).toEqual({ enabled: true })
    logged.mockRestore()
  })

  it('nombre de este equipo (solo ámbito local): sin la pieza, un error claro; con ella, se guarda y se avisa', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const bare = setup()
    await bare.host.start()
    expect(await bare.host.dispatch(HOST_LOCAL_INVOKE.machineRename, ['Torre'], 'local')).toEqual({
      ok: false,
      error: 'El nombre de este equipo no se puede cambiar ahora.'
    })
    await bare.host.shutdown()
    const renameMachine = vi.fn(async (name: string) => ({ machineId: 'm1', name }))
    const { host } = setup({ renameMachine })
    const events: unknown[] = []
    host.onEmit((channel, payload) => {
      if (channel === HOST_EVENT.machineRenamed) events.push(payload)
    })
    await host.start()
    expect(await host.dispatch(HOST_LOCAL_INVOKE.machineRename, ['Torre'], 'full')).toEqual({
      ok: false,
      error: SCOPE_DENIED_MESSAGE
    })
    // Vacío o con saltos de línea no llega a guardarse.
    expect((await host.dispatch(HOST_LOCAL_INVOKE.machineRename, ['   '], 'local')).ok).toBe(false)
    expect((await host.dispatch(HOST_LOCAL_INVOKE.machineRename, ['a\nb'], 'local')).ok).toBe(false)
    expect(renameMachine).not.toHaveBeenCalled()
    expect(events).toEqual([])
    // Sin espacios a los lados; el aviso, después de guardarlo.
    expect(value(await host.dispatch(HOST_LOCAL_INVOKE.machineRename, ['  Torre  '], 'local'))).toEqual({
      machineId: 'm1',
      name: 'Torre'
    })
    expect(renameMachine).toHaveBeenCalledWith('Torre')
    expect(events).toEqual([{ machineId: 'm1', name: 'Torre' }])
    // Si no se puede guardar, no se avisa.
    renameMachine.mockRejectedValueOnce(new Error('host.json no se entiende; no se cambia el nombre.'))
    expect(await host.dispatch(HOST_LOCAL_INVOKE.machineRename, ['Otra'], 'local')).toEqual({
      ok: false,
      error: 'host.json no se entiende; no se cambia el nombre.'
    })
    expect(events).toHaveLength(1)
    logged.mockRestore()
  })

  it('icono de este equipo (solo ámbito local): sin la pieza, un error claro; con ella, se guarda y se avisa a todos', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const bare = setup()
    await bare.host.start()
    expect(await bare.host.dispatch(HOST_LOCAL_INVOKE.machineSetIcon, ['nas'], 'local')).toEqual({
      ok: false,
      error: 'El icono de este equipo no se puede cambiar ahora.'
    })
    await bare.host.shutdown()
    const setMachineIcon = vi.fn(async (icon: MachineIconId | null) => ({ machineId: 'm1', icon }))
    const { host } = setup({ setMachineIcon })
    const events: unknown[] = []
    host.onEmit((channel, payload) => {
      if (channel === HOST_EVENT.machineIconChanged) events.push(payload)
    })
    await host.start()
    // Un visor de otro equipo (ni siquiera con `full`) no puede cambiar el de esta máquina.
    expect(await host.dispatch(HOST_LOCAL_INVOKE.machineSetIcon, ['nas'], 'full')).toEqual({
      ok: false,
      error: SCOPE_DENIED_MESSAGE
    })
    // Uno que no es del catálogo, sin argumento o de más: no llega a guardarse.
    for (const args of [['robot'], [], ['nas', 'tower'], [42]]) {
      expect((await host.dispatch(HOST_LOCAL_INVOKE.machineSetIcon, args, 'local')).ok).toBe(false)
    }
    expect(setMachineIcon).not.toHaveBeenCalled()
    expect(events).toEqual([])
    // El aviso, después de guardarlo.
    expect(value(await host.dispatch(HOST_LOCAL_INVOKE.machineSetIcon, ['nas'], 'local'))).toEqual({
      machineId: 'm1',
      icon: 'nas'
    })
    expect(setMachineIcon).toHaveBeenLastCalledWith('nas')
    expect(events).toEqual([{ machineId: 'm1', icon: 'nas' }])
    // Restablecer (null) también se avisa.
    expect(value(await host.dispatch(HOST_LOCAL_INVOKE.machineSetIcon, [null], 'local'))).toEqual({
      machineId: 'm1',
      icon: null
    })
    expect(events).toEqual([
      { machineId: 'm1', icon: 'nas' },
      { machineId: 'm1', icon: null }
    ])
    // Si no se puede guardar, no se avisa.
    setMachineIcon.mockRejectedValueOnce(new Error('host.json no se entiende; no se cambia el icono.'))
    expect(await host.dispatch(HOST_LOCAL_INVOKE.machineSetIcon, ['cloud'], 'local')).toEqual({
      ok: false,
      error: 'host.json no se entiende; no se cambia el icono.'
    })
    expect(events).toHaveLength(2)
    logged.mockRestore()
  })

  describe('reanudar tras actualizar', () => {
    type Saved = { resumeOnStart?: string[]; agents: { id: string; endedWithApp?: boolean }[] }
    const readSaved = async (h: Host): Promise<Saved> => JSON.parse(await fs.readFile(h.paths.storeFile, 'utf8')) as Saved

    it('`shutdown({ forUpdate })` apunta solo los agentes en marcha; el siguiente `start()` los reanuda y vacía la lista', async () => {
      const first = setup()
      await first.host.start()
      const alive = await launchAgent(first)
      const closed = await launchAgent(first)
      value(await first.host.dispatch(HOST_INVOKE.agentClose, [closed.id], 'full'))
      await first.host.shutdown({ forUpdate: true })
      const saved = await readSaved(first.host)
      expect(saved.resumeOnStart).toEqual([alive.id])
      expect(saved.agents.find((a) => a.id === alive.id)?.endedWithApp).toBe(true)

      const next = setup()
      await next.host.start()
      // Al terminar `start()`, ya en marcha (como «Reanudar»: mismo id, `--resume` de su sesión).
      expect(next.ptys).toHaveLength(1)
      const args = next.ptys[0].options.args
      expect(Array.isArray(args) ? args.join(' ') : args).toContain(`--resume ${alive.id}`)
      expect(next.ptys[0].options).toMatchObject({ cols: RESUME_ON_START_COLS, rows: RESUME_ON_START_ROWS })
      expect(next.host.agentInfo(alive.id)?.runtime.status).toBe('running')
      expect(next.host.agentInfo(closed.id)).toBeNull()
      await next.host.shutdown()
      expect(await readSaved(next.host)).not.toHaveProperty('resumeOnStart')
    })

    it('sin `forUpdate`, nada que reanudar; el que no se puede reanudar se anota y queda «de la última vez»', async () => {
      const first = setup()
      await first.host.start()
      const gone = await launchAgent(first)
      const plain = await launchAgent(first)
      await first.host.shutdown({ forUpdate: true })
      // La carpeta de uno desaparece mientras se actualiza.
      const goneRepo = first.host.agentInfo(gone.id)?.record.projectPath as string
      await fs.rm(goneRepo, { recursive: true, force: true })

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const next = setup()
      await next.host.start()
      expect(next.host.agentInfo(plain.id)?.runtime.status).toBe('running')
      expect(next.host.agentInfo(gone.id)).toBeNull()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`No se pudo reanudar el agente ${gone.id} tras actualizar`))
      const history = value(await next.host.dispatch(HOST_INVOKE.agentsHistory, [], 'full'))
      expect(history.find((r) => r.id === gone.id)?.endedWithApp).toBe(true)
      await next.host.shutdown()
      warn.mockRestore()

      // Parar sin `forUpdate` no deja nada para el siguiente.
      const third = setup()
      await third.host.start()
      expect(third.ptys).toHaveLength(0)
      expect(third.host.agentInfo(plain.id)).toBeNull()
    })
  })

  it('un canal desconocido o con datos no válidos no llega a ningún servicio', async () => {
    const { host } = setup()
    await host.start()
    expect(await host.dispatch('agents:launch-everything', [], 'local')).toEqual({ ok: false, error: 'Canal desconocido' })
    const result = await host.dispatch(HOST_INVOKE.agentClose, ['no-es-un-id'], 'local')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/^Datos no válidos/)
  })
})
