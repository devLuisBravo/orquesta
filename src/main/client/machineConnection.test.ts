import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE } from '@shared/ipc'
import type { BufferMessage } from '@shared/protocol'
import type { AgentDataEvent } from '@shared/types'
import { DEV_BUILD_ID } from '../buildInfo'
import type { HostEmit } from '../host/createHost'
import type { HostDispatch, HostSendDispatch } from '../host/dispatch'
import { readLocalToken } from '../host/hostLock'
import { BAD_TOKEN_MESSAGE, HostServer, localTokenAuthenticator, startLocalHostServer } from '../host/hostServer'
import type { HostServerTarget, HostServerTimings, LocalHostServer } from '../host/hostServer'
import { localEndpoint } from '../host/localEndpoint'
import { ReplayBuffer } from '../pty/replayBuffer'
import { agentOutput, createTestHost, launchAgent } from '../host/testing'
import type { TestHost } from '../host/testing'
import { CONNECTION_LOST_MESSAGE, MachineConnection, OFFLINE_MESSAGE, REQUEST_TOO_LARGE_MESSAGE } from './machineConnection'
import type { MachineConnectionOptions, MachineStatus } from './machineConnection'

const FAST_RECONNECT = { reconnectMinMs: 20, reconnectMaxMs: 100 }
const TOKEN = 'a'.repeat(64)

let base: string
let cleanups: (() => Promise<unknown> | unknown)[]

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-conn-')))
  cleanups = []
})

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

function connection(options: Partial<MachineConnectionOptions> & Pick<MachineConnectionOptions, 'endpoint' | 'token'>): MachineConnection {
  const c = new MachineConnection({ client: { kind: 'desktop', version: 'test' }, timings: FAST_RECONNECT, ...options })
  cleanups.push(() => c.close())
  return c
}

function statuses(c: MachineConnection): MachineStatus[] {
  const seen: MachineStatus[] = []
  c.onStatus((s) => seen.push(s))
  return seen
}

/** Anfitrión de mentira: guarda las peticiones sin responderlas. */
function fakeTarget() {
  const listeners = new Set<HostEmit>()
  const calls: string[] = []
  const target: HostServerTarget = {
    dispatch: ((channel: string) => {
      calls.push(channel)
      return new Promise(() => undefined)
    }) as HostDispatch,
    send: (() => undefined) as HostSendDispatch,
    onEmit: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    streamBuffer: () => ({ data: '', seq: 0, epoch: 'e', reset: true })
  }
  return { target, calls }
}

async function fakeServer(endpoint: string, target: HostServerTarget, timings?: Partial<HostServerTimings>): Promise<HostServer> {
  const server = new HostServer({
    host: target,
    identity: { machineId: '0b0c3f8a-2222-4333-8444-555555555555', name: 'torre' },
    authenticate: localTokenAuthenticator(TOKEN),
    describe: async () => ({ platform: 'win32', hostVersion: '9.9.9', claudeVersion: null }),
    timings
  })
  await server.listen(endpoint)
  cleanups.push(() => server.close())
  return server
}

describe('MachineConnection', () => {
  it('sin anfitrión: invoke responde con error, send no manda y sigue intentándolo con esperas que crecen', async () => {
    const endpoint = localEndpoint(join(base, 'nadie'))
    const c = connection({ endpoint, token: TOKEN, timings: { reconnectMinMs: 20, reconnectMaxMs: 2000 } })
    const seen = statuses(c)
    c.start()
    expect(await c.invoke(HOST_INVOKE.hostInfo, [])).toEqual({ ok: false, error: OFFLINE_MESSAGE })
    expect(c.send('agent:write', ['x', 'y'])).toBe(false)
    await new Promise((r) => setTimeout(r, 600))
    // Con 20 ms fijos serían ~30 intentos; con espera exponencial (10–20, 20–40, 40–80…) son unos 5.
    const attempts = seen.filter((s) => s === 'connecting').length
    expect(attempts).toBeGreaterThanOrEqual(3)
    expect(attempts).toBeLessThanOrEqual(8)
    expect(c.status === 'offline' || c.status === 'connecting').toBe(true)

    // En cuanto aparece, conecta.
    const { target } = fakeTarget()
    await fakeServer(endpoint, target)
    const welcome = await c.ready()
    expect(welcome).toMatchObject({ machineId: '0b0c3f8a-2222-4333-8444-555555555555', machineName: 'torre', scope: 'local' })
    // La compilación del anfitrión, para que el visor note uno de otro build con la misma versión.
    expect(welcome.buildId).toBe(DEV_BUILD_ID)
    expect(c.welcome?.buildId).toBe(DEV_BUILD_ID)
  })

  it('token malo: auth-failed, ready falla y no reintenta hasta reconnectNow', async () => {
    const endpoint = localEndpoint(join(base, 'auth'))
    const { target } = fakeTarget()
    const server = await fakeServer(endpoint, target)
    let token = 'b'.repeat(64)
    const c = connection({ endpoint, token: () => token })
    const seen = statuses(c)
    c.start()
    await expect(c.ready()).rejects.toThrow(BAD_TOKEN_MESSAGE)
    expect(c.status).toBe('auth-failed')
    expect(c.lastFailure).toEqual({ code: 'auth', message: BAD_TOKEN_MESSAGE })
    await new Promise((r) => setTimeout(r, 200))
    expect(seen.filter((s) => s === 'connecting')).toHaveLength(1)
    expect(server.viewerCount).toBe(0)

    token = TOKEN
    c.reconnectNow()
    await c.ready()
    expect(server.viewerCount).toBe(1)
  })

  it('al reconectar vuelve a suscribirse con afterSeq y epoch; un buffer nuevo con el mismo id da reset, no un delta', async () => {
    const endpoint = localEndpoint(join(base, 'epoch'))
    // El anfitrión de mentira tiene un buffer por id, como un agente que se quita y se reanuda con el mismo id.
    let buffer = new ReplayBuffer(1000, 'primero')
    const asked: { afterSeq?: number; epoch?: string }[] = []
    const { target } = fakeTarget()
    target.streamBuffer = (_kind, _id, afterSeq, epoch) => {
      asked.push({ afterSeq, epoch })
      return afterSeq === undefined ? { ...buffer.snapshot(), reset: true } : buffer.since(afterSeq, epoch)
    }
    const emit = (data: string): void => {
      const seq = buffer.append(data)
      listeners.forEach((l) => l(HOST_EVENT.agentData, { id: 'a1', data, seq }))
    }
    const listeners = new Set<HostEmit>()
    target.onEmit = (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    }
    emit('uno ')
    emit('dos ')
    const first = await fakeServer(endpoint, target)

    const c = connection({ endpoint, token: TOKEN })
    let screen = ''
    c.onBuffer((b) => {
      screen = (b.reset ? '' : screen) + b.data
    })
    c.onEvent((_ch, p) => {
      screen += (p as AgentDataEvent).data
    })
    const ref = { kind: 'agent', id: 'a1' } as const
    c.subscribe(ref)
    c.start()
    await vi.waitFor(() => expect(screen).toBe('uno dos '))
    expect(c.lastSeq(ref)).toBe(2)
    expect(c.lastEpoch(ref)).toBe('primero')
    emit('tres ')
    await vi.waitFor(() => expect(c.lastSeq(ref)).toBe(3))

    // Se cae la conexión y, mientras tanto, el agente se quita y se reanuda con el mismo id: buffer nuevo que ya
    // pasó el afterSeq viejo (3).
    await first.close()
    await vi.waitFor(() => expect(c.status).not.toBe('online'))
    buffer = new ReplayBuffer(1000, 'segundo')
    for (const part of ['A ', 'B ', 'C ', 'D ', 'E ']) buffer.append(part)
    await fakeServer(endpoint, target)
    await vi.waitFor(() => expect(c.status).toBe('online'))
    await vi.waitFor(() => expect(screen).toBe('A B C D E '))
    expect(asked.at(-1)).toEqual({ afterSeq: 3, epoch: 'primero' })
    expect(c.lastEpoch(ref)).toBe('segundo')
    expect(c.lastSeq(ref)).toBe(5)
  })

  it('subscribe con afterSeq y sin epoch se manda sin epoch (el anfitrión se fía del seq) y el primer buf trae el epoch', async () => {
    const endpoint = localEndpoint(join(base, 'sinepoch'))
    const asked: { afterSeq?: number; epoch?: string }[] = []
    const { target } = fakeTarget()
    target.streamBuffer = (_kind, _id, afterSeq, epoch) => {
      asked.push({ afterSeq, epoch })
      return { data: 'x', seq: 7, epoch: 'e7', reset: false }
    }
    await fakeServer(endpoint, target)
    const c = connection({ endpoint, token: TOKEN })
    const ref = { kind: 'proc', id: 'p1' } as const
    c.subscribe(ref, 4)
    expect(c.lastEpoch(ref)).toBeNull()
    c.start()
    await vi.waitFor(() => expect(c.lastEpoch(ref)).toBe('e7'))
    expect(asked).toEqual([{ afterSeq: 4, epoch: undefined }])
    expect(c.lastSeq(ref)).toBe(7)
  })

  it('una petición en vuelo falla si se cae la conexión; luego reconecta sola', async () => {
    const endpoint = localEndpoint(join(base, 'caida'))
    const { target, calls } = fakeTarget()
    const first = await fakeServer(endpoint, target)
    const c = connection({ endpoint, token: TOKEN })
    c.start()
    await c.ready()
    // Más de 1 MB hacia el anfitrión: ni se manda.
    expect(await c.invoke('agent:write', ['x'.repeat(1024 * 1024)])).toEqual({ ok: false, error: REQUEST_TOO_LARGE_MESSAGE })
    expect(c.send('agent:write', ['x'.repeat(1024 * 1024)])).toBe(false)
    expect(c.status).toBe('online')
    const pending = c.invoke(HOST_INVOKE.spacesList, [])
    await vi.waitFor(() => expect(calls).toEqual([HOST_INVOKE.spacesList]))
    await first.close()
    expect(await pending).toEqual({ ok: false, error: CONNECTION_LOST_MESSAGE })
    await vi.waitFor(() => expect(c.status === 'offline' || c.status === 'connecting').toBe(true))

    await fakeServer(endpoint, target)
    await vi.waitFor(() => expect(c.status).toBe('online'))
  })

  it('contesta a los ping del anfitrión; si el anfitrión calla, da la conexión por muerta y reconecta', async () => {
    const endpoint = localEndpoint(join(base, 'ping'))
    const { target } = fakeTarget()
    const pinging = await fakeServer(endpoint, target, { pingIntervalMs: 30, pingTimeoutMs: 120 })
    const c = connection({ endpoint, token: TOKEN, timings: { ...FAST_RECONNECT, idleTimeoutMs: 150 } })
    const seen = statuses(c)
    c.start()
    await c.ready()
    await new Promise((r) => setTimeout(r, 400))
    expect(c.status).toBe('online')
    expect(seen.filter((s) => s === 'online')).toHaveLength(1)
    expect(pinging.viewerCount).toBe(1)
    await pinging.close()
    await vi.waitFor(() => expect(c.status).not.toBe('online'))

    // Un anfitrión que no manda ping (ni nada): a los 150 ms el visor corta y vuelve a conectar.
    const silent = await fakeServer(endpoint, target, { pingIntervalMs: 60_000 })
    await vi.waitFor(() => expect(seen.filter((s) => s === 'online').length).toBeGreaterThanOrEqual(3), { timeout: 3000 })
    expect(silent.viewerCount).toBeLessThanOrEqual(1)
  })

  it('reconecta y vuelve a suscribirse desde el último seq: la terminal queda igual que en el anfitrión', async () => {
    const th: TestHost = createTestHost(join(base, 'real'))
    cleanups.push(() => th.host.shutdown())
    await th.host.start()
    const start = async (): Promise<LocalHostServer> => {
      const server = await startLocalHostServer({ host: th.host, userDataDir: th.userData, hostVersion: '9.9.9' })
      cleanups.push(() => server.close())
      return server
    }
    let server = await start()
    const { id, pty } = await launchAgent(th)
    await agentOutput(th, pty, id, 'hola ')

    const c = connection({
      endpoint: () => localEndpoint(th.userData),
      token: async () => (await readLocalToken(th.userData)) ?? ''
    })
    let screen = ''
    const buffers: BufferMessage[] = []
    c.onBuffer((b) => {
      buffers.push(b)
      screen = (b.reset ? '' : screen) + b.data
    })
    c.onEvent((ch, p) => {
      if (ch === HOST_EVENT.agentData && (p as AgentDataEvent).id === id) screen += (p as AgentDataEvent).data
    })
    c.subscribe({ kind: 'agent', id })
    c.start()
    await vi.waitFor(() => expect(screen).toBe('hola '))
    // Con el tamaño del PTY, que nadie ha marcado todavía.
    const size = { cols: 80, rows: 24, owner: 'none' }
    expect(buffers).toEqual([{ t: 'buf', kind: 'agent', id, data: 'hola ', seq: 1, epoch: expect.any(String), reset: true, size }])
    await agentOutput(th, pty, id, 'mundo')
    await vi.waitFor(() => expect(c.lastSeq({ kind: 'agent', id })).toBe(2))

    // Se cae el servidor (el anfitrión y el agente siguen) y el agente escribe mientras tanto.
    await server.close()
    await vi.waitFor(() => expect(c.status).not.toBe('online'))
    await agentOutput(th, pty, id, ' mientras')
    pty.emit(' y pendiente')

    server = await start()
    await vi.waitFor(() => expect(c.status).toBe('online'))
    await vi.waitFor(() => expect(screen).toBe('hola mundo mientras y pendiente'))
    expect(buffers[1]).toEqual({
      t: 'buf',
      kind: 'agent',
      id,
      data: ' mientras y pendiente',
      seq: 4,
      epoch: buffers[0]?.epoch,
      reset: false,
      size
    })

    await agentOutput(th, pty, id, ' y después')
    await vi.waitFor(() => expect(screen).toBe('hola mundo mientras y pendiente y después'))
    expect(c.lastSeq({ kind: 'agent', id })).toBe(5)
    const buffer = await c.invoke(HOST_INVOKE.agentBuffer, [id])
    expect(buffer.ok && buffer.value.data).toBe(screen)

    // Baja: deja de recibir.
    c.unsubscribe({ kind: 'agent', id })
    await agentOutput(th, pty, id, ' (no)')
    await c.invoke(HOST_INVOKE.hostSettingsGet, [])
    expect(screen).toBe('hola mundo mientras y pendiente y después')
    expect(server.server.viewerCount).toBe(1)
  })
})
