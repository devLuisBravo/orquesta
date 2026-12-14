import type { ProviderDefaultsView } from '@shared/cascade'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, promises as fs, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LEVEL_SETTINGS_LOCAL_MESSAGE } from '@shared/cascade'
import type { AgentDefaultsChange, ConfigLevel } from '@shared/cascade'
import type { ConfigEdit, JsonValue } from '@shared/config'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import { DEFAULT_AGENT_DEFAULTS, SUMMARY_INSTRUCTION } from '@shared/types'
import type { AgentDataEvent, AgentInfo, LaunchRequest, MachineIconId, TokenUsage } from '@shared/types'
import { PROMPTS_DIR } from '../agents/orchestrator'
import { DEV_BUILD_ID } from '../buildInfo'
import { NO_SPACE_MESSAGE, NOT_A_REPO_MESSAGE } from '../config/levels'
import { SESSION_SETTINGS_FILE } from '../hooks/sessionSettings'
import { LEGACY_INSTRUCTIONS_FILE, RESUME_ON_START_COLS, RESUME_ON_START_ROWS } from './createHost'
import type { Host, HostOptions } from './createHost'
import { SCOPE_DENIED_MESSAGE } from './dispatch'
import { NO_ORCHESTRATOR_MESSAGE } from './handlers'
import type { GithubOptions } from './github'
import { agentOutput, createTestHost, FAKE_CLAUDE, FAKE_GH, fakeGithubClient, launchAgent } from './testing'
import type { FakePty, TestHost } from './testing'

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
    // Cada proveedor con su CLI (por su adaptador), además de los campos de siempre.
    expect(info.providers).toEqual([
      { id: 'claude', path: FAKE_CLAUDE, version: '2.1.200 (Claude Code)' },
      { id: 'grok', path: null, version: null }
    ])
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
    // Con el tamaño del PTY (el del lanzamiento).
    const size = { cols: 80, rows: 24 }
    expect(th.host.streamBuffer('agent', id, 1)).toEqual({ data: 'dos tres', seq: 3, epoch: expect.any(String), reset: false, size })
    expect(th.host.streamBuffer('agent', id)).toEqual({ data: 'uno dos tres', seq: 3, epoch: expect.any(String), reset: true, size })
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

  describe('ajustes por nivel y cascada', () => {
    const MACHINE = { kind: 'machine' } as const
    const CLAUDE_MD = { kind: 'claudeMd', file: 'CLAUDE.md' } as const

    /** Un cambio en un nivel como lo hace la interfaz: vista previa y, con sus huellas, aplicar. */
    async function applyAt(h: Host, level: ConfigLevel, edit: ConfigEdit): Promise<void> {
      const preview = value(await h.dispatch(HOST_INVOKE.configLevelPreview, [level, edit], 'full'))
      value(await h.dispatch(HOST_INVOKE.configLevelApply, [level, edit, preview.baseHashes], 'full'))
    }

    /** Los argumentos del PTY. En Windows llegan en una línea ya entrecomillada (reglas de `CommandLineToArgvW`). */
    function argsOf(pty: FakePty): string[] {
      const line = pty.options.args
      if (Array.isArray(line)) return line
      const out: string[] = []
      let current = ''
      let started = false
      let quoted = false
      for (let i = 0; i < line.length; i++) {
        const ch = line[i] as string
        if (ch === '\\') {
          let n = 0
          while (line[i] === '\\') {
            n++
            i++
          }
          if (line[i] === '"') {
            current += '\\'.repeat(Math.floor(n / 2))
            if (n % 2 === 1) current += '"'
            else quoted = !quoted
          } else {
            current += '\\'.repeat(n)
            i--
          }
          started = true
        } else if (ch === '"') {
          quoted = !quoted
          started = true
        } else if (/\s/.test(ch) && !quoted) {
          if (started) out.push(current)
          current = ''
          started = false
        } else {
          current += ch
          started = true
        }
      }
      if (started) out.push(current)
      return out
    }

    /** El valor de un flag en la línea de comandos del PTY; null si no va. */
    function flag(pty: FakePty, name: string): string | null {
      const args = argsOf(pty)
      const i = args.indexOf(name)
      return i === -1 ? null : (args[i + 1] ?? null)
    }

    async function spaceAndRepo(th: TestHost, name: string): Promise<{ spaceId: string; repo: string }> {
      const space = value(await th.host.dispatch(HOST_LOCAL_INVOKE.spacesAddPath, [th.spaceDir], 'local'))
      const project = value(await th.host.dispatch(HOST_INVOKE.projectCreate, [space.id, name], 'full'))
      return { spaceId: space.id, repo: project.path }
    }

    /** Un `settingsSet` en el settings compartido del nivel. */
    const setting = (path: string[], v: JsonValue): ConfigEdit => ({
      kind: 'settingsSet',
      scope: 'shared',
      changes: [{ path, value: v }]
    })

    const readJson = async (path: string): Promise<unknown> => JSON.parse(await fs.readFile(path, 'utf8')) as unknown

    it('los canales responden con el nivel resuelto en main (equipo en userData; space, en su carpeta)', async () => {
      const th = setup()
      await th.host.start()
      const h = th.host
      const { spaceId, repo } = await spaceAndRepo(th, 'repo-niveles')
      const SPACE = { kind: 'space', spaceId } as const
      const REPO = { kind: 'repo', projectPath: repo } as const

      expect(value(await h.dispatch(HOST_INVOKE.configLevelOverview, [MACHINE], 'full')).level).toEqual(MACHINE)
      await applyAt(th.host, MACHINE, { kind: 'text', ref: CLAUDE_MD, content: 'Usa pnpm.\n' })
      expect(await fs.readFile(join(th.userData, 'cascade', 'equipo', 'CLAUDE.md'), 'utf8')).toContain('Usa pnpm.')
      const read = value(await h.dispatch(HOST_INVOKE.configLevelRead, [MACHINE, CLAUDE_MD], 'full'))
      expect(read).toMatchObject({ exists: true, content: expect.stringContaining('Usa pnpm.') })
      await applyAt(th.host, SPACE, setting(['env', 'SPACE_VAR'], '1'))
      expect(await readJson(join(th.spaceDir, '.claude', 'settings.json'))).toEqual({ env: { SPACE_VAR: '1' } })
      expect(value(await h.dispatch(HOST_INVOKE.configLevelOverview, [SPACE], 'full')).level).toEqual(SPACE)

      // Desde el repo: lo heredado del equipo y del space.
      const view = value(await h.dispatch(HOST_INVOKE.cascadeView, [REPO], 'full'))
      expect(view.claudeMd).toEqual([{ from: MACHINE, fromName: null, lines: 1 }])
      expect(view.settings).toEqual([{ from: SPACE, fromName: 'space', keys: ['env'] }])

      // MCP del equipo: pendiente hasta aprobarlo con la huella que se vio; «No usar aquí» en el repo.
      await applyAt(th.host, MACHINE, { kind: 'mcpSet', name: 'docs', server: { command: 'docs-mcp' } })
      const [pending] = value(await h.dispatch(HOST_INVOKE.cascadeView, [MACHINE], 'full')).ownMcp
      expect(pending).toEqual({ name: 'docs', fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), approved: false })
      const approve = [MACHINE, 'docs', pending!.fingerprint] as const
      const approved = value(await h.dispatch(HOST_INVOKE.cascadeApproveMcp, [...approve], 'full'))
      expect(approved.ownMcp).toEqual([{ ...pending, approved: true }])
      const optedOut = value(await h.dispatch(HOST_INVOKE.cascadeSetOptOut, [REPO, 'mcp', 'docs', true], 'full'))
      expect(optedOut.optOuts.mcp).toEqual(['docs'])
      expect(optedOut.inherited.find((i) => i.section === 'mcp')).toMatchObject({ approved: true, optedOutAt: 'repo' })

      // «Nuevos agentes»: los del equipo son los ajustes del anfitrión; los del space, su parche.
      const sonnet: AgentDefaultsChange = { set: { model: 'sonnet' }, unset: [] }
      const machineDefaults = value(await h.dispatch(HOST_INVOKE.agentDefaultsSetLevel, [MACHINE, sonnet], 'full'))
      expect(machineDefaults.origin.model).toBe('machine')
      expect(value(await h.dispatch(HOST_INVOKE.hostSettingsGet, [], 'full')).agentDefaults.model).toBe('sonnet')
      value(await h.dispatch(HOST_INVOKE.agentDefaultsSetLevel, [SPACE, { set: { effort: 'max' }, unset: [] }], 'full'))
      const repoDefaults = value(await h.dispatch(HOST_INVOKE.agentDefaultsGetLevel, [REPO], 'full'))
      expect(repoDefaults).toMatchObject({ spaceName: 'space', resolved: { model: 'sonnet', effort: 'max' } })
      expect(repoDefaults.origin).toMatchObject({ model: 'machine', effort: 'space' })

      // Vigilar un nivel (y los de encima) o ninguno.
      expect((await h.dispatch(HOST_INVOKE.configLevelWatch, [SPACE], 'full')).ok).toBe(true)
      expect((await h.dispatch(HOST_INVOKE.configLevelWatch, [null], 'full')).ok).toBe(true)
    })

    it('nunca otra carpeta: un space que no existe, un repo que no es suyo, una ruta suelta o sin ámbito', async () => {
      const th = setup()
      await th.host.start()
      await spaceAndRepo(th, 'repo-x')
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const unknownSpace = { kind: 'space', spaceId: 'cccccccc-2222-4333-8444-555555555555' }
      expect(await th.host.dispatch(HOST_INVOKE.cascadeView, [unknownSpace], 'full')).toEqual({
        ok: false,
        error: NO_SPACE_MESSAGE
      })
      const notARepo = { kind: 'repo', projectPath: base }
      expect(await th.host.dispatch(HOST_INVOKE.configLevelOverview, [notARepo], 'full')).toEqual({
        ok: false,
        error: NOT_A_REPO_MESSAGE
      })
      for (const raw of [{ kind: 'space', path: th.spaceDir }, { kind: 'machine', dir: base }, base]) {
        const result = await th.host.dispatch(HOST_INVOKE.configLevelOverview, [raw], 'full')
        expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/^Datos no válidos/) })
      }
      // «Solo yo» (settings.local.json) solo existe en un repo: la vista previa no vale y no se escribe nada.
      const local: ConfigEdit = { kind: 'settingsSet', scope: 'local', changes: [{ path: ['model'], value: 'opus' }] }
      const preview = value(await th.host.dispatch(HOST_INVOKE.configLevelPreview, [MACHINE, local], 'full'))
      expect(preview.errors).toEqual([LEVEL_SETTINGS_LOCAL_MESSAGE])
      const applied = await th.host.dispatch(HOST_INVOKE.configLevelApply, [MACHINE, local, preview.baseHashes], 'full')
      expect(applied.ok).toBe(false)
      expect(await th.host.dispatch(HOST_INVOKE.cascadeView, [MACHINE], 'view')).toEqual({
        ok: false,
        error: SCOPE_DENIED_MESSAGE
      })
      error.mockRestore()
    })

    it('al lanzar, lo heredado va en --settings, el prompt y --add-dir; sin nada heredado, como antes', async () => {
      const th = setup()
      await th.host.start()
      // Sin nada heredado: el settings de la sesión tal cual, sin --mcp-config ni --add-dir, y el prompt de siempre.
      const plain = await launchAgent(th)
      expect(flag(plain.pty, '--settings')).toBe(join(th.userData, SESSION_SETTINGS_FILE))
      expect(argsOf(plain.pty)).not.toContain('--add-dir')
      expect(argsOf(plain.pty)).not.toContain('--mcp-config')
      expect(flag(plain.pty, '--model')).toBe(DEFAULT_AGENT_DEFAULTS.model)
      const plainPrompt = flag(plain.pty, '--append-system-prompt-file') as string
      expect(plainPrompt.startsWith(join(th.userData, 'cascade', 'run'))).toBe(true)
      expect(await fs.readFile(plainPrompt, 'utf8')).toBe(
        `${DEFAULT_AGENT_DEFAULTS.instructions.trim()}\n\n${SUMMARY_INSTRUCTION}`
      )
      // Límites de subagentes del modo orquestador, en el entorno del PTY.
      expect(plain.pty.options.env['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS']).toBe(
        String(DEFAULT_AGENT_DEFAULTS.maxConcurrentSubagents)
      )

      // Equipo con CLAUDE.md, una skill y un model en su settings; space con `env` en su settings.
      const spaceId = value(await th.host.dispatch(HOST_INVOKE.spacesList, [], 'full')).spaces[0]!.id
      await applyAt(th.host, MACHINE, { kind: 'text', ref: CLAUDE_MD, content: 'Usa pnpm.\n' })
      await applyAt(th.host, MACHINE, {
        kind: 'skillSave',
        dir: 'deploy',
        frontmatter: { name: 'deploy', description: 'Despliega' },
        body: 'Despliega.\n'
      })
      await applyAt(th.host, MACHINE, setting(['model'], 'sonnet'))
      await applyAt(th.host, { kind: 'space', spaceId }, setting(['env', 'SPACE_VAR'], '1'))

      const inherited = await launchAgent(th)
      const settingsPath = flag(inherited.pty, '--settings') as string
      expect(settingsPath.startsWith(join(th.userData, 'cascade', 'run'))).toBe(true)
      const settings = JSON.parse(await fs.readFile(settingsPath, 'utf8')) as Record<string, unknown>
      // Lo heredado y, encima, lo de Orquesta (hooks y status line).
      expect(settings).toMatchObject({ model: 'sonnet', env: { SPACE_VAR: '1' }, statusLine: expect.any(Object) })
      expect(Object.keys(settings['hooks'] as object)).toContain('Stop')
      // El model sale del settings del equipo: va en --settings, sin --model.
      expect(flag(inherited.pty, '--model')).toBeNull()
      const prompt = await fs.readFile(flag(inherited.pty, '--append-system-prompt-file') as string, 'utf8')
      expect(prompt.startsWith('# Instrucciones del equipo')).toBe(true)
      expect(prompt).toContain('Usa pnpm.')
      const addDir = flag(inherited.pty, '--add-dir') as string
      expect(await fs.readFile(join(addDir, '.claude', 'skills', 'deploy', 'SKILL.md'), 'utf8')).toContain('Despliega.')
      expect(argsOf(inherited.pty)).not.toContain('--mcp-config')

      // Reanudar el primero: con la cascada de ahora (--settings, --add-dir y prompt no se restauran solos).
      value(await th.host.dispatch(HOST_INVOKE.agentClose, [plain.id], 'full'))
      value(await th.host.dispatch(HOST_INVOKE.agentResume, [plain.id, 80, 24], 'full'))
      const resumed = th.ptys.at(-1) as FakePty
      expect(flag(resumed, '--resume')).toBe(plain.id)
      expect(flag(resumed, '--add-dir')).toBe(addDir)
      expect(await readJson(flag(resumed, '--settings') as string)).toMatchObject({ model: 'sonnet' })
    })

    it('el orquestador.md heredado vale para --agent; sin ninguno, un error claro', async () => {
      const th = setup()
      await th.host.start()
      const { repo } = await spaceAndRepo(th, 'repo-orq')
      const request: LaunchRequest = {
        projectPath: repo,
        title: 'Orquestador',
        kind: 'orchestrator',
        worktree: false,
        cols: 80,
        rows: 24
      }
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      expect(await th.host.dispatch(HOST_INVOKE.agentLaunch, [request], 'full')).toEqual({
        ok: false,
        error: NO_ORCHESTRATOR_MESSAGE
      })
      error.mockRestore()
      expect(th.ptys).toHaveLength(0)

      await applyAt(th.host, MACHINE, {
        kind: 'agentSave',
        file: 'orquestador',
        frontmatter: { name: 'orquestador', description: 'Reparte el trabajo' },
        body: 'Reparte.\n'
      })
      const agent = value(await th.host.dispatch(HOST_INVOKE.agentLaunch, [request], 'full'))
      expect(agent.record.agentName).toBe('orquestador')
      const pty = th.ptys.at(-1) as FakePty
      expect(flag(pty, '--agent')).toBe('orquestador')
      expect(await fs.readdir(join(flag(pty, '--add-dir') as string, '.claude', 'agents'))).toEqual(['orquestador.md'])
      // Con --agent no van las instrucciones de orquestador; el resumen sí.
      expect(await fs.readFile(flag(pty, '--append-system-prompt-file') as string, 'utf8')).toBe(SUMMARY_INSTRUCTION)
    })

    it('al arrancar, vacía run/ y borra los prompts de antes de la cascada; los ajustes del equipo, no', async () => {
      const th = setup()
      const run = join(th.userData, 'cascade', 'run')
      await fs.mkdir(join(run, 'viejo'), { recursive: true })
      await fs.writeFile(join(run, 'viejo', 'prompt.md'), 'viejo')
      await fs.chmod(join(run, 'viejo', 'prompt.md'), 0o444)
      await fs.mkdir(join(th.userData, PROMPTS_DIR), { recursive: true })
      await fs.writeFile(join(th.userData, PROMPTS_DIR, 'abc.md'), 'viejo')
      await fs.writeFile(join(th.userData, LEGACY_INSTRUCTIONS_FILE), 'viejo')
      await fs.mkdir(join(th.userData, 'cascade', 'equipo'), { recursive: true })
      await fs.writeFile(join(th.userData, 'cascade', 'equipo', 'CLAUDE.md'), 'Usa pnpm.\n')
      await th.host.start()
      const exists = (path: string) => fs.stat(path).then(() => true, () => false)
      expect(await exists(run)).toBe(false)
      expect(await exists(join(th.userData, PROMPTS_DIR))).toBe(false)
      expect(await exists(join(th.userData, LEGACY_INSTRUCTIONS_FILE))).toBe(false)
      expect(await fs.readFile(join(th.userData, 'cascade', 'equipo', 'CLAUDE.md'), 'utf8')).toBe('Usa pnpm.\n')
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

describe('createHost: agentes de Grok', () => {
  const FAKE_GROK = process.platform === 'win32' ? 'C:\\fake\\grok.exe' : '/fake/grok'

  function grokSetup() {
    return setup({
      system: {
        grok: {
          findGrok: async () => FAKE_GROK,
          grokVersion: async () => 'grok 1.0.112 (test)',
          models: async () => ({ loggedIn: true, method: 'grok.com', defaultModel: 'grok-4.6', models: [] }),
          logout: async () => undefined,
          sessionUsage: async () => ({ input: 10, output: 5, cacheCreation: 0, cacheRead: 100 })
        }
      }
    })
  }

  async function grokRepo(th: TestHost) {
    await th.host.start()
    const space = value(await th.host.dispatch(HOST_LOCAL_INVOKE.spacesAddPath, [th.spaceDir], 'local'))
    const project = value(await th.host.dispatch(HOST_INVOKE.projectCreate, [space.id, 'repo-grok'], 'full'))
    const created = value(await th.host.dispatch(HOST_INVOKE.accountCreateFor, ['grok', 'Grok', 80, 24], 'full'))
    return { project, grokId: created.account.id }
  }

  it('lanzar: GROK_HOME de su cuenta, hooks y status line en él, y nada de los valores por defecto de Claude', async () => {
    const th = grokSetup()
    const { project, grokId } = await grokRepo(th)
    // «Nuevos agentes» de Claude con modelo, esfuerzo y permisos: a Grok no le llegan.
    const sonnet: AgentDefaultsChange = { set: { model: 'sonnet', effort: 'max', permissionMode: 'acceptEdits' }, unset: [] }
    value(await th.host.dispatch(HOST_INVOKE.agentDefaultsSetLevel, [{ kind: 'machine' }, sonnet], 'full'))
    const request: LaunchRequest = { projectPath: project.path, title: 'Grok', kind: 'claude', worktree: false, provider: 'grok', accountId: grokId }
    const agent = value(await th.host.dispatch(HOST_INVOKE.agentLaunch, [request], 'full'))
    expect(agent.record).toMatchObject({ provider: 'grok', accountId: grokId, model: null, effort: null, permissionMode: null })
    const pty = th.ptys.find((p) => p.options.file === FAKE_GROK && JSON.stringify(p.options.args).includes('-s')) as FakePty
    const args = JSON.stringify(pty.options.args)
    expect(args).toContain(agent.record.id)
    for (const word of ['sonnet', 'opus', '--effort', '--permission-mode', '--trust', '--settings', 'acceptEdits']) {
      expect(args).not.toContain(word)
    }
    expect(args).not.toMatch(/(^|[\s"])-m[\s"]/)
    expect(args).toContain('--rules')
    const grokHome = join(th.userData, 'accounts', grokId)
    expect(pty.options.env['GROK_HOME']).toBe(grokHome)
    expect(pty.options.env['DISABLE_TELEMETRY']).toBe('1')
    expect(pty.options.env['CLAUDE_CONFIG_DIR']).toBeUndefined()
    expect(await fs.readFile(join(grokHome, 'hooks', 'orquesta.json'), 'utf8')).toContain('${ORQUESTA_AGENT_ID}')
    expect(await fs.readFile(join(grokHome, 'config.toml'), 'utf8')).toContain('[ui.status_line]')

    // Un hook por la URL: con el token, 204 y actividad; con otro, 403 sin cuerpo.
    const port = Number(pty.options.env['ORQUESTA_PORT'])
    const token = pty.options.env['ORQUESTA_TOKEN'] as string
    const url = (t: string) => `http://127.0.0.1:${port}/hook/${t}/${agent.record.id}/UserPromptSubmit`
    const body = JSON.stringify({ session_id: agent.record.id, prompt: 'hola', prompt_id: 'p1' })
    const bad = await fetch(url('otro'), { method: 'POST', body })
    expect(bad.status).toBe(403)
    expect(await bad.text()).toBe('')
    expect((await fetch(url(token), { method: 'POST', body })).status).toBe(204)
    await vi.waitFor(() => expect(th.host.agentInfo(agent.record.id)?.runtime.activity).toBe('working'))
  })

  it('instalar Grok: el instalador oficial en una terminal y, al volver a buscar, aparece en providers', async () => {
    let installed: string | null = null
    const th = setup({
      system: {
        grok: {
          findGrok: async () => installed,
          grokVersion: async () => 'grok 1.0.112 (test)',
          models: async () => ({ loggedIn: false, method: null, defaultModel: null, models: [] }),
          logout: async () => undefined,
          sessionUsage: async () => null
        }
      }
    })
    await th.host.start()
    const before = value(await th.host.dispatch(HOST_INVOKE.hostInfo, [], 'full'))
    expect(before.providers?.find((p) => p.id === 'grok')?.path).toBeNull()
    const task = value(await th.host.dispatch(HOST_INVOKE.setupRun, ['install-grok', 80, 24], 'full'))
    expect(task).toMatchObject({ task: 'install-grok', status: 'running' })
    const pty = th.ptys.at(-1) as FakePty
    expect(JSON.stringify(pty.options.args)).toContain('https://x.ai/cli/install.')
    // El instalador (falso) deja grok en ~/.grok/bin y termina.
    installed = join(th.userData, 'fake-home', '.grok', 'bin', 'grok.exe')
    pty.exit(0)
    const after = value(await th.host.dispatch(HOST_INVOKE.claudeRecheck, [], 'full'))
    expect(after.providers?.find((p) => p.id === 'grok')).toMatchObject({ path: installed, version: 'grok 1.0.112 (test)' })
  })

  it('worktree: `-w` con un nombre que Grok no tenga ya y la ruta prevista en el GROK_HOME de su cuenta', async () => {
    const th = grokSetup()
    const { project, grokId } = await grokRepo(th)
    const base: LaunchRequest = { projectPath: project.path, title: 'Arreglo', kind: 'claude', worktree: true, provider: 'grok', accountId: grokId }
    // Sin commits no hay worktree.
    expect(await th.host.dispatch(HOST_INVOKE.agentLaunch, [base], 'full')).toMatchObject({ ok: false })
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project.path, windowsHide: true })
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const grokHome = join(th.userData, 'accounts', grokId)
    // Grok ya tiene uno con ese nombre (de otro agente): no se repite.
    await fs.mkdir(join(grokHome, 'worktrees', 'otra-clave', 'arreglo'), { recursive: true })
    const agent = value(await th.host.dispatch(HOST_INVOKE.agentLaunch, [base], 'full'))
    expect(agent.record.worktree).toMatchObject({ slug: 'arreglo-2' })
    expect(agent.record.worktree?.path.startsWith(join(grokHome, 'worktrees'))).toBe(true)
    expect(agent.record.branch).toBeNull()
    const pty = th.ptys.find((p) => p.options.file === FAKE_GROK && JSON.stringify(p.options.args).includes('-s')) as FakePty
    expect(JSON.stringify(pty.options.args)).toContain('-w arreglo-2')
  })

  it('«Nuevos agentes» de Grok: los de su nivel por provider-defaults, la petición manda y nunca los de Claude', async () => {
    const th = grokSetup()
    const { project, grokId } = await grokRepo(th)
    const claude: AgentDefaultsChange = { set: { model: 'sonnet', effort: 'max' }, unset: [] }
    value(await th.host.dispatch(HOST_INVOKE.agentDefaultsSetLevel, [{ kind: 'machine' }, claude], 'full'))
    const grokMachine = { set: { model: 'grok-4.6', effort: 'minimal' as const }, unset: [] }
    value(await th.host.dispatch(HOST_INVOKE.providerDefaultsSetLevel, ['grok', { kind: 'machine' }, grokMachine], 'full'))
    const repoLevel = { kind: 'repo', projectPath: project.path } as const
    const grokRepoChange = { set: { permissionMode: 'plan' as const }, unset: [] }
    const view = value(
      await th.host.dispatch(HOST_INVOKE.providerDefaultsSetLevel, ['grok', repoLevel, grokRepoChange], 'full')
    ) as ProviderDefaultsView
    expect(view.resolved).toEqual({ model: 'grok-4.6', effort: 'minimal', permissionMode: 'plan' })
    const refused = await th.host.dispatch(HOST_INVOKE.providerDefaultsGetLevel, ['claude', repoLevel], 'full')
    expect(refused.ok).toBe(false)

    const request: LaunchRequest = {
      projectPath: project.path,
      title: 'Grok',
      kind: 'claude',
      worktree: false,
      provider: 'grok',
      accountId: grokId,
      effort: 'high'
    }
    const agent = value(await th.host.dispatch(HOST_INVOKE.agentLaunch, [request], 'full'))
    expect(agent.record).toMatchObject({ model: 'grok-4.6', effort: 'high', permissionMode: 'plan' })
    const pty = th.ptys.find((p) => p.options.file === FAKE_GROK && JSON.stringify(p.options.args).includes('-s')) as FakePty
    const args = JSON.stringify(pty.options.args)
    expect(args).toContain('grok-4.6')
    expect(args).not.toContain('sonnet')
    expect(args).not.toContain('minimal')
  })

  it('tokens al terminar el turno: si Grok aún no ha guardado la sesión, se vuelve a leer', async () => {
    // En la prueba real, `grok usage <id>` da «Session not found» justo en el `Stop` y la sesión 1,5 s después.
    const sessionUsage = vi
      .fn<(grokPath: string, env: Record<string, string>, sessionId: string) => Promise<TokenUsage | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ input: 194782, output: 1850, cacheCreation: 0, cacheRead: 139392 })
    const th = setup({
      tokenRetryDelaysMs: [0, 0],
      system: {
        grok: {
          findGrok: async () => FAKE_GROK,
          grokVersion: async () => 'grok 1.0.112 (test)',
          models: async () => ({ loggedIn: true, method: 'grok.com', defaultModel: 'grok-4.6', models: [] }),
          logout: async () => undefined,
          sessionUsage
        }
      }
    })
    const { project, grokId } = await grokRepo(th)
    const request: LaunchRequest = { projectPath: project.path, title: 'Grok', kind: 'claude', worktree: false, provider: 'grok', accountId: grokId }
    const agent = value(await th.host.dispatch(HOST_INVOKE.agentLaunch, [request], 'full'))
    const pty = th.ptys.find((p) => p.options.file === FAKE_GROK && JSON.stringify(p.options.args).includes('-s')) as FakePty
    const port = Number(pty.options.env['ORQUESTA_PORT'])
    const token = pty.options.env['ORQUESTA_TOKEN'] as string
    const send = (event: string, body: object) =>
      fetch(`http://127.0.0.1:${port}/hook/${token}/${agent.record.id}/${event}`, { method: 'POST', body: JSON.stringify(body) })
    await send('UserPromptSubmit', { session_id: agent.record.id, prompt: 'hola', prompt_id: 'p1' })
    await send('Stop', { session_id: agent.record.id, prompt_id: 'p1', reason: 'end_turn', last_assistant_message: 'hecho' })
    await vi.waitFor(() =>
      expect(th.host.agentInfo(agent.record.id)?.runtime.tokens).toEqual({ input: 194782, output: 1850, cacheCreation: 0, cacheRead: 139392 })
    )
    expect(sessionUsage.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('sin provider (lanzamiento con un clic): la cuenta de la cascada decide; con uno que no casa, error', async () => {
    const th = grokSetup()
    const { project, grokId } = await grokRepo(th)
    value(await th.host.dispatch(HOST_INVOKE.accountSetRepo, [project.path, grokId], 'full'))
    const base: LaunchRequest = { projectPath: project.path, title: 'Uno', kind: 'claude', worktree: false }
    const agent = value(await th.host.dispatch(HOST_INVOKE.agentLaunch, [base], 'full'))
    expect(agent.record).toMatchObject({ provider: 'grok', accountId: grokId })
    expect(th.ptys.some((p) => p.options.file === FAKE_GROK && JSON.stringify(p.options.args).includes(agent.record.id))).toBe(true)
    // Con `provider: 'claude'`, la cuenta del repo (de Grok) se salta: Claude con la suya.
    const claude = value(await th.host.dispatch(HOST_INVOKE.agentLaunch, [{ ...base, provider: 'claude' }], 'full'))
    expect(claude.record.provider).toBe('claude')
    expect(claude.record.accountId).not.toBe(grokId)
    // Elegida de Grok y pedido Claude: error claro.
    const mismatch = await th.host.dispatch(HOST_INVOKE.agentLaunch, [{ ...base, provider: 'claude', accountId: grokId }], 'full')
    expect(mismatch).toEqual({ ok: false, error: 'Esa cuenta es de otro proveedor.' })
  })
})
