// Solo para tests: un anfitrión real (`createHost`) en una carpeta temporal, con PTY falso y sin `claude` real, y un
// cliente del protocolo a mano (`RawClient`, por el endpoint local o por TCP).

import { mkdirSync } from 'node:fs'
import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE } from '@shared/ipc'
import type { HostEventChannel, HostEventContract, IpcResult } from '@shared/ipc'
import { PROTOCOL } from '@shared/protocol'
import type { HostMessage, WelcomeMessage } from '@shared/protocol'
import type { AgentDataEvent } from '@shared/types'
import { cleanEnv } from '../env/shellEnv'
import { encodeFrame, FrameDecoder, HOST_FRAME_MAX_BYTES } from '../net/framing'
import type { PtyExitEvent, PtyProcess, PtySpawnOptions } from '../pty/ptyFactory'
import { createHost } from './createHost'
import type { Host, HostOptions } from './createHost'
import type { GithubClient } from './github'
import { nullAvailabilitySource } from './availability/availabilitySource'
import type { HealthSource } from './health/systemHealth'

/** PTY falso: sale al segundo Ctrl+C (la salida limpia de AgentManager). */
export class FakePty implements PtyProcess {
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

export const FAKE_CLAUDE = process.platform === 'win32' ? 'C:\\fake\\claude.exe' : '/fake/claude'
export const FAKE_GH = process.platform === 'win32' ? 'C:\\fake\\gh.exe' : '/fake/gh'
export const FAKE_WINGET = 'C:\\fake\\winget.exe'

/**
 * Cliente de GitHub falso (sin ejecutar nada): sin `installed`, ni `gh` ni winget; con él, `gh` sin sesión y winget.
 * `status` se puede cambiar en cada test.
 */
export function fakeGithubClient(installed = false): GithubClient & { status: ReturnType<typeof vi.fn> } {
  const status = vi.fn(async () =>
    installed
      ? { installed: true, version: '2.106.1', loggedIn: false, host: 'github.com' as const, problem: 'not-logged-in' as const }
      : { installed: false, loggedIn: false, host: 'github.com' as const, problem: 'not-installed' as const }
  )
  return {
    findCli: async () => (installed ? FAKE_GH : null),
    status,
    loginCommand: async () => (installed ? { file: FAKE_GH, args: ['auth', 'login', '--web'], extraEnv: {} } : null),
    installCommand: async () => ({ file: FAKE_WINGET, args: ['install', '--id', 'GitHub.cli'], extraEnv: {} })
  }
}
export const FAKE_CLAUDE_VERSION = '2.1.200 (Claude Code)'

/** Salud fija (sin medir nada del sistema). */
export function fakeHealthSource(): HealthSource {
  return {
    read: async () => ({
      at: Date.now(),
      cpu: { usage: 10, temp: 50, model: 'CPU de prueba', cores: 8 },
      gpus: [],
      memory: { used: 4 * 1024 ** 3, total: 16 * 1024 ** 3 },
      disks: [{ name: 'C:', label: null, free: 200 * 1024 ** 3, total: 500 * 1024 ** 3 }],
      net: { rxRate: 1000, txRate: 500, adapter: null, latencyMs: null }
    }),
    release: () => undefined
  }
}

export interface Emitted {
  channel: HostEventChannel
  payload: unknown
}

export interface TestHost {
  host: Host
  userData: string
  spaceDir: string
  ptys: FakePty[]
  events: Emitted[]
  of<C extends HostEventChannel>(channel: C): HostEventContract[C][]
}

/**
 * Anfitrión real en `<base>/userdata`, con un space vacío en `<base>/space`. Hay que llamar a `shutdown`. Lo que
 * venga en `overrides.system` sustituye solo esas piezas del sistema falso.
 */
export function createTestHost(base: string, overrides: Partial<HostOptions> = {}): TestHost {
  const { system: systemOverrides, ...rest } = overrides
  const userData = join(base, 'userdata')
  const spaceDir = join(base, 'space')
  mkdirSync(spaceDir, { recursive: true })
  const ptys: FakePty[] = []
  const events: Emitted[] = []
  // Sin variables CLAUDE* del usuario: la cuenta 1 vive en la carpeta temporal.
  const env = Object.fromEntries(Object.entries(cleanEnv(process.env)).filter(([k]) => !/^CLAUDE/i.test(k)))
  const host = createHost({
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
      // Sin leer el registro (PowerShell) al volver a buscar `claude`.
      refreshEnv: async (current) => current,
      findClaude: async () => FAKE_CLAUDE,
      claudeVersion: async () => FAKE_CLAUDE_VERSION,
      claudeAuthStatus: async () => ({
        loggedIn: true,
        method: 'claude.ai',
        email: 'host@example.com',
        plan: 'max',
        orgName: null
      }),
      claudeAuthLogout: async () => undefined,
      probeUsage: async () => null,
      // Nunca la `grok` real: sin Grok instalado.
      grok: { findGrok: async () => null },
      agentProcessOps: null,
      serverProcessOps: null,
      treeKill: async () => undefined,
      homeDir: base,
      processEnv: { CLAUDE_CONFIG_DIR: join(base, 'claude-config') },
      // Sin PowerShell: el tipo de máquina, fijo.
      machineKind: async () => 'desktop',
      // Nunca la `gh` real.
      createGithub: () => fakeGithubClient(),
      // Sin PowerShell ni `nvidia-smi`: una salud fija.
      createHealthSource: () => fakeHealthSource(),
      // Nunca `powercfg` ni el registro de eventos reales: sin disponibilidad.
      createAvailabilitySource: () => nullAvailabilitySource(),
      ...systemOverrides
    },
    ...rest
  })
  const of = <C extends HostEventChannel>(channel: C): HostEventContract[C][] =>
    events.filter((e) => e.channel === channel).map((e) => e.payload as HostEventContract[C])
  return { host, userData, spaceDir, ptys, events, of }
}

/** Lanza un agente en un repo nuevo del space (llamando al anfitrión directamente). Hace falta `start()` antes. */
export async function launchAgent(th: TestHost): Promise<{ id: string; pty: FakePty }> {
  const space = await th.host.dispatch(HOST_LOCAL_INVOKE.spacesAddPath, [th.spaceDir], 'local')
  if (!space.ok) throw new Error(space.error)
  const project = await th.host.dispatch(HOST_INVOKE.projectCreate, [space.value.id, `repo-${th.ptys.length}`], 'full')
  if (!project.ok) throw new Error(project.error)
  const agent = await th.host.dispatch(
    HOST_INVOKE.agentLaunch,
    [{ projectPath: project.value.path, title: 'Agente', kind: 'claude', worktree: false, cols: 80, rows: 24 }],
    'full'
  )
  if (!agent.ok) throw new Error(agent.error)
  return { id: agent.value.record.id, pty: th.ptys.at(-1) as FakePty }
}

/** Salida del PTY de un agente; espera a que el anfitrión la agrupe y devuelve su `seq`. */
export async function agentOutput(th: TestHost, pty: FakePty, id: string, data: string): Promise<number> {
  const mine = (): AgentDataEvent[] => th.of(HOST_EVENT.agentData).filter((e) => e.id === id)
  const before = mine().length
  pty.emit(data)
  await vi.waitFor(() => expect(mine().length).toBe(before + 1), { interval: 5 })
  return (mine().at(-1) as AgentDataEvent).seq
}

/** Endpoint local (ruta del pipe o del socket) o TCP. */
export type RawEndpoint = string | { host: string; port: number }

/**
 * Cliente del protocolo a mano (el visor de verdad, `client/machineConnection.ts`, tiene sus propios tests): guarda
 * todo lo que llega y permite mandar lo que un visor normal no mandaría.
 */
export class RawClient {
  readonly messages: HostMessage[] = []
  closed = false
  /** Bytes recibidos (para ver que un corte no respondió nada). */
  received = 0
  /** Contestar a los `ping` (como un visor normal). */
  autoPong = true
  private nextId = 1
  private readonly decoder = new FrameDecoder({ maxBytes: HOST_FRAME_MAX_BYTES })

  constructor(readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => {
      this.received += chunk.length
      this.decoder.push(chunk, (m) => {
        const message = m as HostMessage
        this.messages.push(message)
        if (message.t === 'ping' && this.autoPong) this.send({ t: 'pong' })
      })
    })
    socket.on('close', () => (this.closed = true))
    socket.on('error', () => undefined)
  }

  static connect(endpoint: RawEndpoint, localAddress?: string): Promise<RawClient> {
    return new Promise((resolve, reject) => {
      const socket =
        typeof endpoint === 'string'
          ? connect({ path: endpoint })
          : connect({ host: endpoint.host, port: endpoint.port, localAddress })
      socket.once('connect', () => resolve(new RawClient(socket)))
      socket.once('error', reject)
    })
  }

  send(message: unknown): void {
    this.socket.write(encodeFrame(message, { maxBytes: HOST_FRAME_MAX_BYTES }))
  }

  of<T extends HostMessage['t']>(t: T): Extract<HostMessage, { t: T }>[] {
    return this.messages.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t)
  }

  async next<T extends HostMessage['t']>(t: T, from = 0): Promise<Extract<HostMessage, { t: T }>> {
    let found: Extract<HostMessage, { t: T }> | undefined
    await vi.waitFor(() => {
      found = this.messages.slice(from).find((m): m is Extract<HostMessage, { t: T }> => m.t === t)
      expect(found).toBeDefined()
    })
    return found as Extract<HostMessage, { t: T }>
  }

  async hello(token: string, protocol = PROTOCOL): Promise<WelcomeMessage> {
    this.send({ t: 'hello', protocol, minProtocol: protocol, client: { kind: 'desktop', version: 'test' }, token })
    return this.next('welcome')
  }

  async invoke<T = unknown>(ch: string, args: unknown[]): Promise<IpcResult<T>> {
    const id = this.nextId++
    this.send({ t: 'inv', id, ch, args })
    let res: Extract<HostMessage, { t: 'res' }> | undefined
    await vi.waitFor(
      () => {
        res = this.of('res').find((m) => m.id === id)
        expect(res).toBeDefined()
      },
      { interval: 5 }
    )
    const r = res as Extract<HostMessage, { t: 'res' }>
    return r.ok ? { ok: true, value: r.value as T } : { ok: false, error: r.error }
  }

  /** Eventos (`ev`) de un canal recibidos hasta ahora. */
  events<T>(ch: string): T[] {
    return this.of('ev')
      .filter((e) => e.ch === ch)
      .map((e) => e.p as T)
  }
}
