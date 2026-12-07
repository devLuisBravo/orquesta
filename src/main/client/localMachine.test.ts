import { describe, expect, it, vi } from 'vitest'
import { HOST_LOCAL_INVOKE } from '@shared/ipc'
import type { IpcResult } from '@shared/ipc'
import type { HostLiveWork } from '@shared/types'
import type { HostLock } from '../host/hostLock'
import {
  HostRestartDeclinedError,
  LocalMachine,
  hostIsOutdated,
  planHostRestart,
  waitForPidExit
} from './localMachine'
import type { LocalMachineConnection, LocalMachineDeps, RestartChoice, RestartPrompt } from './localMachine'
import type { MachineStatus, WelcomeInfo } from './machineConnection'

const BUILD = 'build-visor'

interface FakeHost {
  pid: number
  buildId?: string
  work: HostLiveWork
  incompatible?: boolean
  /** No sale con `host:stop` (hay que terminarlo). */
  stuck?: boolean
}

/** Un anfitrión de mentira y su conexión: `ensureHost` lanza uno nuevo (de `launchBuild`) si no hay ninguno vivo. */
class World {
  host: FakeHost | null
  launchBuild: string | undefined = BUILD
  readonly alive = new Set<number>()
  readonly stops: unknown[][] = []
  readonly killed: number[] = []
  ensureCalls = 0
  private nextPid = 200

  constructor(host: FakeHost | null) {
    this.host = host
    if (host) this.alive.add(host.pid)
  }

  lock(): HostLock | null {
    if (!this.host) return null
    return {
      pid: this.host.pid,
      version: '0.0.0',
      protocol: 1,
      machineId: 'm1',
      endpoint: '\\\\.\\pipe\\orquesta-test',
      tcp: null,
      startedAt: new Date(0).toISOString(),
      ...(this.host.buildId ? { buildId: this.host.buildId } : {})
    }
  }

  async ensureHost(): Promise<{ lock: HostLock; launched: boolean }> {
    this.ensureCalls++
    if (this.host && this.alive.has(this.host.pid)) return { lock: this.lock()!, launched: false }
    const pid = this.nextPid++
    this.host = { pid, ...(this.launchBuild ? { buildId: this.launchBuild } : {}), work: { agents: 0, servers: 0 } }
    this.alive.add(pid)
    return { lock: this.lock()!, launched: true }
  }

  /** El anfitrión muere por su cuenta (se colgó, lo mataron). */
  crash(): void {
    if (this.host) this.alive.delete(this.host.pid)
    this.host = null
  }
}

class FakeConnection {
  status: MachineStatus = 'idle'
  welcome: WelcomeInfo | null = null
  readonly listeners = new Set<(status: MachineStatus) => void>()
  readonly invoked: string[] = []

  constructor(private readonly world: World) {}

  start(): void {
    this.connect()
  }

  reconnectNow(): void {
    this.connect()
  }

  ready(): Promise<WelcomeInfo> {
    if (this.status === 'online' && this.welcome) return Promise.resolve(this.welcome)
    return Promise.reject(new Error(this.status === 'incompatible' ? 'incompatible' : 'sin conexión'))
  }

  async invoke(channel: string, args: readonly unknown[]): Promise<IpcResult<unknown>> {
    this.invoked.push(channel)
    const host = this.world.host
    if (this.status !== 'online' || !host) return { ok: false, error: 'Sin conexión con el anfitrión.' }
    if (channel === HOST_LOCAL_INVOKE.hostStatus) {
      return {
        ok: true,
        value: {
          pid: host.pid,
          version: '0.0.0',
          buildId: host.buildId ?? '',
          startedAt: new Date(0).toISOString(),
          viewers: 1,
          liveWork: host.work
        }
      }
    }
    if (channel === HOST_LOCAL_INVOKE.hostStop) {
      this.world.stops.push([...args])
      if (!host.stuck) this.world.crash()
      queueMicrotask(() => this.drop())
      return { ok: true, value: undefined }
    }
    return { ok: false, error: `canal inesperado ${channel}` }
  }

  onStatus(listener: (status: MachineStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async close(): Promise<void> {
    this.set('closed')
  }

  /** Se cae la conexión (el anfitrión murió). */
  drop(): void {
    if (this.status === 'closed') return
    this.welcome = null
    this.set('offline')
  }

  private connect(): void {
    if (this.status === 'closed') return
    const host = this.world.host
    if (!host || !this.world.alive.has(host.pid)) {
      this.welcome = null
      this.set('offline')
      return
    }
    if (host.incompatible) {
      this.welcome = null
      this.set('incompatible')
      return
    }
    this.welcome = {
      protocol: 1,
      machineId: 'm1',
      machineName: 'PC',
      platform: 'win32',
      hostVersion: '0.0.0',
      ...(host.buildId ? { buildId: host.buildId } : {}),
      claudeVersion: null,
      now: 0,
      scope: 'local',
      caps: []
    }
    this.set('online')
  }

  private set(status: MachineStatus): void {
    this.status = status
    for (const listener of [...this.listeners]) listener(status)
  }
}

function setup(host: FakeHost | null, options: { answer?: RestartChoice; deps?: Partial<LocalMachineDeps> } = {}) {
  const world = new World(host)
  const connection = new FakeConnection(world)
  const askRestart = vi.fn(async (_prompt: RestartPrompt): Promise<RestartChoice> => options.answer ?? 'restart')
  const onLinkChange = vi.fn()
  const onReconnected = vi.fn()
  const onQuitRequested = vi.fn()
  const killTree = vi.fn(async (pid: number) => {
    world.killed.push(pid)
    world.alive.delete(pid)
    if (world.host?.pid === pid) world.host = null
  })
  const machine = new LocalMachine({
    connection: connection as unknown as LocalMachineConnection,
    buildId: BUILD,
    ensureHost: () => world.ensureHost(),
    readLock: async () => world.lock(),
    pidAlive: (pid) => world.alive.has(pid),
    killTree,
    askRestart,
    onLinkChange,
    onReconnected,
    onQuitRequested,
    timings: { readyTimeoutMs: 500, stopWaitMs: 30, killWaitMs: 30, pollMs: 1, relaunchDelaysMs: [5, 10] },
    ...options.deps
  })
  return { world, connection, machine, askRestart, onLinkChange, onReconnected, onQuitRequested, killTree }
}

const idle: HostLiveWork = { agents: 0, servers: 0 }
const busy: HostLiveWork = { agents: 2, servers: 1 }

describe('decisión de reiniciar el anfitrión', () => {
  it('otra compilación, o ninguna (un anfitrión anterior al campo), es otra versión', () => {
    expect(hostIsOutdated({ buildId: BUILD }, BUILD)).toBe(false)
    expect(hostIsOutdated({ buildId: 'otra' }, BUILD)).toBe(true)
    expect(hostIsOutdated({}, BUILD)).toBe(true)
    expect(hostIsOutdated(null, BUILD)).toBe(true)
  })

  it('sin trabajo vivo se reinicia sin preguntar; con trabajo (o sin saberlo) se pregunta', () => {
    expect(planHostRestart({ incompatible: false, liveWork: idle })).toEqual({ kind: 'silent' })
    expect(planHostRestart({ incompatible: false, liveWork: { agents: 1, servers: 0 } })).toEqual({ kind: 'ask', allowLater: true })
    expect(planHostRestart({ incompatible: false, liveWork: { agents: 0, servers: 1 } })).toEqual({ kind: 'ask', allowLater: true })
    expect(planHostRestart({ incompatible: false, liveWork: null })).toEqual({ kind: 'ask', allowLater: true })
  })

  it('con el protocolo incompatible se pregunta siempre y sin «Más tarde»', () => {
    expect(planHostRestart({ incompatible: true, liveWork: idle })).toEqual({ kind: 'ask', allowLater: false })
    expect(planHostRestart({ incompatible: true, liveWork: null })).toEqual({ kind: 'ask', allowLater: false })
  })

  it('waitForPidExit: true en cuanto sale, false al pasar el tiempo', async () => {
    let t = 0
    const clock = { now: () => t, sleep: async (ms: number) => void (t += ms), pollMs: 10 }
    let checks = 0
    await expect(waitForPidExit(1, 100, { ...clock, pidAlive: () => ++checks < 3 })).resolves.toBe(true)
    await expect(waitForPidExit(1, 100, { ...clock, pidAlive: () => true })).resolves.toBe(false)
  })
})

describe('LocalMachine.start', () => {
  it('con un anfitrión de la misma compilación no lo toca', async () => {
    const { world, machine, askRestart } = setup({ pid: 10, buildId: BUILD, work: busy })
    await expect(machine.start()).resolves.toMatchObject({ buildId: BUILD })
    expect(world.ensureCalls).toBe(1)
    expect(world.stops).toEqual([])
    expect(askRestart).not.toHaveBeenCalled()
  })

  it('sin anfitrión, lo lanza y conecta', async () => {
    const { world, machine } = setup(null)
    await expect(machine.start()).resolves.toMatchObject({ buildId: BUILD })
    expect(world.ensureCalls).toBe(1)
    expect(world.host?.pid).toBe(200)
  })

  it('un anfitrión vivo de otra compilación y sin trabajo se reinicia solo, sin preguntar', async () => {
    const { world, machine, askRestart, killTree } = setup({ pid: 10, buildId: 'compilacion-vieja', work: idle })
    await expect(machine.start()).resolves.toMatchObject({ buildId: BUILD })
    expect(askRestart).not.toHaveBeenCalled()
    expect(world.stops).toEqual([[]])
    expect(world.alive.has(10)).toBe(false)
    expect(killTree).not.toHaveBeenCalled()
    expect(world.ensureCalls).toBe(2)
    expect(world.host?.pid).toBe(200)
  })

  it('un anfitrión anterior a buildId (no lo manda) también se reinicia', async () => {
    const { world, machine, askRestart } = setup({ pid: 10, work: idle })
    await expect(machine.start()).resolves.toMatchObject({ buildId: BUILD })
    expect(askRestart).not.toHaveBeenCalled()
    expect(world.stops).toEqual([[]])
  })

  it('con trabajo vivo pregunta; «Reiniciarlo ahora» lo para con forUpdate', async () => {
    const { world, machine, askRestart } = setup({ pid: 10, buildId: 'vieja', work: busy }, { answer: 'restart' })
    await expect(machine.start()).resolves.toMatchObject({ buildId: BUILD })
    expect(askRestart).toHaveBeenCalledWith({ incompatible: false, liveWork: busy })
    expect(world.stops).toEqual([[{ forUpdate: true }]])
    expect(world.host?.pid).toBe(200)
  })

  it('con trabajo vivo, «Más tarde» sigue con el que hay', async () => {
    const { world, machine } = setup({ pid: 10, buildId: 'vieja', work: busy }, { answer: 'later' })
    await expect(machine.start()).resolves.toMatchObject({ buildId: 'vieja' })
    expect(world.stops).toEqual([])
    expect(world.alive.has(10)).toBe(true)
  })

  it('si el anfitrión no sale tras host:stop, termina su árbol de procesos', async () => {
    const { world, machine, killTree } = setup({ pid: 10, buildId: 'vieja', work: idle, stuck: true })
    await expect(machine.start()).resolves.toMatchObject({ buildId: BUILD })
    expect(killTree).toHaveBeenCalledWith(10)
    expect(world.host?.pid).toBe(200)
  })

  it('protocolo incompatible: pregunta sin host:status, termina su árbol (pid del lock) y lanza otro', async () => {
    const { world, connection, machine, askRestart, killTree } = setup(
      { pid: 10, work: busy, incompatible: true },
      { answer: 'restart' }
    )
    await expect(machine.start()).resolves.toMatchObject({ buildId: BUILD })
    expect(askRestart).toHaveBeenCalledWith({ incompatible: true, liveWork: null })
    expect(connection.invoked).not.toContain(HOST_LOCAL_INVOKE.hostStop)
    expect(killTree).toHaveBeenCalledWith(10)
    expect(world.host?.pid).toBe(200)
  })

  it('protocolo incompatible y «Salir»: start falla con HostRestartDeclinedError', async () => {
    const { world, machine } = setup({ pid: 10, work: idle, incompatible: true }, { answer: 'quit' })
    await expect(machine.start()).rejects.toBeInstanceOf(HostRestartDeclinedError)
    expect(world.alive.has(10)).toBe(true)
  })

  it('un solo reinicio por sesión: si el nuevo tampoco coincide, se sigue con él', async () => {
    const { world, machine, askRestart } = setup({ pid: 10, buildId: 'vieja', work: idle })
    world.launchBuild = 'otra-mas'
    await expect(machine.start()).resolves.toMatchObject({ buildId: 'otra-mas' })
    expect(world.ensureCalls).toBe(2)
    expect(world.stops).toEqual([[]])
    expect(askRestart).not.toHaveBeenCalled()
  })
})

describe('LocalMachine: vigilancia de la conexión', () => {
  it('si el anfitrión muere: franja, lo relanza, reconecta y recarga la ventana', async () => {
    const { world, connection, machine, onLinkChange, onReconnected } = setup({ pid: 10, buildId: BUILD, work: busy })
    await machine.start()
    world.crash()
    connection.drop()
    expect(onLinkChange).toHaveBeenLastCalledWith(false)
    await vi.waitFor(() => expect(onReconnected).toHaveBeenCalledTimes(1))
    expect(onLinkChange).toHaveBeenLastCalledWith(true)
    expect(world.host?.pid).toBe(200)
    expect(machine.online).toBe(true)
    await machine.close()
  })

  it('si vuelve con un anfitrión de otra compilación sin trabajo, lo reinicia antes de recargar', async () => {
    const { world, connection, machine, onReconnected, askRestart } = setup({ pid: 10, buildId: BUILD, work: idle })
    await machine.start()
    // El primero que se relanza es de otra compilación (p. ej. otra instalación); el siguiente, de la del visor.
    world.launchBuild = 'otra'
    const ensure = world.ensureHost.bind(world)
    world.ensureHost = async () => {
      const result = await ensure()
      if (result.launched) world.launchBuild = BUILD
      return result
    }
    world.crash()
    connection.drop()
    await vi.waitFor(() => expect(onReconnected).toHaveBeenCalledTimes(1))
    expect(askRestart).not.toHaveBeenCalled()
    expect(world.stops).toEqual([[]])
    expect(connection.welcome?.buildId).toBe(BUILD)
    await machine.close()
  })

  it('stopHost para a propósito: no lo vuelve a lanzar ni pone la franja', async () => {
    const { world, machine, onLinkChange } = setup({ pid: 10, buildId: BUILD, work: busy })
    await machine.start()
    await expect(machine.stopHost()).resolves.toBe(10)
    expect(world.stops).toEqual([[]])
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(world.ensureCalls).toBe(1)
    expect(onLinkChange).not.toHaveBeenCalled()
    await machine.close()
  })

  it('stopHost para actualizar espera al proceso y, si no sale, lo termina', async () => {
    const { world, machine, killTree } = setup({ pid: 10, buildId: BUILD, work: busy, stuck: true })
    await machine.start()
    await expect(machine.stopHost({ forUpdate: true, waitForExit: true })).resolves.toBe(10)
    expect(world.stops).toEqual([[{ forUpdate: true }]])
    expect(killTree).toHaveBeenCalledWith(10)
    expect(world.alive.has(10)).toBe(false)
    await machine.close()
  })

  it('si host:stop falla (sin waitForExit), lanza y vuelve a vigilar', async () => {
    const { world, connection, machine, onLinkChange } = setup({ pid: 10, buildId: BUILD, work: busy })
    await machine.start()
    connection.invoke = async (channel: string) =>
      channel === HOST_LOCAL_INVOKE.hostStop ? { ok: false, error: 'no' } : { ok: false, error: 'sin estado' }
    await expect(machine.stopHost()).rejects.toThrow('no')
    world.crash()
    connection.drop()
    expect(onLinkChange).toHaveBeenLastCalledWith(false)
    await machine.close()
  })

  it('tras close no hace nada más', async () => {
    const { world, connection, machine, onLinkChange } = setup({ pid: 10, buildId: BUILD, work: busy })
    await machine.start()
    await machine.close()
    world.crash()
    connection.drop()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(onLinkChange).not.toHaveBeenCalled()
    expect(world.ensureCalls).toBe(1)
  })
})
