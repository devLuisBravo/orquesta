import { mkdirSync, mkdtempSync, promises as fs, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import type { HostEventChannel, HostEventContract } from '@shared/ipc'
import type { AgentDataEvent, AgentInfo } from '@shared/types'
import { cleanEnv } from '../env/shellEnv'
import { SESSION_SETTINGS_FILE } from '../hooks/sessionSettings'
import type { PtyExitEvent, PtyProcess, PtySpawnOptions } from '../pty/ptyFactory'
import { createHost } from './createHost'
import type { Host, HostOptions } from './createHost'
import { SCOPE_DENIED_MESSAGE } from './dispatch'

/** PTY falso: sale al segundo Ctrl+C (la salida limpia de AgentManager). */
class FakePty implements PtyProcess {
  readonly pid = 4242
  written: string[] = []
  private dataListeners: ((d: string) => void)[] = []
  private exitListeners: ((e: PtyExitEvent) => void)[] = []
  private ctrlC = 0

  constructor(readonly options: PtySpawnOptions) {}

  onData(l: (d: string) => void) {
    this.dataListeners.push(l)
    return { dispose: () => undefined }
  }
  onExit(l: (e: PtyExitEvent) => void) {
    this.exitListeners.push(l)
    return { dispose: () => undefined }
  }
  write(data: string): void {
    this.written.push(data)
    if (data === '\x03' && ++this.ctrlC >= 2) this.exit(0)
  }
  resize(): void {}
  kill(): void {
    this.exit(1)
  }
  emit(data: string): void {
    for (const l of this.dataListeners) l(data)
  }
  exit(exitCode: number): void {
    for (const l of this.exitListeners) l({ exitCode })
  }
}

const FAKE_CLAUDE = process.platform === 'win32' ? 'C:\\fake\\claude.exe' : '/fake/claude'

interface Emitted {
  channel: HostEventChannel
  payload: unknown
}

let base: string
let host: Host | null

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-host-')))
  host = null
})

afterEach(async () => {
  await host?.shutdown()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

function setup(overrides: Partial<HostOptions> = {}) {
  const userData = join(base, 'userdata')
  const spaceDir = join(base, 'space')
  mkdirSync(spaceDir, { recursive: true })
  const ptys: FakePty[] = []
  const events: Emitted[] = []
  // Sin variables CLAUDE* del usuario: la cuenta 1 vive en la carpeta temporal.
  const env = Object.fromEntries(Object.entries(cleanEnv(process.env)).filter(([k]) => !/^CLAUDE/i.test(k)))
  const created = createHost({
    userDataDir: userData,
    appVersion: '9.9.9',
    runtime: 'node',
    execPath: join(base, 'node-del-anfitrion'),
    emit: (channel, payload) => events.push({ channel, payload }),
    canHoldRequests: () => true,
    system: {
      ptyFactory: (options) => {
        const pty = new FakePty(options)
        ptys.push(pty)
        return pty
      },
      resolveEnv: async () => env,
      findClaude: async () => FAKE_CLAUDE,
      claudeVersion: async () => '2.1.200 (Claude Code)',
      claudeAuthStatus: async () => ({ loggedIn: true, method: 'claude.ai', email: 'host@example.com', plan: 'max', orgName: null }),
      claudeAuthLogout: async () => undefined,
      probeUsage: async () => null,
      agentProcessOps: null,
      serverProcessOps: null,
      treeKill: async () => undefined,
      homeDir: base,
      processEnv: { CLAUDE_CONFIG_DIR: join(base, 'claude-config') }
    },
    ...overrides
  })
  host = created
  const of = <C extends HostEventChannel>(channel: C): HostEventContract[C][] =>
    events.filter((e) => e.channel === channel).map((e) => e.payload as HostEventContract[C])
  return { host: created, userData, spaceDir, ptys, events, of }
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

  it('un canal desconocido o con datos no válidos no llega a ningún servicio', async () => {
    const { host } = setup()
    await host.start()
    expect(await host.dispatch('agents:launch-everything', [], 'local')).toEqual({ ok: false, error: 'Canal desconocido' })
    const result = await host.dispatch(HOST_INVOKE.agentClose, ['no-es-un-id'], 'local')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/^Datos no válidos/)
  })
})
