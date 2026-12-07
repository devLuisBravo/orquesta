import { existsSync, mkdtempSync, promises as fs, realpathSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_INVOKE, HOST_LOCAL_INVOKE } from '@shared/ipc'
import { PROTOCOL } from '@shared/protocol'
import type { HostMessage } from '@shared/protocol'
import { encodeFrame, FrameDecoder, HOST_FRAME_MAX_BYTES } from '../net/framing'
import type { Host, HostOptions } from './createHost'
import { SCOPE_DENIED_MESSAGE } from './dispatch'
import { HOST_STOP_UNAVAILABLE_MESSAGE } from './handlers'
import { HOST_LOCK_FILE, readLocalToken } from './hostLock'
import { createHostProcess, parseHostArgs } from './hostProcess'
import type { HostProcessDeps } from './hostProcess'
import { startLocalHostServer } from './hostServer'
import type { LocalHostServer, LocalHostServerOptions } from './hostServer'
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

  const fakeServer = (): LocalHostServer =>
    ({
      endpoint: 'pipe-de-prueba',
      lock: { pid: 1234 },
      close: vi.fn(async () => {
        calls.push('close')
      })
    }) as unknown as LocalHostServer

  function setup(overrides: Partial<HostProcessDeps> = {}, stopTimeoutMs?: number) {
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
      { userDataDir: DATA_DIR, appVersion: '1.2.3', runtime: 'electron-node', execPath: 'electron.exe', stopTimeoutMs },
      deps
    )
  }

  beforeEach(() => {
    calls = []
    hostOptions = null
    serverOptions = null
    startGate = deferred()
    listen = deferred<LocalHostServer>()
    exit = vi.fn<(code: number) => void>(() => {
      calls.push('exit')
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
      releaseHeldRequests: vi.fn()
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
    expect(serverOptions).toMatchObject({ userDataDir: DATA_DIR, hostVersion: '1.2.3' })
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

  it('parada: servidor local, `shutdown()` y salida, una sola vez y con el código más alto pedido', async () => {
    const proc = setup()
    const running = proc.run()
    listen.resolve(fakeServer())
    startGate.resolve()
    await running
    calls = []
    const first = proc.stop(0, 'SIGINT')
    const second = proc.stop(1, 'uncaughtException')
    expect(second).toBe(first)
    await first
    expect(calls).toEqual(['close', 'shutdown', 'exit'])
    expect(exit).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('`requestStop` (canal `host:stop`) para con 0', async () => {
    const proc = setup()
    const running = proc.run()
    listen.resolve(fakeServer())
    startGate.resolve()
    await running
    ;(hostOptions as HostOptions).requestStop?.()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(fakeHost.shutdown).toHaveBeenCalledTimes(1)
  })

  it('una parada mientras escucha cierra el servidor y no llega a `start()`', async () => {
    const proc = setup()
    const running = proc.run()
    const stopping = proc.stop(0, 'SIGTERM')
    listen.resolve(fakeServer())
    await running
    await stopping
    expect(calls).toEqual(['createHost', 'listen', 'close', 'exit'])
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
    expect(calls).toEqual(['createHost', 'listen', 'start', 'close', 'shutdown', 'exit'])
  })

  it('si la parada se atasca, sale igualmente con 1 al pasar el tope', async () => {
    fakeHost.shutdown = vi.fn(() => new Promise<void>(() => undefined))
    const proc = setup({}, 30)
    const running = proc.run()
    listen.resolve(fakeServer())
    startGate.resolve()
    await running
    void proc.stop(0, 'SIGINT')
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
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
