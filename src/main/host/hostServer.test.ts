import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import { CAP_CONFIG_LEVELS, CAP_INSTALL_GROK, CAP_PROVIDER_SETTINGS, CAP_TURN_TIMELINE, CAP_INITIAL_PROMPT, CAP_BACKUP, CAP_ASSIST, CAP_DOCS, PROTOCOL } from '@shared/protocol'
import type { BufferMessage } from '@shared/protocol'
import type { AgentDataEvent, AgentInfo, HostInfo, SpacesState, TerminalSizeEvent } from '@shared/types'
import { DEFAULT_AGENT_OPTIONS } from '../agents/agentManager'
import { DEV_BUILD_ID } from '../buildInfo'
import { checkHostLock, HOST_CONFIG_FILE, readHostLock, readLocalToken, writeHostLock } from './hostLock'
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
import { agentOutput, createTestHost, FAKE_CLAUDE_VERSION, launchAgent, RawClient } from './testing'
import type { FakePty, TestHost } from './testing'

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
      // Sin rutas: solo id y versión.
      providers: [
        { id: 'claude', version: FAKE_CLAUDE_VERSION },
        { id: 'grok', version: null }
      ],
      scope: 'local',
      caps: [CAP_CONFIG_LEVELS, CAP_PROVIDER_SETTINGS, CAP_INSTALL_GROK, CAP_TURN_TIMELINE, CAP_INITIAL_PROMPT, CAP_BACKUP, CAP_ASSIST, CAP_DOCS]
    })
    expect(welcome.providers?.[0]).not.toHaveProperty('path')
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

  it('cambiar el nombre de la máquina: lo guarda en host.json y los saludos siguientes ya lo dicen', async () => {
    const server = await start()
    const { machineId } = server.identity
    expect(await server.rename('  Torre del salón ')).toEqual({ machineId, name: 'Torre del salón' })
    expect(server.identity.name).toBe('Torre del salón')
    const config = JSON.parse(readFileSync(join(th.userData, HOST_CONFIG_FILE), 'utf8')) as Record<string, unknown>
    expect(config).toMatchObject({ machineId, name: 'Torre del salón' })
    const c = await raw(server)
    expect(await c.hello(await token())).toMatchObject({ machineId, machineName: 'Torre del salón' })
    // Vacío no vale y no cambia nada.
    await expect(server.rename('  ')).rejects.toThrow('Escribe un nombre para este equipo.')
    expect(server.identity.name).toBe('Torre del salón')
  })

  it('cambiar el icono de la máquina: lo guarda en host.json y los saludos siguientes lo dicen; sin él, no va', async () => {
    const server = await start()
    const { machineId } = server.identity
    const first = await raw(server)
    expect(await first.hello(await token())).not.toHaveProperty('machineIcon')

    expect(await server.setIcon('nas')).toEqual({ machineId, icon: 'nas' })
    expect(server.identity.icon).toBe('nas')
    const config = JSON.parse(readFileSync(join(th.userData, HOST_CONFIG_FILE), 'utf8')) as Record<string, unknown>
    expect(config).toMatchObject({ machineId, icon: 'nas' })
    const c = await raw(server)
    expect(await c.hello(await token())).toMatchObject({ machineId, machineIcon: 'nas' })
    // Cambiar el nombre no se lo lleva (ni lo mete en la respuesta del nombre).
    expect(await server.rename('Torre')).toEqual({ machineId, name: 'Torre' })
    expect(server.identity.icon).toBe('nas')

    // Restablecer: fuera de host.json y del saludo.
    expect(await server.setIcon(null)).toEqual({ machineId, icon: null })
    expect(server.identity).not.toHaveProperty('icon')
    expect(JSON.parse(readFileSync(join(th.userData, HOST_CONFIG_FILE), 'utf8'))).not.toHaveProperty('icon')
    const after = await raw(server)
    expect(await after.hello(await token())).not.toHaveProperty('machineIcon')
    // Uno que no existe no cambia nada.
    await expect(server.setIcon('robot' as never)).rejects.toThrow('Ese icono no existe.')
    expect(server.identity).not.toHaveProperty('icon')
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
    expect(await c.next('buf')).toEqual({
      t: 'buf',
      kind: 'agent',
      id,
      data: 'dos tres ',
      seq: 3,
      epoch: expect.any(String),
      reset: false,
      size: { cols: 80, rows: 24, owner: 'none' }
    })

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
    // Más que el tope del buffer de un agente: lo anterior sale del buffer.
    const max = DEFAULT_AGENT_OPTIONS.bufferMaxChars
    const big = 'x'.repeat(max + 10)
    const seq = await output(pty, id, big)
    const c = await raw(server)
    await c.hello(await token())
    c.send({ t: 'sub', streams: [{ kind: 'agent', id, afterSeq: 1 }] })
    const buf = await c.next('buf')
    expect(buf).toMatchObject({ seq, reset: true })
    expect(buf.data).toBe(big.slice(-max))
  })

  it('tamaño del PTY: lo marca el último que redimensiona; cada visor suscrito sabe si es suyo, de otro o de nadie', async () => {
    const server = await start()
    const { id } = await launch()
    const sizes = (c: RawClient): TerminalSizeEvent[] => c.events<TerminalSizeEvent>(HOST_EVENT.agentSize)
    const subscribe = async (c: RawClient): Promise<BufferMessage> => {
      const from = c.messages.length
      c.send({ t: 'sub', streams: [{ kind: 'agent', id }] })
      return c.next('buf', from)
    }
    const a = await viewer(server)
    const b = await viewer(server)
    const outsider = await viewer(server) // sin suscribirse: no recibe tamaños
    expect((await subscribe(a)).size).toEqual({ cols: 80, rows: 24, owner: 'none' })
    await subscribe(b)

    a.send({ t: 'send', ch: HOST_SEND.agentResize, args: [id, 100, 30] })
    await vi.waitFor(() => expect(sizes(b)).toHaveLength(1))
    expect(sizes(a)).toEqual([{ id, cols: 100, rows: 30, owner: 'you' }])
    expect(sizes(b)).toEqual([{ id, cols: 100, rows: 30, owner: 'other' }])

    // Otro tamaño desde B: ahora es suyo. Al suscribirse, la foto ya lo trae.
    b.send({ t: 'send', ch: HOST_SEND.agentResize, args: [id, 70, 20] })
    await vi.waitFor(() => expect(sizes(a)).toHaveLength(2))
    expect(sizes(a)[1]).toEqual({ id, cols: 70, rows: 20, owner: 'other' })
    expect(sizes(b)[1]).toEqual({ id, cols: 70, rows: 20, owner: 'you' })
    expect((await subscribe(a)).size).toEqual({ cols: 70, rows: 20, owner: 'other' })
    expect((await subscribe(b)).size).toEqual({ cols: 70, rows: 20, owner: 'you' })

    // Un tamaño no válido no cambia nada.
    a.send({ t: 'send', ch: HOST_SEND.agentResize, args: [id, 0, 20] })
    await a.invoke(HOST_INVOKE.hostSettingsGet, [])
    expect(sizes(a)).toHaveLength(2)

    // Si se va el dueño, el tamaño se queda pero ya no es de nadie (sin avisar).
    b.socket.destroy()
    await vi.waitFor(() => expect(server.server.viewerCount).toBe(2))
    expect((await subscribe(a)).size).toEqual({ cols: 70, rows: 20, owner: 'none' })
    expect(sizes(a)).toHaveLength(2)
    expect(sizes(outsider)).toEqual([])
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
    // 40 × 20 KB: llena de sobra la cola (64 KB) y cabe en el buffer del agente.
    const chunk = (i: number): string => `${String(i).padStart(4, '0')}${'y'.repeat(20 * 1024)}`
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

describe('hostServer: relé de Assist', () => {
  async function relayViewer(server: LocalHostServer, reply: (m: { id: number; op: string }) => unknown): Promise<RawClient> {
    const c = await raw(server)
    c.send({ t: 'hello', protocol: PROTOCOL, minProtocol: PROTOCOL, client: { kind: 'desktop', version: 'test' }, token: await token(), caps: ['relay'] })
    await c.next('welcome')
    const seen = new Set<number>()
    const timer = setInterval(() => {
      for (const m of c.messages) {
        if (m.t !== 'relay' || seen.has(m.id)) continue
        seen.add(m.id)
        const r = reply(m)
        if (r !== null) c.send({ t: 'relay-reply', id: m.id, ...(r as object) })
      }
    }, 10)
    c.socket.on('close', () => clearInterval(timer))
    return c
  }

  it('sin un visor que anuncie el relé, no se llega', async () => {
    const server = await start()
    await viewer(server)
    await expect(server.server.relay('p1', 'list', {}, 500)).rejects.toThrow(/No se llega/)
  })

  it('el visor con la capacidad contesta; si no llega a esa máquina, prueba el siguiente', async () => {
    const server = await start()
    const first = await relayViewer(server, () => ({ ok: false, unreachable: true }))
    await relayViewer(server, (m) => ({ ok: true, value: { op: m.op } }))
    await expect(server.server.relay('p1', 'send', { x: 1 }, 2000)).resolves.toEqual({ op: 'send' })
    expect(first.messages.some((m) => m.t === 'relay' && m.machineId === 'p1')).toBe(true)
  })

  it('un error del visor se devuelve; sin respuesta a tiempo, se corta', async () => {
    const server = await start()
    const c = await relayViewer(server, (m) => (m.op === 'new' ? { ok: false, error: 'No encuentro el repo' } : null))
    await expect(server.server.relay('p1', 'new', {}, 2000)).rejects.toThrow('No encuentro el repo')
    await expect(server.server.relay('p1', 'send', {}, 300)).rejects.toThrow(/a tiempo/)
    // Una respuesta de otro visor con ese id no vale.
    const other = await viewer(server)
    const pending = server.server.relay('p1', 'read', {}, 500)
    await vi.waitFor(() => expect(c.messages.filter((m) => m.t === 'relay').length).toBe(3))
    const id = (c.messages.filter((m) => m.t === 'relay').at(-1) as { id: number }).id
    other.send({ t: 'relay-reply', id, ok: true, value: 'falso' })
    await expect(pending).rejects.toThrow(/a tiempo/)
  })
})
