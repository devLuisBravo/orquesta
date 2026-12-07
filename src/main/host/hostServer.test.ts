import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import type { IpcResult } from '@shared/ipc'
import { PROTOCOL } from '@shared/protocol'
import type { BufferMessage, HostMessage, WelcomeMessage } from '@shared/protocol'
import type { AgentDataEvent, AgentInfo, HostInfo, SpacesState } from '@shared/types'
import { DEV_BUILD_ID } from '../buildInfo'
import { encodeFrame, FrameDecoder, HOST_FRAME_MAX_BYTES } from '../net/framing'
import { checkHostLock, readHostLock, readLocalToken, writeHostLock } from './hostLock'
import {
  BAD_TOKEN_MESSAGE,
  HELLO_MISSING_MESSAGE,
  INVALID_MESSAGE,
  PAIR_UNAVAILABLE_MESSAGE,
  startLocalHostServer,
  tokensMatch
} from './hostServer'
import type { HostServerTimings, LocalHostServer } from './hostServer'
import { localEndpoint } from './localEndpoint'
import { agentOutput, createTestHost, FAKE_CLAUDE_VERSION, launchAgent } from './testing'
import type { FakePty, TestHost } from './testing'

/**
 * Cliente del protocolo a mano (el visor de verdad, `client/machineConnection.ts`, tiene sus propios tests): guarda
 * todo lo que llega y permite mandar lo que un visor normal no mandaría.
 */
class RawClient {
  readonly messages: HostMessage[] = []
  closed = false
  /** Contestar a los `ping` (como un visor normal). */
  autoPong = true
  private nextId = 1
  private readonly decoder = new FrameDecoder({ maxBytes: HOST_FRAME_MAX_BYTES })

  constructor(readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) =>
      this.decoder.push(chunk, (m) => {
        const message = m as HostMessage
        this.messages.push(message)
        if (message.t === 'ping' && this.autoPong) this.send({ t: 'pong' })
      })
    )
    socket.on('close', () => (this.closed = true))
    socket.on('error', () => undefined)
  }

  static connect(endpoint: string): Promise<RawClient> {
    return new Promise((resolve, reject) => {
      const socket = connect({ path: endpoint })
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

const FAST: Partial<HostServerTimings> = { helloTimeoutMs: 2000, closeGraceMs: 200 }

let base: string
let th: TestHost
let servers: LocalHostServer[]
let raws: RawClient[]

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-server-')))
  th = createTestHost(base)
  servers = []
  raws = []
})

afterEach(async () => {
  for (const raw of raws) raw.socket.destroy()
  await Promise.all(servers.map((s) => s.close()))
  await th.host.shutdown()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

async function start(timings: Partial<HostServerTimings> = FAST): Promise<LocalHostServer> {
  await th.host.start()
  const server = await startLocalHostServer({ host: th.host, userDataDir: th.userData, hostVersion: '9.9.9', timings })
  servers.push(server)
  return server
}

async function raw(server: LocalHostServer): Promise<RawClient> {
  const client = await RawClient.connect(server.endpoint)
  raws.push(client)
  return client
}

async function token(): Promise<string> {
  const value = await readLocalToken(th.userData)
  if (!value) throw new Error('Falta el token local')
  return value
}

/** Visor conectado y con el saludo aceptado. */
async function viewer(server: LocalHostServer): Promise<RawClient> {
  const c = await raw(server)
  await c.hello(await token())
  return c
}

const launch = (): Promise<{ id: string; pty: FakePty }> => launchAgent(th)
const output = (pty: FakePty, id: string, data: string): Promise<number> => agentOutput(th, pty, id, data)

/** Lo que un visor ha recibido de una terminal (`buf` y `ev`), en orden. */
function streamOf(c: RawClient, id: string): (BufferMessage | AgentDataEvent)[] {
  return c.messages.flatMap((m) => {
    if (m.t === 'buf' && m.id === id) return [m]
    if (m.t === 'ev' && m.ch === HOST_EVENT.agentData && (m.p as AgentDataEvent).id === id) return [m.p as AgentDataEvent]
    return []
  })
}

describe('hostServer: saludo', () => {
  it('con el token local: welcome con la máquina, ámbito local y versiones; lock escrito y visores contados', async () => {
    const server = await start()
    const lock = await readHostLock(th.userData)
    expect(lock).toMatchObject({
      pid: process.pid,
      version: '9.9.9',
      buildId: DEV_BUILD_ID,
      protocol: PROTOCOL,
      endpoint: server.endpoint,
      tcp: null
    })
    expect(lock?.machineId).toBe(server.identity.machineId)
    expect(lock?.stopping).toBeUndefined()

    const c = await raw(server)
    const before = Date.now()
    const welcome = await c.hello(await token())
    expect(welcome).toMatchObject({
      t: 'welcome',
      protocol: PROTOCOL,
      machineId: server.identity.machineId,
      machineName: server.identity.name,
      hostVersion: '9.9.9',
      buildId: DEV_BUILD_ID,
      claudeVersion: FAKE_CLAUDE_VERSION,
      scope: 'local',
      caps: []
    })
    expect(welcome.now).toBeGreaterThanOrEqual(before - 1000)
    expect(server.server.viewerCount).toBe(1)
    c.socket.destroy()
    await vi.waitFor(() => expect(server.server.viewerCount).toBe(0))
  })

  it('token malo, protocolo incompatible, emparejar, otro mensaje o nada: fail y cierre', async () => {
    const server = await start({ ...FAST, helloTimeoutMs: 300 })

    const bad = await raw(server)
    bad.send({ t: 'hello', protocol: PROTOCOL, minProtocol: PROTOCOL, client: { kind: 'desktop', version: 'x' }, token: 'f'.repeat(64) })
    expect(await bad.next('fail')).toEqual({ t: 'fail', code: 'auth', message: BAD_TOKEN_MESSAGE })
    await vi.waitFor(() => expect(bad.closed).toBe(true))

    // Un visor de un protocolo futuro (aunque el resto del saludo sea distinto) recibe «incompatible».
    const future = await raw(server)
    future.send({ t: 'hello', protocol: PROTOCOL + 5, minProtocol: PROTOCOL + 1, otraCosa: true })
    expect(await future.next('fail')).toMatchObject({ code: 'incompatible' })
    await vi.waitFor(() => expect(future.closed).toBe(true))

    const pair = await raw(server)
    pair.send({ t: 'pair', protocol: PROTOCOL, minProtocol: PROTOCOL, code: 'ABC123', deviceId: 'd', deviceName: 'móvil', kind: 'desktop' })
    expect(await pair.next('fail')).toEqual({ t: 'fail', code: 'pair', message: PAIR_UNAVAILABLE_MESSAGE })

    const rude = await raw(server)
    rude.send({ t: 'inv', id: 1, ch: HOST_INVOKE.spacesList, args: [] })
    expect(await rude.next('fail')).toEqual({ t: 'fail', code: 'auth', message: HELLO_MISSING_MESSAGE })
    expect(rude.of('res')).toEqual([])

    const silent = await raw(server)
    expect(await silent.next('fail')).toEqual({ t: 'fail', code: 'auth', message: HELLO_MISSING_MESSAGE })
    await vi.waitFor(() => expect(silent.closed).toBe(true))
    expect(server.server.viewerCount).toBe(0)
  })

  it('compara tokens en tiempo constante, también con longitudes distintas', () => {
    expect(tokensMatch('a'.repeat(64), 'a'.repeat(64))).toBe(true)
    expect(tokensMatch('a'.repeat(64), 'a'.repeat(63))).toBe(false)
    expect(tokensMatch('', 'a')).toBe(false)
  })
})

describe('hostServer: canales', () => {
  it('invoke de ida y vuelta contra el anfitrión real (ámbito local), send y mensajes no válidos', async () => {
    const server = await start()
    const c = await raw(server)
    expect((await c.hello(await token())).scope).toBe('local')

    const info = await c.invoke<HostInfo>(HOST_INVOKE.hostInfo, [])
    expect(info).toEqual({ ok: true, value: expect.objectContaining({ appVersion: '9.9.9', claudeVersion: FAKE_CLAUDE_VERSION }) })
    const space = await c.invoke(HOST_LOCAL_INVOKE.spacesAddPath, [th.spaceDir])
    expect(space.ok).toBe(true)
    const list = await c.invoke<SpacesState>(HOST_INVOKE.spacesList, [])
    expect(list.ok && list.value.spaces.map((s) => s.path)).toEqual([th.spaceDir])
    expect(await c.invoke('agents:launch-everything', [])).toEqual({ ok: false, error: 'Canal desconocido' })
    const invalid = await c.invoke(HOST_INVOKE.agentClose, ['no-es-un-id'])
    expect(invalid.ok === false && invalid.error).toMatch(/^Datos no válidos/)

    // Varias peticiones a la vez: cada respuesta vuelve con su id.
    const many = await Promise.all([1, 2, 3].map(() => c.invoke(HOST_INVOKE.hostSettingsGet, [])))
    expect(many.every((r) => r.ok)).toBe(true)

    const { id, pty } = await launch()
    c.send({ t: 'send', ch: HOST_SEND.agentWrite, args: [id, 'escrito por el pipe'] })
    await vi.waitFor(() => expect(pty.written).toContain('escrito por el pipe'))

    // Un `inv` mal formado recibe error (no se queda colgado); otro mensaje raro se ignora.
    const r = await viewer(server)
    r.send({ t: 'inv', id: 77, ch: '', args: 'no' })
    r.send({ t: 'otra-cosa' })
    r.send({ t: 'ping' })
    expect(await r.next('res')).toEqual({ t: 'res', id: 77, ok: false, error: INVALID_MESSAGE })
    await r.next('pong')
    expect(r.closed).toBe(false)
  })

  it('los eventos van a todos los visores; un visor roto no afecta a los demás', async () => {
    const server = await start()
    const a = await viewer(server)
    const b = await viewer(server)
    const broken = await viewer(server)
    expect(server.server.viewerCount).toBe(3)

    const updates = (c: RawClient): AgentInfo[] => c.events<AgentInfo>(HOST_EVENT.agentUpdate)
    const { id, pty } = await launch()
    await vi.waitFor(() => {
      for (const c of [a, b, broken]) expect(updates(c).some((i) => i.record.id === id)).toBe(true)
    })

    // Un marco roto cierra solo esa conexión.
    broken.socket.write(Buffer.from([0, 0, 0, 3, 0x7b, 0x7b, 0x7b]))
    await vi.waitFor(() => expect(broken.closed).toBe(true))
    await vi.waitFor(() => expect(server.server.viewerCount).toBe(2))

    const renamed = await a.invoke(HOST_INVOKE.agentRename, [id, 'Nuevo nombre'])
    expect(renamed.ok).toBe(true)
    await vi.waitFor(() => expect(updates(b).some((i) => i.record.title === 'Nuevo nombre')).toBe(true))

    // La salida de una terminal no llega a quien no se ha suscrito.
    await output(pty, id, 'nadie lo pidió')
    await a.invoke(HOST_INVOKE.hostSettingsGet, [])
    expect(a.events(HOST_EVENT.agentData)).toEqual([])
  })
})

describe('hostServer: terminales', () => {
  it('sub con afterSeq: primero lo que falta (también lo pendiente) y después en vivo, sin huecos ni duplicados', async () => {
    const server = await start()
    const { id, pty } = await launch()
    expect(await output(pty, id, 'uno ')).toBe(1)
    expect(await output(pty, id, 'dos ')).toBe(2)
    pty.emit('tres ') // aún sin agrupar: va dentro de la foto

    const c = await raw(server)
    await c.hello(await token())
    c.send({ t: 'sub', streams: [{ kind: 'agent', id, afterSeq: 1 }] })
    expect(await c.next('buf')).toEqual({ t: 'buf', kind: 'agent', id, data: 'dos tres ', seq: 3, epoch: expect.any(String), reset: false })

    const fresh = await raw(server)
    await fresh.hello(await token())
    fresh.send({ t: 'sub', streams: [{ kind: 'agent', id }] })
    expect(await fresh.next('buf')).toMatchObject({ data: 'uno dos tres ', seq: 3, reset: true })

    await output(pty, id, 'cuatro ')
    await output(pty, id, 'cinco')
    for (const viewer of [c, fresh]) {
      await vi.waitFor(() => expect(streamOf(viewer, id)).toHaveLength(3))
      const [, four, five] = streamOf(viewer, id) as [BufferMessage, AgentDataEvent, AgentDataEvent]
      expect([four.seq, four.data, five.seq, five.data]).toEqual([4, 'cuatro ', 5, 'cinco'])
    }

    // Volver a suscribirse sin darse de baja: otra foto y ningún evento repetido.
    pty.emit('seis')
    c.send({ t: 'sub', streams: [{ kind: 'agent', id, afterSeq: 5 }] })
    await vi.waitFor(() => expect(c.of('buf')).toHaveLength(2))
    expect(c.of('buf')[1]).toMatchObject({ data: 'seis', seq: 6, reset: false })
    await output(pty, id, 'siete')
    await vi.waitFor(() => expect(streamOf(c, id).at(-1)).toMatchObject({ seq: 7, data: 'siete' }))
    const liveSeqs = streamOf(c, id).filter((m): m is AgentDataEvent => !('t' in m)).map((e) => e.seq)
    expect(liveSeqs).toEqual([4, 5, 7])

    // Baja: no llega nada más.
    c.send({ t: 'unsub', streams: [{ kind: 'agent', id }] })
    await output(pty, id, 'ocho')
    await vi.waitFor(() => expect(streamOf(fresh, id).at(-1)).toMatchObject({ seq: 8 }))
    expect(streamOf(c, id).at(-1)).toMatchObject({ seq: 7 })
  })

  it('sub con el epoch de otro buffer: el buffer entero con reset, aunque el afterSeq cuadre', async () => {
    const server = await start()
    const { id, pty } = await launch()
    await output(pty, id, 'uno ')
    await output(pty, id, 'dos ')
    const probe = await raw(server)
    await probe.hello(await token())
    probe.send({ t: 'sub', streams: [{ kind: 'agent', id }] })
    const { epoch } = await probe.next('buf')
    expect(epoch).toEqual(expect.any(String))

    const c = await raw(server)
    await c.hello(await token())
    c.send({ t: 'sub', streams: [{ kind: 'agent', id, afterSeq: 1, epoch }] })
    expect(await c.next('buf')).toMatchObject({ data: 'dos ', seq: 2, epoch, reset: false })
    c.send({ t: 'sub', streams: [{ kind: 'agent', id, afterSeq: 1, epoch: 'de-otro-buffer' }] })
    await vi.waitFor(() => expect(c.of('buf')).toHaveLength(2))
    expect(c.of('buf')[1]).toMatchObject({ data: 'uno dos ', seq: 2, epoch, reset: true })
  })

  it('sub con un afterSeq más viejo que el buffer: el buffer entero con reset', async () => {
    const server = await start()
    const { id, pty } = await launch()
    await output(pty, id, 'principio ')
    // Más que el tope de 2 M caracteres: lo anterior sale del buffer.
    const big = 'x'.repeat(2 * 1024 * 1024 + 10)
    const seq = await output(pty, id, big)
    const c = await raw(server)
    await c.hello(await token())
    c.send({ t: 'sub', streams: [{ kind: 'agent', id, afterSeq: 1 }] })
    const buf = await c.next('buf')
    expect(buf).toMatchObject({ seq, reset: true })
    expect(buf.data).toBe(big.slice(-2 * 1024 * 1024))
  })

  it('un proceso auxiliar que no existe da un buffer vacío', async () => {
    const server = await start()
    const c = await raw(server)
    await c.hello(await token())
    c.send({ t: 'sub', streams: [{ kind: 'proc', id: 'aaaaaaaa-2222-4333-8444-555555555555' }] })
    expect(await c.next('buf')).toMatchObject({ kind: 'proc', data: '', seq: 0, reset: true })
  })

  it('contrapresión: con la cola llena se cortan los streams de ese visor y se manda resync; luego se recupera', async () => {
    const server = await start({ ...FAST, streamCutBytes: 64 * 1024 })
    const { id, pty } = await launch()
    const slow = await raw(server)
    await slow.hello(await token())
    const fast = await viewer(server)
    const fastData = (): string =>
      streamOf(fast, id)
        .map((m) => m.data)
        .join('')
    fast.send({ t: 'sub', streams: [{ kind: 'agent', id }] })
    slow.send({ t: 'sub', streams: [{ kind: 'agent', id }] })
    await slow.next('buf')
    await fast.next('buf')

    // El visor lento deja de leer; el anfitrión sigue escribiendo.
    slow.socket.pause()
    const chunk = (i: number): string => `${String(i).padStart(4, '0')}${'y'.repeat(32 * 1024)}`
    let all = ''
    for (let i = 0; i < 40; i++) {
      all += chunk(i)
      await output(pty, id, chunk(i))
    }
    slow.socket.resume()
    const resync = await slow.next('resync')
    expect(resync).toEqual({ t: 'resync', kind: 'agent', id })
    const resyncAt = slow.messages.indexOf(resync)
    const lastSeen = (streamOf(slow, id).filter((m): m is AgentDataEvent => !('t' in m)).at(-1)?.seq ?? 0) as number
    expect(lastSeen).toBeLessThan(40)
    // Nada de ese stream después del resync…
    await output(pty, id, 'tras el corte')
    all += 'tras el corte'
    expect(slow.messages.slice(resyncAt + 1).some((m) => m.t === 'ev' && m.ch === HOST_EVENT.agentData)).toBe(false)
    // …hasta que vuelve a suscribirse con su último seq: le llega justo lo que le faltaba.
    slow.send({ t: 'sub', streams: [{ kind: 'agent', id, afterSeq: lastSeen }] })
    const rest = await slow.next('buf', resyncAt)
    expect(rest.reset).toBe(false)
    const received = streamOf(slow, id)
      .slice(1)
      .map((m) => m.data)
      .join('')
    expect(received).toBe(all)
    // El visor que sí lee no se enteró de nada.
    await vi.waitFor(() => expect(fastData()).toBe(all))
    expect(fast.of('resync')).toEqual([])
    expect(server.server.viewerCount).toBe(2)
  })
})

describe('hostServer: vida de la conexión', () => {
  it('ping: el anfitrión manda ping y corta a quien no contesta; el cliente contesta y sigue', async () => {
    const server = await start({ ...FAST, pingIntervalMs: 40, pingTimeoutMs: 200 })
    const mute = await raw(server)
    mute.autoPong = false
    await mute.hello(await token())
    const alive = await viewer(server)
    await mute.next('ping')
    await vi.waitFor(() => expect(mute.closed).toBe(true), { timeout: 3000 })
    await new Promise((r) => setTimeout(r, 400))
    expect(alive.closed).toBe(false)
    expect(alive.of('ping').length).toBeGreaterThan(3)
    expect(server.server.viewerCount).toBe(1)
  })

  it('un segundo anfitrión con la misma carpeta de datos recibe EADDRINUSE; el lock viejo se sustituye', async () => {
    mkdirSync(th.userData, { recursive: true })
    await writeHostLock(th.userData, {
      pid: 2_000_000_000,
      version: '0.0.1',
      protocol: PROTOCOL,
      machineId: 'viejo',
      endpoint: localEndpoint(th.userData),
      tcp: null,
      startedAt: '2020-01-01T00:00:00.000Z'
    })
    expect(await checkHostLock(th.userData)).toMatchObject({ state: 'stale', reason: 'pid' })
    const first = await start()
    expect(await checkHostLock(th.userData)).toMatchObject({ state: 'live', lock: { pid: process.pid, version: '9.9.9' } })

    const other = createTestHost(join(base, 'otro'))
    try {
      await expect(
        startLocalHostServer({ host: other.host, userDataDir: th.userData, hostVersion: '9.9.9' })
      ).rejects.toMatchObject({ code: 'EADDRINUSE' })
    } finally {
      await other.host.shutdown()
    }
    // El primero sigue atendiendo.
    const c = await raw(first)
    expect((await c.hello(await token())).machineId).toBe(first.identity.machineId)

    await first.close()
    servers = servers.filter((s) => s !== first)
    // Cerrado pero aún guardando: el lock dice «parando» hasta que se suelta.
    expect(await checkHostLock(th.userData)).toMatchObject({ state: 'stopping', lock: { pid: process.pid, stopping: true } })
    await first.releaseLock()
    expect(await checkHostLock(th.userData)).toEqual({ state: 'none' })
  })

  it('al cerrar: lock «parando» antes de dejar de escuchar, conexiones cortadas; `releaseLock` lo borra si es suyo', async () => {
    const server = await start()
    const c = await viewer(server)
    await server.close()
    await vi.waitFor(() => expect(c.closed).toBe(true))
    expect(await readHostLock(th.userData)).toMatchObject({ pid: process.pid, stopping: true })
    await expect(RawClient.connect(server.endpoint)).rejects.toThrow()
    // Otro anfitrión escribió su lock mientras tanto: no se toca.
    await writeHostLock(th.userData, { ...server.lock, pid: process.pid + 1, stopping: undefined })
    await server.releaseLock()
    expect(await readHostLock(th.userData)).toMatchObject({ pid: process.pid + 1 })
  })

  it('`buildId` del lock y de `welcome` se pueden fijar; `startedAt` del lock también', async () => {
    await th.host.start()
    const server = await startLocalHostServer({
      host: th.host,
      userDataDir: th.userData,
      hostVersion: '9.9.9',
      buildId: 'compilacion-de-prueba',
      startedAt: '2026-12-07T09:00:00.000Z',
      timings: FAST
    })
    servers.push(server)
    expect(await readHostLock(th.userData)).toMatchObject({ buildId: 'compilacion-de-prueba', startedAt: '2026-12-07T09:00:00.000Z' })
    const c = await raw(server)
    expect((await c.hello(await token())).buildId).toBe('compilacion-de-prueba')
  })
})
