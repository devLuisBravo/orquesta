import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { directDial } from './dial'
import type { DialResult, TcpDial } from './dial'
import { MACHINE_TOKEN_UNREADABLE_MESSAGE, MachinesStore } from './machinesStore'
import { pairOverTcp } from './pairClient'
import { REMOTE_MISMATCH_MESSAGE, RemoteMachine, remoteAuthFailedMessage } from './remoteMachine'
import type { RemoteMachineOptions, RemoteMachineStatus } from './remoteMachine'
import { FakeCipher, startRemoteHost } from './testing'
import type { RemoteHost } from './testing'

const FAST = { reconnectMinMs: 20, reconnectMaxMs: 100, handshakeTimeoutMs: 2000 }

let base: string
let cipher: FakeCipher
let store: MachinesStore
let deviceId: string
let cleanups: (() => Promise<unknown> | unknown)[]

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-remote-')))
  cipher = new FakeCipher()
  store = await MachinesStore.open(join(base, 'visor'), { cipher })
  deviceId = randomUUID()
  cleanups = []
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.reverse()) await cleanup()
  await store.flush()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const hostData = (): string => join(base, 'remota')

async function remoteHost(options: { port?: number; machineId?: string } = {}): Promise<RemoteHost> {
  const host = await startRemoteHost({ userData: hostData(), ...options })
  let stopped = false
  const stop = host.stop
  host.stop = async () => {
    if (stopped) return
    stopped = true
    await stop()
  }
  cleanups.push(() => host.stop())
  return host
}

/** Empareja este visor con `host` y lo guarda como lo hará el asistente. Devuelve el `machineId`. */
async function pairAndStore(host: RemoteHost): Promise<string> {
  const paired = await pairOverTcp(`127.0.0.1:${host.port}`, host.createCode(), { deviceId, deviceName: 'Portátil', kind: 'desktop' })
  if (!paired.ok) throw new Error(paired.message)
  await store.add({
    machineId: paired.machineId,
    name: 'torre',
    address: paired.address.host,
    port: paired.address.port,
    deviceId: paired.deviceId,
    token: paired.token
  })
  return paired.machineId
}

function remoteMachine(machineId: string, overrides: Partial<RemoteMachineOptions> = {}): { remote: RemoteMachine; seen: RemoteMachineStatus[] } {
  const remote = new RemoteMachine({ store, machineId, client: { kind: 'desktop', version: 'test' }, timings: FAST, ...overrides })
  cleanups.push(() => remote.close())
  const seen: RemoteMachineStatus[] = []
  remote.onStatusChange((status) => seen.push(status))
  return { remote, seen }
}

async function until(remote: RemoteMachine, status: RemoteMachineStatus): Promise<void> {
  await vi.waitFor(() => expect(remote.status).toBe(status), { timeout: 10_000, interval: 10 })
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('RemoteMachine', () => {
  it('conecta por TCP con el token guardado: `online`, invoca y apunta cuándo se la vio; el registro no lleva el token', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    let clock = 1_000
    const { remote } = remoteMachine(machineId, { now: () => clock, seenRefreshMs: 30 })
    expect(remote.machineId).toBe(machineId)
    expect(remote.status).toBe('connecting')
    await until(remote, 'online')
    expect(remote.connection.welcome).toMatchObject({ machineId, scope: 'full', machineName: 'torre' })
    expect(await remote.connection.invoke('spaces:list', [])).toEqual({ ok: true, value: 'spaces:list' })
    expect(remote.message).toBeNull()

    // Conectada: «vista» es ahora, y se va apuntando en el store.
    expect(remote.lastSeenAt).toBe(1_000)
    expect(store.get(machineId)?.lastSeenAt).toBe(1_000)
    clock = 5_000
    expect(remote.lastSeenAt).toBe(5_000)
    await vi.waitFor(() => expect(store.get(machineId)?.lastSeenAt).toBe(5_000))

    expect(remote.record).toMatchObject({ machineId, name: 'torre', address: '127.0.0.1', port: host.port })
    expect(JSON.stringify(remote.record)).not.toMatch(/token/i)
  })

  it('si el anfitrión se reinicia: `offline` (los reintentos no parpadean a `connecting`) y vuelve sola; guarda cuándo se cayó', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    let clock = 1_000
    const { remote, seen } = remoteMachine(machineId, { now: () => clock })
    await until(remote, 'online')
    remote.connection.subscribe({ kind: 'agent', id: 'a1' })
    await vi.waitFor(() => expect(host.streams).toEqual(['agent:a1']))

    clock = 2_000
    const from = seen.length
    await host.stop()
    await until(remote, 'offline')
    expect(remote.lastSeenAt).toBe(2_000)
    expect(store.get(machineId)?.lastSeenAt).toBe(2_000)
    // Unos cuantos reintentos fallidos.
    await pause(300)
    expect(remote.status).toBe('offline')

    const again = await remoteHost({ port: host.port, machineId: host.machineId })
    await until(remote, 'online')
    expect(seen.slice(from)).toEqual(['offline', 'online'])
    // Y vuelve a seguir su terminal.
    await vi.waitFor(() => expect(again.streams).toEqual(['agent:a1']))
  })

  it('`mismatch` si en esa dirección responde otra máquina: no le manda nada más y deja de reintentar', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    const { remote } = remoteMachine(machineId)
    await until(remote, 'online')
    remote.connection.subscribe({ kind: 'agent', id: 'a1' })
    await vi.waitFor(() => expect(host.streams).toEqual(['agent:a1']))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    // Otra máquina en la misma dirección (con los mismos dispositivos: el token le vale).
    await host.stop()
    const other = await remoteHost({ port: host.port, machineId: randomUUID() })
    await until(remote, 'mismatch')
    expect(remote.message).toBe(REMOTE_MISMATCH_MESSAGE)
    expect(remote.message).toBe('Esta dirección ahora responde otra máquina. Quítala de la lista y vuelve a conectarla.')
    expect(remote.connection.status).toBe('idle')
    expect(other.welcomes).toBe(1)
    expect(other.streams).toEqual([])
    expect(other.calls).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('responde otra máquina'))

    await pause(300)
    expect(remote.status).toBe('mismatch')
    expect(other.welcomes).toBe(1)
    expect((await remote.connection.invoke('spaces:list', [])).ok).toBe(false)

    // «Reconectar» lo vuelve a intentar (y vuelve a ver que es otra).
    remote.reconnect()
    await vi.waitFor(() => expect(other.welcomes).toBe(2))
    await until(remote, 'mismatch')
    expect(other.calls).toEqual([])
  })

  it('`auth-failed` al revocar este dispositivo, sin reintentar; al volver a emparejar y reconectar, `online`', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    const { remote } = remoteMachine(machineId)
    await until(remote, 'online')

    await host.network.revokeDevice(deviceId)
    await until(remote, 'auth-failed')
    expect(remote.message).toBe(remoteAuthFailedMessage('torre'))
    await pause(200)
    expect(remote.status).toBe('auth-failed')
    expect(host.welcomes).toBe(1)

    const again = await pairOverTcp(`127.0.0.1:${host.port}`, host.createCode(), { deviceId, deviceName: 'Portátil', kind: 'desktop' })
    if (!again.ok) throw new Error(again.message)
    await store.setToken(machineId, again.token)
    remote.reconnect()
    expect(remote.status).toBe('connecting')
    await until(remote, 'online')
    expect(remote.message).toBeNull()
  })

  it('«Desconectar»: no reintenta y se guarda (sigue desconectada al volver a abrir); «Reconectar» vuelve', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    const first = remoteMachine(machineId)
    await until(first.remote, 'online')

    await first.remote.disconnect()
    expect(first.remote.status).toBe('disconnected')
    expect(first.seen).toEqual(['online', 'disconnected'])
    expect(store.get(machineId)?.disconnectedAt).not.toBeNull()
    expect(first.remote.lastSeenAt).not.toBeNull()
    await vi.waitFor(() => expect(host.server.viewerCount).toBe(0))
    await pause(200)
    expect(first.remote.status).toBe('disconnected')
    expect(host.welcomes).toBe(1)
    await first.remote.close()

    // Como al abrir otra vez el visor: ni lo intenta.
    const second = remoteMachine(machineId)
    expect(second.remote.status).toBe('disconnected')
    await pause(200)
    expect(host.welcomes).toBe(1)

    second.remote.reconnect()
    expect(second.remote.status).toBe('connecting')
    await until(second.remote, 'online')
    await vi.waitFor(() => expect(store.get(machineId)?.disconnectedAt).toBeNull())
  })

  it('token guardado que no se puede leer: `auth-failed` con su texto, sin conectar ni reintentar', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    cipher.broken = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { remote } = remoteMachine(machineId)
    await until(remote, 'auth-failed')
    expect(remote.message).toBe(MACHINE_TOKEN_UNREADABLE_MESSAGE)
    await pause(200)
    expect(remote.status).toBe('auth-failed')
    expect(host.welcomes).toBe(0)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unreadable'))
    for (const call of warn.mock.calls) expect(JSON.stringify(call)).not.toMatch(/fake:/)
  })

  it('si la quitan del store sin cerrarla, deja de reintentar', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    const { remote } = remoteMachine(machineId)
    await until(remote, 'online')
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await host.stop()
    await until(remote, 'offline')
    await store.remove(machineId)
    await until(remote, 'auth-failed')
    expect(remote.message).toBe('Esa máquina ya no está en la lista.')
    expect(remote.connection.status).toBe('idle')
    // El último registro conocido sigue sirviendo para enseñarla.
    expect(remote.record.name).toBe('torre')
  })

  it('close(): `disconnected`, suelta a los oyentes y corta; sin la máquina en el store, no se crea', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    const { remote, seen } = remoteMachine(machineId)
    await until(remote, 'online')
    await remote.close()
    expect(remote.status).toBe('disconnected')
    expect(seen).toEqual(['online', 'disconnected'])
    expect(remote.connection.status).toBe('closed')
    await vi.waitFor(() => expect(host.server.viewerCount).toBe(0))
    remote.reconnect()
    expect(remote.status).toBe('disconnected')

    expect(() => new RemoteMachine({ store, machineId: 'no-existe', client: { kind: 'desktop', version: 'test' } })).toThrow()
  })
})

describe('RemoteMachine: marcado con alternativas (`dial`)', () => {
  const V6 = 'fd7a:115c:a1e0::7'
  const BLOCKED =
    'Este equipo bloquea la conexión a Tailscale. Suele ser una VPN como Cloudflare WARP; también se ha probado la IPv6.'

  /** Lo que da `dial` si la guardada la bloquea este equipo y la IPv6 tampoco llega. */
  const blockedResult = (host: string, v6Code = 'ECONNREFUSED'): DialResult => ({
    ok: false,
    aborted: false,
    blocked: true,
    tried: [host, V6],
    failures: [
      { host, code: 'EACCES' },
      { host: V6, code: v6Code }
    ]
  })

  it('bloqueada por este equipo: `offline` con el aviso; cuando conecta por la IPv6, `online` sin aviso y con esa dirección para los servidores', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let blocked = true
    const asked: string[] = []
    const dial: TcpDial = async (target, signal) => {
      asked.push(target.host)
      if (blocked) return blockedResult(target.host)
      // La «IPv6» llega al anfitrión de pruebas.
      const result = await directDial(target, signal)
      return result.ok ? { ...result, host: V6 } : result
    }
    const { remote } = remoteMachine(machineId, { dial })
    await until(remote, 'offline')
    expect(remote.message).toBe(BLOCKED)
    expect(remote.reachableAddress).toBe('127.0.0.1')

    blocked = false
    await until(remote, 'online')
    expect(remote.message).toBeNull()
    expect(remote.reachableAddress).toBe(V6)
    // Se marca siempre la guardada (la memoria y las alternativas son cosa de `dial`), y la guardada no cambia.
    expect(new Set(asked)).toEqual(new Set(['127.0.0.1']))
    expect(remote.record.address).toBe('127.0.0.1')
  })

  it('si deja de ser un bloqueo sin salir de `offline`, quita el aviso y lo dice (`onInfoChange`)', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let code = 'EACCES'
    const dial: TcpDial = async (target) =>
      code === 'EACCES'
        ? blockedResult(target.host)
        : { ok: false, aborted: false, blocked: false, tried: [target.host], failures: [{ host: target.host, code }] }
    const { remote } = remoteMachine(machineId, { dial })
    const changes = vi.fn()
    remote.onInfoChange(changes)
    await until(remote, 'offline')
    expect(remote.message).toBe(BLOCKED)

    code = 'ECONNREFUSED'
    await vi.waitFor(() => expect(remote.message).toBeNull())
    expect(remote.status).toBe('offline')
    expect(changes).toHaveBeenCalled()
  })

  it('al desconectar mientras marca, aborta el marcado y no conecta', async () => {
    const host = await remoteHost()
    const machineId = await pairAndStore(host)
    let aborted = false
    let started = (): void => undefined
    const dialing = new Promise<void>((resolve) => (started = resolve))
    const dial: TcpDial = (_target, signal) =>
      new Promise((resolve) => {
        started()
        signal.addEventListener('abort', () => {
          aborted = true
          resolve({ ok: false, aborted: true, blocked: false, tried: [], failures: [] })
        })
      })
    const { remote } = remoteMachine(machineId, { dial })
    expect(remote.status).toBe('connecting')
    await dialing
    await remote.disconnect()
    expect(aborted).toBe(true)
    expect(remote.status).toBe('disconnected')
    expect(remote.connection.status).toBe('idle')
    await pause(100)
    expect(host.server.viewerCount).toBe(0)
  })
})
