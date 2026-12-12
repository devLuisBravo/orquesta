import { existsSync, mkdtempSync, promises as fs, realpathSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE } from '@shared/ipc'
import { PROTOCOL } from '@shared/protocol'
import type { HostMessage } from '@shared/protocol'
import { DEV_BUILD_ID } from '../buildInfo'
import { encodeFrame, FrameDecoder, HOST_FRAME_MAX_BYTES } from '../net/framing'
import { RESUME_ON_START_COLS, RESUME_ON_START_ROWS } from './createHost'
import type { Host, HostOptions } from './createHost'
import { SCOPE_DENIED_MESSAGE } from './dispatch'
import { HOST_STOP_UNAVAILABLE_MESSAGE } from './handlers'
import { HOST_CONFIG_FILE, HOST_LOCK_FILE, readLocalToken } from './hostLock'
import { createHostProcess, IDLE_SHUTDOWN_MS, idleShutdownMsFromEnv, parseHostArgs } from './hostProcess'
import type { HostProcess, HostProcessDeps, HostProcessOptions } from './hostProcess'
import { startLocalHostServer } from './hostServer'
import type { LocalHostServer, LocalHostServerOptions } from './hostServer'
import type { HostNetwork, HostNetworkOptions } from './network'
import { createTestHost, launchAgent } from './testing'
import type { TestHost } from './testing'

describe('parseHostArgs', () => {
  const winDir = 'C:\\Users\\ana\\AppData\\Roaming\\Orquesta'

  it('acepta `run` con la carpeta separada o con `=`, en cualquier orden', () => {
    const ok = { ok: true, command: 'run', userDataDir: winDir }
    expect(parseHostArgs(['run', '--user-data-dir', winDir], 'win32')).toEqual(ok)
    expect(parseHostArgs([`--user-data-dir=${winDir}`, 'run'], 'win32')).toEqual(ok)
    expect(parseHostArgs(['run', '--user-data-dir', '/home/ana/.config/Orquesta'], 'linux')).toEqual({
      ok: true,
      command: 'run',
      userDataDir: '/home/ana/.config/Orquesta'
    })
  })

  it('normaliza la carpeta', () => {
    const parsed = parseHostArgs(['run', '--user-data-dir', 'C:\\datos\\.\\Orquesta\\'], 'win32')
    expect(parsed).toEqual({ ok: true, command: 'run', userDataDir: win32.resolve('C:\\datos\\Orquesta') })
    expect(parseHostArgs(['run', '--user-data-dir=/a/b/../c/'], 'darwin')).toEqual({
      ok: true,
      command: 'run',
      userDataDir: posix.resolve('/a/c')
    })
  })

  it.each([
    [[], /Falta la orden/],
    [['--user-data-dir', winDir], /Falta la orden/],
    [['run'], /Falta --user-data-dir/],
    [['run', '--user-data-dir'], /Falta la carpeta/],
    [['run', '--user-data-dir='], /Falta --user-data-dir/],
    [['run', '--user-data-dir', 'relativa'], /absoluta/],
    [['run', '--user-data-dir', winDir, '--user-data-dir', winDir], /repetido/],
    [['run', '--verbose', '--user-data-dir', winDir], /Opción desconocida: --verbose/],
    [['status', '--user-data-dir', winDir], /Orden desconocida: status/],
    [['run', 'otra', '--user-data-dir', winDir], /Argumento de más: otra/]
  ])('rechaza %j', (argv, error) => {
    const parsed = parseHostArgs(argv, 'win32')
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.error).toMatch(error)
  })

  it('una ruta de Windows no es absoluta en Linux', () => {
    expect(parseHostArgs(['run', '--user-data-dir', winDir], 'linux').ok).toBe(false)
  })
})

/** Promesa que se resuelve desde fuera. */
function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const DATA_DIR = process.platform === 'win32' ? 'C:\\orquesta-test\\userdata' : '/orquesta-test/userdata'

describe('createHostProcess (con dobles)', () => {
  let calls: string[]
  let hostOptions: HostOptions | null
  let serverOptions: LocalHostServerOptions | null
  let fakeHost: Host
  let startGate: ReturnType<typeof deferred<void>>
  let listen: ReturnType<typeof deferred<LocalHostServer>>
  let exit: ReturnType<typeof vi.fn<(code: number) => void>>
  /** Se resuelve con el código al llamar a `exit`. */
  let exited: ReturnType<typeof deferred<number>>

  const fakeServer = (): LocalHostServer =>
    ({
      endpoint: 'pipe-de-prueba',
      lock: { pid: 1234 },
      close: vi.fn(async () => {
        calls.push('close')
      }),
      releaseLock: vi.fn(async () => {
        calls.push('release')
      })
    }) as unknown as LocalHostServer

  function setup(overrides: Partial<HostProcessDeps> = {}, extra: Partial<HostProcessOptions> = {}) {
    const deps: HostProcessDeps = {
      createHost: (options) => {
        calls.push('createHost')
        hostOptions = options
        return fakeHost
      },
      startLocalHostServer: (options) => {
        calls.push('listen')
        serverOptions = options
        return listen.promise
      },
      exit,
      ...overrides
    }
    return createHostProcess(
      { userDataDir: DATA_DIR, appVersion: '1.2.3', runtime: 'electron-node', execPath: 'electron.exe', ...extra },
      deps
    )
  }

  /** Arrancado y listo (servidor escuchando y `start()` terminado). */
  async function ready(overrides: Partial<HostProcessDeps> = {}, extra: Partial<HostProcessOptions> = {}) {
    const proc = setup(overrides, extra)
    const running = proc.run()
    listen.resolve(fakeServer())
    startGate.resolve()
    await running
    return { proc, server: serverOptions as LocalHostServerOptions, options: hostOptions as HostOptions }
  }

  beforeEach(() => {
    calls = []
    hostOptions = null
    serverOptions = null
    startGate = deferred()
    listen = deferred<LocalHostServer>()
    exited = deferred<number>()
    exit = vi.fn<(code: number) => void>((code) => {
      calls.push('exit')
      exited.resolve(code)
    })
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    fakeHost = {
      dispatch: vi.fn(async () => ({ ok: true, value: 'hecho' })),
      send: vi.fn(),
      onEmit: vi.fn(() => () => undefined),
      streamBuffer: vi.fn(),
      start: vi.fn(() => {
        calls.push('start')
        return startGate.promise
      }),
      shutdown: vi.fn(async () => {
        calls.push('shutdown')
      }),
      releaseHeldRequests: vi.fn(),
      hasLiveWork: vi.fn(() => false)
    } as unknown as Host
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('arranca en orden: anfitrión, servidor local y después `start()`', async () => {
    const proc = setup()
    const running = proc.run()
    expect(calls).toEqual(['createHost', 'listen'])
    expect(hostOptions).toMatchObject({ userDataDir: DATA_DIR, appVersion: '1.2.3', runtime: 'electron-node' })
    expect(serverOptions).toMatchObject({ userDataDir: DATA_DIR, hostVersion: '1.2.3', buildId: DEV_BUILD_ID })
    listen.resolve(fakeServer())
    await vi.waitFor(() => expect(calls).toEqual(['createHost', 'listen', 'start']))
    startGate.resolve()
    await running
    expect(exit).not.toHaveBeenCalled()
    expect(console.info).toHaveBeenCalledWith('[host] Listo.')
  })

  it('con otro anfitrión en la misma carpeta (`EADDRINUSE`) sale con 0 sin cargar nada', async () => {
    const proc = setup()
    listen.reject(Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }))
    await proc.run()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(calls).toEqual(['createHost', 'listen', 'exit'])
    expect(fakeHost.start).not.toHaveBeenCalled()
    expect(fakeHost.shutdown).not.toHaveBeenCalled()
  })

  it('si no puede escuchar por otra causa, sale con 1', async () => {
    const proc = setup()
    listen.reject(Object.assign(new Error('listen EACCES'), { code: 'EACCES' }))
    await proc.run()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    expect(fakeHost.start).not.toHaveBeenCalled()
  })

  it('los `inv` que llegan antes de que termine `start()` esperan', async () => {
    const proc = setup()
    const running = proc.run()
    listen.resolve(fakeServer())
    await vi.waitFor(() => expect(fakeHost.start).toHaveBeenCalled())

    const target = (serverOptions as LocalHostServerOptions).host
    let answered = false
    const pending = target.dispatch(HOST_INVOKE.spacesList, [], 'local').then((r) => {
      answered = true
      return r
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(answered).toBe(false)
    expect(fakeHost.dispatch).not.toHaveBeenCalled()

    startGate.resolve()
    await expect(pending).resolves.toEqual({ ok: true, value: 'hecho' })
    expect(fakeHost.dispatch).toHaveBeenCalledWith(HOST_INVOKE.spacesList, [], 'local')
    await running
    // Lo demás pasa directo al anfitrión.
    expect(target.send).toBe(fakeHost.send)
    expect(target.streamBuffer).toBe(fakeHost.streamBuffer)
  })

  it('retiene peticiones solo con visores; al irse el último, las devuelve a la terminal', async () => {
    const proc = setup()
    void proc.run()
    const options = hostOptions as HostOptions
    const server = serverOptions as LocalHostServerOptions
    expect(options.canHoldRequests()).toBe(false)
    server.onViewerCountChange?.(2)
    expect(options.canHoldRequests()).toBe(true)
    expect(proc.viewerCount).toBe(2)
    server.onViewerCountChange?.(1)
    expect(fakeHost.releaseHeldRequests).not.toHaveBeenCalled()
    server.onViewerCountChange?.(0)
    expect(options.canHoldRequests()).toBe(false)
    expect(fakeHost.releaseHeldRequests).toHaveBeenCalledTimes(1)
  })

  it('da al anfitrión y al lock la compilación y cuándo arrancó, y al anfitrión sus visores (`host:status`)', async () => {
    const proc = setup({}, { buildId: 'compilacion-1' })
    void proc.run()
    const options = hostOptions as HostOptions
    const server = serverOptions as LocalHostServerOptions
    expect(options.buildId).toBe('compilacion-1')
    expect(server.buildId).toBe('compilacion-1')
    expect(Date.parse(options.processStatus?.startedAt ?? '')).not.toBeNaN()
    expect(server.startedAt).toBe(options.processStatus?.startedAt)
    expect(options.processStatus?.viewers()).toBe(0)
    server.onViewerCountChange?.(3)
    expect(options.processStatus?.viewers()).toBe(3)
  })

  it('parada: servidor local cerrado, `shutdown()`, lock fuera y salida, una sola vez y con el código más alto', async () => {
    const { proc } = await ready()
    calls = []
    const first = proc.stop(0, 'SIGINT')
    const second = proc.stop(1, 'uncaughtException')
    expect(second).toBe(first)
    await first
    // El lock se borra después de guardar: hasta entonces, un visor que llegue espera en vez de lanzar otro.
    expect(calls).toEqual(['close', 'shutdown', 'release', 'exit'])
    expect(fakeHost.shutdown).toHaveBeenCalledWith({ forUpdate: false })
    expect(exit).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('`requestStop` (canal `host:stop`) para con 0', async () => {
    const { options } = await ready()
    options.requestStop?.({})
    expect(await exited.promise).toBe(0)
    expect(fakeHost.shutdown).toHaveBeenCalledTimes(1)
    expect(fakeHost.shutdown).toHaveBeenCalledWith({ forUpdate: false })
    expect(console.info).toHaveBeenCalledWith('[host] Parando (host:stop)…')
  })

  it('`requestStop` con `forUpdate` se lo pasa a `shutdown()` (apunta los agentes vivos para reanudarlos)', async () => {
    const { options } = await ready()
    options.requestStop?.({ forUpdate: true })
    expect(await exited.promise).toBe(0)
    expect(fakeHost.shutdown).toHaveBeenCalledWith({ forUpdate: true })
    expect(console.info).toHaveBeenCalledWith('[host] Parando (host:stop para actualizar)…')
  })

  it('`forUpdate` aún cuenta si llega con la parada empezada, antes de `shutdown()`', async () => {
    const proc = setup()
    const running = proc.run()
    listen.resolve(fakeServer())
    await vi.waitFor(() => expect(fakeHost.start).toHaveBeenCalled())
    const stopping = proc.stop(0, 'SIGTERM')
    expect(proc.stop(0, 'host:stop para actualizar', { forUpdate: true })).toBe(stopping)
    startGate.resolve()
    await Promise.all([running, stopping])
    expect(fakeHost.shutdown).toHaveBeenCalledWith({ forUpdate: true })
  })

  it('una parada mientras escucha cierra el servidor, borra el lock y no llega a `start()`', async () => {
    const proc = setup()
    const running = proc.run()
    const stopping = proc.stop(0, 'SIGTERM')
    listen.resolve(fakeServer())
    await running
    await stopping
    expect(calls).toEqual(['createHost', 'listen', 'close', 'release', 'exit'])
  })

  it('una parada durante `start()` espera a que termine para cerrarlo', async () => {
    const proc = setup()
    const running = proc.run()
    listen.resolve(fakeServer())
    await vi.waitFor(() => expect(fakeHost.start).toHaveBeenCalled())
    const stopping = proc.stop(0, 'SIGBREAK')
    await new Promise((r) => setTimeout(r, 20))
    expect(fakeHost.shutdown).not.toHaveBeenCalled()
    startGate.resolve()
    await Promise.all([running, stopping])
    expect(calls).toEqual(['createHost', 'listen', 'start', 'close', 'shutdown', 'release', 'exit'])
  })

  it('si la parada se atasca, sale igualmente con 1 al pasar el tope', async () => {
    fakeHost.shutdown = vi.fn(() => new Promise<void>(() => undefined))
    const { proc } = await ready({}, { stopTimeoutMs: 30 })
    void proc.stop(0, 'SIGINT')
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
  })

  /** Red de prueba: anota lo que se le pide. */
  function fakeNetwork(listenEnabled = false): HostNetwork {
    return {
      listenEnabled,
      start: vi.fn(() => {
        calls.push('network.start')
      }),
      stopListening: vi.fn(async () => {
        calls.push('network.stopListening')
      }),
      close: vi.fn(async () => {
        calls.push('network.close')
      })
    } as unknown as HostNetwork
  }

  it('red: se abre con el endpoint ya suyo y antes de `start()`, escucha después; al parar, deja de escuchar lo primero y se cierra tras guardar', async () => {
    const network = fakeNetwork()
    let networkOptions: HostNetworkOptions | null = null
    const openNetwork = vi.fn(async (options: HostNetworkOptions) => {
      calls.push('openNetwork')
      networkOptions = options
      return network
    })
    const { proc, options } = await ready({ openNetwork }, { tailscaleCli: 'C:\\e2e\\fake-tailscale.mjs' })
    expect(calls).toEqual(['createHost', 'listen', 'openNetwork', 'start', 'network.start'])
    expect(networkOptions).toMatchObject({ userDataDir: DATA_DIR, tailscaleCli: 'C:\\e2e\\fake-tailscale.mjs' })
    // Los canales de la red (`listen:*`, `pair:*`, `devices:*`) la encuentran.
    expect(options.network?.()).toBe(network)

    calls = []
    await proc.stop(0, 'SIGINT')
    expect(calls).toEqual(['network.stopListening', 'close', 'shutdown', 'network.close', 'release', 'exit'])
  })

  it('las CLIs de GitHub de pruebas (`ORQUESTA_GH_CLI`, `ORQUESTA_WINGET_CLI`) llegan al anfitrión; sin ellas, nada', async () => {
    const { options } = await ready({}, { githubCli: 'C:\\e2e\\gh.mjs', wingetCli: 'C:\\e2e\\winget.mjs' })
    expect(options).toMatchObject({ githubCli: 'C:\\e2e\\gh.mjs', wingetCli: 'C:\\e2e\\winget.mjs' })
  })

  it('sin CLIs de GitHub de pruebas, el anfitrión busca las de verdad', async () => {
    const { options } = await ready()
    expect(options).not.toHaveProperty('githubCli')
    expect(options).not.toHaveProperty('wingetCli')
  })

  it('red: si no se puede abrir, sigue sin ella (sus canales dirán que no está disponible)', async () => {
    const openNetwork = vi.fn(async () => {
      throw new Error('disco lleno')
    })
    const { options } = await ready({ openNetwork })
    expect(calls).toEqual(['createHost', 'listen', 'start'])
    expect(options.network?.()).toBeNull()
    expect(console.error).toHaveBeenCalledWith(
      '[host] No se pudo preparar la conexión con otros equipos; sigue sin ella:',
      expect.any(Error)
    )
  })

  describe('apagado por inactividad', () => {
    const IDLE = 60_000
    const BUSY_MESSAGE = '[host] Sin visores, pero con agentes o servidores en marcha: sigue.'

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    const idleStopped = (): boolean =>
      vi.mocked(console.info).mock.calls.some(([message]) => message === '[host] Parando (inactividad)…')

    async function idleReady(overrides: Partial<HostProcessDeps> = {}): Promise<HostProcess> {
      const { proc } = await ready(overrides, { idleShutdownMs: IDLE })
      return proc
    }

    it('10 min por defecto', () => {
      expect(IDLE_SHUTDOWN_MS).toBe(600_000)
    })

    it('sin visores ni trabajo, se para sola con 0 pasado el tiempo (también si ningún visor llegó a conectar)', async () => {
      await idleReady()
      await vi.advanceTimersByTimeAsync(IDLE - 1)
      expect(idleStopped()).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(idleStopped()).toBe(true)
      expect(await exited.promise).toBe(0)
      expect(calls.slice(-4)).toEqual(['close', 'shutdown', 'release', 'exit'])
    })

    it('un visor que conecta lo cancela; cuenta otra vez desde que se va el último', async () => {
      await idleReady()
      const server = serverOptions as LocalHostServerOptions
      await vi.advanceTimersByTimeAsync(IDLE / 2)
      server.onViewerCountChange?.(1)
      server.onViewerCountChange?.(2)
      await vi.advanceTimersByTimeAsync(IDLE * 3)
      expect(idleStopped()).toBe(false)
      server.onViewerCountChange?.(1)
      await vi.advanceTimersByTimeAsync(IDLE * 3)
      expect(idleStopped()).toBe(false)
      server.onViewerCountChange?.(0)
      await vi.advanceTimersByTimeAsync(IDLE - 1)
      expect(idleStopped()).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(idleStopped()).toBe(true)
    })

    it('con agentes o servidores en marcha sigue y vuelve a mirar cada tanto; sin ellos, se para', async () => {
      const busy = vi.fn(() => true)
      fakeHost.hasLiveWork = busy
      await idleReady()
      await vi.advanceTimersByTimeAsync(IDLE)
      expect(busy).toHaveBeenCalledTimes(1)
      expect(idleStopped()).toBe(false)
      await vi.advanceTimersByTimeAsync(IDLE)
      expect(busy).toHaveBeenCalledTimes(2)
      expect(idleStopped()).toBe(false)
      // Se anota una vez por periodo sin visores, no en cada vuelta.
      expect(vi.mocked(console.info).mock.calls.filter(([m]) => m === BUSY_MESSAGE)).toHaveLength(1)
      busy.mockReturnValue(false)
      await vi.advanceTimersByTimeAsync(IDLE)
      expect(idleStopped()).toBe(true)
      expect(await exited.promise).toBe(0)
    })

    it('con la escucha por Tailscale activada no se apaga solo (otros equipos tienen que poder entrar)', async () => {
      await idleReady({ openNetwork: async () => fakeNetwork(true) })
      await vi.advanceTimersByTimeAsync(IDLE * 5)
      expect(idleStopped()).toBe(false)
      expect(exit).not.toHaveBeenCalled()
      expect(
        vi.mocked(console.info).mock.calls.filter(([m]) => m === '[host] Sin visores, pero con la escucha por Tailscale activada: sigue.')
      ).toHaveLength(1)
    })

    it('con arranque con el sistema no se apaga solo', async () => {
      await idleReady({ isAutostartEnabled: () => true })
      await vi.advanceTimersByTimeAsync(IDLE * 5)
      expect(idleStopped()).toBe(false)
      expect(fakeHost.hasLiveWork).not.toHaveBeenCalled()
      expect(exit).not.toHaveBeenCalled()
    })

    it('el arranque con el sistema sale de `host.json` (openAutostart), llega a los canales y cuenta en cuanto cambia', async () => {
      const flag = {
        enabled: false,
        get: () => ({ enabled: flag.enabled }),
        set: async (enabled: boolean) => {
          flag.enabled = enabled
          return { enabled }
        }
      }
      const openAutostart = vi.fn(async () => flag)
      await idleReady({ openAutostart })
      expect(openAutostart).toHaveBeenCalledWith(DATA_DIR)
      expect(hostOptions?.autostart?.()).toBe(flag)
      await flag.set(true)
      await vi.advanceTimersByTimeAsync(IDLE * 3)
      expect(idleStopped()).toBe(false)
      await flag.set(false)
      await vi.advanceTimersByTimeAsync(IDLE)
      expect(idleStopped()).toBe(true)
    })

    it('si no se puede leer el arranque con el sistema, sigue sin él', async () => {
      await idleReady({ openAutostart: () => Promise.reject(new Error('host.json roto')) })
      expect(hostOptions?.autostart?.()).toBeNull()
      expect(console.error).toHaveBeenCalledWith(
        '[host] No se pudo leer el arranque con el sistema; sigue sin él:',
        expect.any(Error)
      )
      await vi.advanceTimersByTimeAsync(IDLE)
      expect(idleStopped()).toBe(true)
    })

    it('una parada por otra causa quita el temporizador', async () => {
      const proc = await idleReady()
      await proc.stop(0, 'SIGINT')
      exit.mockClear()
      await vi.advanceTimersByTimeAsync(IDLE * 2)
      expect(idleStopped()).toBe(false)
      expect(exit).not.toHaveBeenCalled()
    })
  })
})

describe('idleShutdownMsFromEnv', () => {
  it('un entero positivo de milisegundos; lo demás, el valor por defecto (undefined)', () => {
    expect(idleShutdownMsFromEnv('1500')).toBe(1500)
    for (const value of [undefined, '', '  ', '0', '-5', '1.5', 'abc', '1e400']) {
      expect(idleShutdownMsFromEnv(value)).toBeUndefined()
    }
  })
})

// ── Con el anfitrión y el servidor de verdad (PTY falso) ─────────────────────────────────────────────────────

/** Visor mínimo: saluda y pide canales por el pipe. */
class PipeClient {
  readonly messages: HostMessage[] = []
  closed = false
  private nextId = 1
  private readonly decoder = new FrameDecoder({ maxBytes: HOST_FRAME_MAX_BYTES })

  private constructor(readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => this.decoder.push(chunk, (m) => this.messages.push(m as HostMessage)))
    socket.on('close', () => (this.closed = true))
    socket.on('error', () => undefined)
  }

  static async open(endpoint: string, token: string): Promise<PipeClient> {
    const socket = await new Promise<Socket>((resolve, reject) => {
      const s = connect({ path: endpoint })
      s.once('connect', () => resolve(s))
      s.once('error', reject)
    })
    const client = new PipeClient(socket)
    client.write({ t: 'hello', protocol: PROTOCOL, minProtocol: PROTOCOL, client: { kind: 'desktop', version: 'test' }, token })
    await vi.waitFor(() => expect(client.messages.some((m) => m.t === 'welcome')).toBe(true))
    return client
  }

  write(message: unknown): void {
    this.socket.write(encodeFrame(message, { maxBytes: HOST_FRAME_MAX_BYTES }))
  }

  async invoke(ch: string, args: unknown[]): Promise<Extract<HostMessage, { t: 'res' }>> {
    const id = this.nextId++
    this.write({ t: 'inv', id, ch, args })
    let res: Extract<HostMessage, { t: 'res' }> | undefined
    await vi.waitFor(() => {
      res = this.messages.find((m): m is Extract<HostMessage, { t: 'res' }> => m.t === 'res' && m.id === id)
      expect(res).toBeDefined()
    })
    return res as Extract<HostMessage, { t: 'res' }>
  }
}

describe('createHostProcess (anfitrión y pipe de verdad)', () => {
  let base: string
  let th: TestHost | null
  let local: LocalHostServer | null
  let client: PipeClient | null

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-hostproc-')))
    th = null
    local = null
    client = null
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
  })

  afterEach(async () => {
    client?.socket.destroy()
    await local?.close()
    await th?.host.shutdown()
    vi.restoreAllMocks()
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  it('`host:stop` responde y después para: lock fuera y el agente queda «de la última vez»', async () => {
    const userData = join(base, 'userdata')
    const exit = vi.fn<(code: number) => void>()
    const proc = createHostProcess(
      { userDataDir: userData, appVersion: '9.9.9', runtime: 'node', execPath: process.execPath },
      {
        createHost: (options) => {
          th = createTestHost(base, { canHoldRequests: options.canHoldRequests, requestStop: options.requestStop })
          return th.host
        },
        startLocalHostServer: async (options) => {
          local = await startLocalHostServer({ ...options, timings: { closeGraceMs: 200 } })
          return local
        },
        exit
      }
    )
    await proc.run()
    const testHost = th as unknown as TestHost
    const { id } = await launchAgent(testHost)
    expect(existsSync(join(userData, HOST_LOCK_FILE))).toBe(true)

    client = await PipeClient.open((local as unknown as LocalHostServer).endpoint, (await readLocalToken(userData)) ?? '')
    // Desde un visor que no es local no se puede.
    expect(await testHost.host.dispatch(HOST_LOCAL_INVOKE.hostStop, [], 'full')).toEqual({
      ok: false,
      error: SCOPE_DENIED_MESSAGE
    })

    const res = await client.invoke(HOST_LOCAL_INVOKE.hostStop, [])
    expect(res).toMatchObject({ t: 'res', ok: true })
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 10_000 })
    await vi.waitFor(() => expect(client?.closed).toBe(true))
    expect(existsSync(join(userData, HOST_LOCK_FILE))).toBe(false)
    const saved = JSON.parse(await fs.readFile(join(userData, 'orquesta.json'), 'utf8')) as {
      agents: { id: string; endedWithApp?: boolean }[]
    }
    expect(saved.agents.find((a) => a.id === id)).toMatchObject({ endedWithApp: true })
  })

  it('`machine:rename` (solo local): guarda el nombre, lo avisa a los visores locales y el saludo siguiente lo dice', async () => {
    const userData = join(base, 'userdata')
    const proc = createHostProcess(
      { userDataDir: userData, appVersion: '9.9.9', runtime: 'node', execPath: process.execPath },
      {
        createHost: (options) => {
          th = createTestHost(base, { canHoldRequests: options.canHoldRequests, renameMachine: options.renameMachine })
          return th.host
        },
        startLocalHostServer: async (options) => {
          local = await startLocalHostServer({ ...options, timings: { closeGraceMs: 200 } })
          return local
        },
        exit: vi.fn<(code: number) => void>()
      }
    )
    await proc.run()
    const server = local as unknown as LocalHostServer
    const token = (await readLocalToken(userData)) ?? ''
    client = await PipeClient.open(server.endpoint, token)
    const { machineId } = server.identity

    const res = await client.invoke(HOST_LOCAL_INVOKE.machineRename, ['Torre del salón'])
    expect(res).toMatchObject({ t: 'res', ok: true, value: { machineId, name: 'Torre del salón' } })
    // El aviso sale antes que la respuesta.
    const renamed = client.messages.findIndex((m) => m.t === 'ev' && m.ch === HOST_EVENT.machineRenamed)
    expect(renamed).toBeGreaterThanOrEqual(0)
    expect(renamed).toBeLessThan(client.messages.indexOf(res))
    expect(client.messages[renamed]).toMatchObject({ p: { machineId, name: 'Torre del salón' } })
    expect(JSON.parse(await fs.readFile(join(userData, HOST_CONFIG_FILE), 'utf8'))).toMatchObject({
      machineId,
      name: 'Torre del salón'
    })
    const again = await PipeClient.open(server.endpoint, token)
    expect(again.messages.find((m) => m.t === 'welcome')).toMatchObject({ machineName: 'Torre del salón' })
    again.socket.destroy()
    // Vacío no.
    expect(await client.invoke(HOST_LOCAL_INVOKE.machineRename, ['  '])).toMatchObject({ t: 'res', ok: false })
    await proc.stop(0, 'fin del test')
  })

  it('`machine:set-icon` (solo local): guarda el icono, lo avisa y el saludo siguiente lo dice; null lo restablece', async () => {
    const userData = join(base, 'userdata')
    const proc = createHostProcess(
      { userDataDir: userData, appVersion: '9.9.9', runtime: 'node', execPath: process.execPath },
      {
        createHost: (options) => {
          th = createTestHost(base, { canHoldRequests: options.canHoldRequests, setMachineIcon: options.setMachineIcon })
          return th.host
        },
        startLocalHostServer: async (options) => {
          local = await startLocalHostServer({ ...options, timings: { closeGraceMs: 200 } })
          return local
        },
        exit: vi.fn<(code: number) => void>()
      }
    )
    await proc.run()
    const server = local as unknown as LocalHostServer
    const token = (await readLocalToken(userData)) ?? ''
    client = await PipeClient.open(server.endpoint, token)
    const { machineId } = server.identity
    expect(client.messages.find((m) => m.t === 'welcome')).not.toHaveProperty('machineIcon')

    const res = await client.invoke(HOST_LOCAL_INVOKE.machineSetIcon, ['nas'])
    expect(res).toMatchObject({ t: 'res', ok: true, value: { machineId, icon: 'nas' } })
    // El aviso sale antes que la respuesta.
    const changed = client.messages.findIndex((m) => m.t === 'ev' && m.ch === HOST_EVENT.machineIconChanged)
    expect(changed).toBeGreaterThanOrEqual(0)
    expect(changed).toBeLessThan(client.messages.indexOf(res))
    expect(client.messages[changed]).toMatchObject({ p: { machineId, icon: 'nas' } })
    expect(JSON.parse(await fs.readFile(join(userData, HOST_CONFIG_FILE), 'utf8'))).toMatchObject({ machineId, icon: 'nas' })
    const again = await PipeClient.open(server.endpoint, token)
    expect(again.messages.find((m) => m.t === 'welcome')).toMatchObject({ machineIcon: 'nas' })
    again.socket.destroy()

    // Restablecer: fuera de host.json y del saludo.
    expect(await client.invoke(HOST_LOCAL_INVOKE.machineSetIcon, [null])).toMatchObject({
      t: 'res',
      ok: true,
      value: { machineId, icon: null }
    })
    expect(JSON.parse(await fs.readFile(join(userData, HOST_CONFIG_FILE), 'utf8'))).not.toHaveProperty('icon')
    const third = await PipeClient.open(server.endpoint, token)
    expect(third.messages.find((m) => m.t === 'welcome')).not.toHaveProperty('machineIcon')
    third.socket.destroy()
    // Uno que no existe, no.
    expect(await client.invoke(HOST_LOCAL_INVOKE.machineSetIcon, ['robot'])).toMatchObject({ t: 'res', ok: false })
    await proc.stop(0, 'fin del test')
  })

  it('`host:status` y `host:stop` con `forUpdate`: el siguiente anfitrión reanuda el agente vivo con `--resume`', async () => {
    const userData = join(base, 'userdata')
    const cleanups: (() => Promise<unknown>)[] = []
    /** Un proceso del anfitrión sobre la misma carpeta de datos (como tras actualizar). */
    const hostProcessOnce = () => {
      const state: { th: TestHost | null; local: LocalHostServer | null } = { th: null, local: null }
      const exit = vi.fn<(code: number) => void>()
      const proc = createHostProcess(
        { userDataDir: userData, appVersion: '9.9.9', runtime: 'node', execPath: process.execPath },
        {
          createHost: (options) => {
            const created = createTestHost(base, {
              canHoldRequests: options.canHoldRequests,
              requestStop: options.requestStop,
              buildId: options.buildId,
              processStatus: options.processStatus
            })
            state.th = created
            cleanups.push(() => created.host.shutdown())
            return created.host
          },
          startLocalHostServer: async (options) => {
            const server = await startLocalHostServer({ ...options, timings: { closeGraceMs: 200 } })
            state.local = server
            cleanups.push(() => server.close())
            return server
          },
          exit
        }
      )
      return { proc, exit, state }
    }
    const readStore = async () =>
      JSON.parse(await fs.readFile(join(userData, 'orquesta.json'), 'utf8')) as {
        resumeOnStart?: string[]
        agents: { id: string; endedWithApp?: boolean }[]
      }

    try {
      const first = hostProcessOnce()
      await first.proc.run()
      const firstHost = first.state.th as unknown as TestHost
      const firstServer = first.state.local as unknown as LocalHostServer
      const { id } = await launchAgent(firstHost)
      // Otro que el usuario cerró antes de actualizar: no se reanuda.
      const { id: otherId } = await launchAgent(firstHost)
      expect((await firstHost.host.dispatch(HOST_INVOKE.agentClose, [otherId], 'full')).ok).toBe(true)

      client = await PipeClient.open(firstServer.endpoint, (await readLocalToken(userData)) ?? '')
      const status = await client.invoke(HOST_LOCAL_INVOKE.hostStatus, [])
      expect(status).toMatchObject({
        t: 'res',
        ok: true,
        value: {
          pid: process.pid,
          version: '9.9.9',
          buildId: DEV_BUILD_ID,
          startedAt: firstServer.lock.startedAt,
          viewers: 1,
          liveWork: { agents: 1, servers: 0 }
        }
      })

      expect(await client.invoke(HOST_LOCAL_INVOKE.hostStop, [{ forUpdate: true }])).toMatchObject({ t: 'res', ok: true })
      await vi.waitFor(() => expect(first.exit).toHaveBeenCalledWith(0), { timeout: 10_000 })
      expect(existsSync(join(userData, HOST_LOCK_FILE))).toBe(false)
      const saved = await readStore()
      expect(saved.resumeOnStart).toEqual([id])
      expect(saved.agents.find((a) => a.id === id)).toMatchObject({ endedWithApp: true })

      // Vuelve (la versión nueva): al terminar `run()`, el agente ya está en marcha con `--resume` de su sesión.
      const next = hostProcessOnce()
      await next.proc.run()
      const nextHost = next.state.th as unknown as TestHost
      expect(nextHost.ptys).toHaveLength(1)
      const { options } = nextHost.ptys[0]
      const args = Array.isArray(options.args) ? options.args.join(' ') : options.args
      expect(args).toContain(`--resume ${id}`)
      expect(options).toMatchObject({ cols: RESUME_ON_START_COLS, rows: RESUME_ON_START_ROWS })
      expect(nextHost.host.agentInfo(id)?.runtime.status).toBe('running')
      expect(nextHost.host.agentInfo(id)?.record.endedWithApp).toBeUndefined()
      expect(nextHost.host.agentInfo(otherId)).toBeNull()
      await vi.waitFor(() => expect(readStore()).resolves.not.toHaveProperty('resumeOnStart'))
      await next.proc.stop(0, 'fin del test')
    } finally {
      for (const cleanup of cleanups.reverse()) await cleanup().catch(() => undefined)
    }
  })

  it('sin `requestStop` (la ventana con el anfitrión dentro), `host:stop` falla', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    th = createTestHost(base)
    await th.host.start()
    expect(await th.host.dispatch(HOST_LOCAL_INVOKE.hostStop, [], 'local')).toEqual({
      ok: false,
      error: HOST_STOP_UNAVAILABLE_MESSAGE
    })
  })
})
