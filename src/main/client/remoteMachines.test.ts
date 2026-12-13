import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { connect as netConnect } from 'node:net'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE } from '@shared/ipc'
import type { HostEventChannel, IpcResult } from '@shared/ipc'
import type { MachineIconId, MachineInfo, MachineLinkStatus, TailscaleStatus } from '@shared/types'
import { createMachineDialer } from './dial'
import type { DialConnect, MachineDialer } from './dial'
import type { MachineStatus, WelcomeInfo } from './machineConnection'
import { localRoutedMachine, MachineRouter } from './machineRouter'
import type { RoutedConnection } from './machineRouter'
import { MACHINES_FILE, MachinesStore, TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE } from './machinesStore'
import { PAIR_BAD_CODE_MESSAGE, PAIR_CODE_LENGTH_MESSAGE } from './pairClient'
import type { PairFunction } from './remoteMachines'
import {
  LOCAL_HIDDEN_SPACES_MESSAGE,
  LOCAL_MACHINE_ACTION_MESSAGE,
  LOCAL_MACHINE_ICON_MESSAGE,
  machinePeers,
  PAIR_SELF_MESSAGE,
  RemoteMachines
} from './remoteMachines'
import { REMOTE_MISMATCH_MESSAGE } from './remoteMachine'
import { FakeCipher, startRemoteHost } from './testing'
import type { RemoteHost } from './testing'

const LOCAL = '11111111-1111-4111-8111-111111111111'
const FAST = { reconnectMinMs: 20, reconnectMaxMs: 100, handshakeTimeoutMs: 2000 }

/** La conexión local de mentira (solo para que el router tenga «este equipo»). */
class LocalConnection implements RoutedConnection {
  status: MachineStatus = 'online'
  welcome: WelcomeInfo = {
    protocol: 1,
    machineId: LOCAL,
    machineName: 'Portátil',
    platform: 'win32',
    hostVersion: '1.0.0',
    claudeVersion: null,
    now: 0,
    scope: 'local',
    caps: []
  }
  async invoke(): Promise<IpcResult<unknown>> {
    return { ok: true, value: null }
  }
  send(): boolean {
    return true
  }
  subscribe(): void {}
  unsubscribe(): void {}
  onEvent(_listener: (channel: HostEventChannel, payload: unknown) => void): () => void {
    return () => undefined
  }
  onBuffer(): () => void {
    return () => undefined
  }
  onStatus(): () => void {
    return () => undefined
  }
  async close(): Promise<void> {}
}

let base: string
let cipher: FakeCipher
let store: MachinesStore
let router: MachineRouter
let lists: MachineInfo[][]
let localDispatch: ReturnType<typeof vi.fn>
let cleanups: (() => Promise<unknown> | unknown)[]
let deviceId: string

const tailscaleStatus = (): TailscaleStatus => ({
  backendState: 'Running',
  self: { hostName: 'portatil', dnsName: 'portatil.prueba.ts.net', tailscaleIPs: ['100.64.0.1'], os: 'windows', online: true },
  peers: [
    {
      id: 'n1',
      hostName: 'torre',
      dnsName: 'torre.prueba.ts.net.',
      tailscaleIPs: ['100.64.0.2', 'fd7a:115c:a1e0::2'],
      os: 'windows',
      online: true,
      userLogin: 'ana@example.com'
    }
  ],
  magicDnsSuffix: 'prueba.ts.net',
  tailnetName: 'prueba'
})

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-remotes-')))
  cipher = new FakeCipher()
  store = await MachinesStore.open(join(base, 'visor'), { cipher })
  lists = []
  router = new MachineRouter({ emitEvent: () => undefined, emitMachines: (machines) => lists.push(machines) })
  router.add(localRoutedMachine(new LocalConnection(), { machineId: LOCAL, fallbackName: 'Portátil', collapsed: () => store.localCollapsed() }))
  localDispatch = vi.fn(async (channel: string): Promise<IpcResult<unknown>> => {
    if (channel === HOST_INVOKE.tailscaleStatus) return { ok: true, value: { kind: 'running', status: tailscaleStatus() } }
    return { ok: true, value: [] }
  })
  deviceId = randomUUID()
  cleanups = []
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.reverse()) await cleanup()
  router.dispose()
  await store.flush()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

function remotes(overrides: { pair?: PairFunction; dialer?: MachineDialer } = {}): RemoteMachines {
  const machines = new RemoteMachines({
    store,
    router,
    client: { kind: 'desktop', version: 'test' },
    deviceId: () => deviceId,
    deviceName: () => 'Portátil',
    localHost: () => ({ dispatch: localDispatch as never }),
    timings: FAST,
    ...overrides
  })
  cleanups.push(() => machines.close())
  machines.start()
  return machines
}

async function remoteHost(
  name = 'torre',
  userData = join(base, 'remota'),
  icon?: MachineIconId
): Promise<RemoteHost> {
  const host = await startRemoteHost({ userData, name, ...(icon ? { icon } : {}) })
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

async function until(machineId: string, status: MachineLinkStatus): Promise<void> {
  await vi.waitFor(() => expect(router.info(machineId)?.status).toBe(status), { timeout: 10_000, interval: 10 })
}

describe('RemoteMachines: emparejar', () => {
  it('empareja, guarda (token cifrado), la pone en la lista y conecta; toma el nombre de su welcome', async () => {
    const host = await remoteHost('torre')
    const machines = remotes()
    const info = await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())

    expect(info).toMatchObject({ machineId: host.machineId, isLocal: false, remote: { address: `127.0.0.1:${host.port}`, deviceId } })
    expect(JSON.stringify(info)).not.toMatch(/token/i)
    await until(host.machineId, 'online')
    // El nombre: la dirección hasta el primer welcome; luego, el de la máquina.
    await vi.waitFor(() => expect(router.info(host.machineId)?.name).toBe('torre'))
    expect(store.get(host.machineId)).toMatchObject({ name: 'torre', address: '127.0.0.1', port: host.port, deviceId })
    // El token, cifrado en el archivo y nunca en la lista que va a la ventana.
    const token = store.readToken(host.machineId)
    expect(readFileSync(join(base, 'visor', MACHINES_FILE), 'utf8')).not.toContain(token)
    expect(JSON.stringify(lists)).not.toContain(token)
    expect(router.list().map((m) => m.machineId)).toEqual([LOCAL, host.machineId])
  })

  it('un nombre puesto por el usuario no lo pisa el welcome', async () => {
    const host = await remoteHost('torre')
    const machines = remotes()
    const { machineId } = await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    await until(machineId, 'online')
    await vi.waitFor(() => expect(store.get(machineId)?.name).toBe('torre'))
    await machines.rename(machineId, 'Torre de casa')
    expect(router.list()[1]?.name).toBe('Torre de casa')
    await machines.disconnect(machineId)
    machines.reconnect(machineId)
    await until(machineId, 'online')
    expect(store.get(machineId)?.name).toBe('Torre de casa')
  })

  it('errores con su texto: dirección, código, sin cifrado (sin gastar el código) y código incorrecto', async () => {
    const host = await remoteHost()
    const machines = remotes()
    await expect(machines.pairNew('', 'ABC123')).rejects.toThrow('Escribe la dirección o elige un equipo de la lista.')
    await expect(machines.pairNew('8.8.8.8', 'ABC123')).rejects.toThrow(/no es una IP de Tailscale/)
    await expect(machines.pairNew(`127.0.0.1:${host.port}`, 'AB1')).rejects.toThrow(PAIR_CODE_LENGTH_MESSAGE)

    const code = host.createCode()
    cipher.available = false
    await expect(machines.pairNew(`127.0.0.1:${host.port}`, code)).rejects.toThrow(TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE)
    expect(host.network.activePairCode()).not.toBeNull()
    cipher.available = true

    // Un código que no es el de la otra máquina (el bueno se queda sin gastar).
    const wrong = code === 'ZZZ-ZZZ' ? 'YYY-YYY' : 'ZZZ-ZZZ'
    await expect(machines.pairNew(`127.0.0.1:${host.port}`, wrong)).rejects.toThrow(PAIR_BAD_CODE_MESSAGE)
    expect(store.list()).toEqual([])
    expect(router.list()).toHaveLength(1)
    // Con el bueno, sí.
    await machines.pairNew(`127.0.0.1:${host.port}`, code)
    expect(store.list()).toHaveLength(1)
  })

  it('con su propia dirección: no se guarda, se quita el dispositivo en este equipo y se avisa', async () => {
    const pair: PairFunction = async () => ({
      ok: true,
      token: 'x'.repeat(43),
      machineId: LOCAL,
      deviceId,
      address: { host: '127.0.0.1', port: 47100, kind: 'ipv4', display: '127.0.0.1' }
    })
    const machines = remotes({ pair })
    await expect(machines.pairNew('127.0.0.1', 'ABC123')).rejects.toThrow(PAIR_SELF_MESSAGE)
    expect(localDispatch).toHaveBeenCalledWith(HOST_INVOKE.devicesRevoke, [deviceId])
    expect(store.list()).toEqual([])
  })

  it('volver a emparejar desde el asistente una que ya está: token nuevo, sin duplicarla', async () => {
    const host = await remoteHost()
    const machines = remotes()
    const { machineId } = await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    await until(machineId, 'online')
    const before = store.readToken(machineId)
    await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    expect(store.list()).toHaveLength(1)
    expect(store.readToken(machineId)).not.toBe(before)
    await until(machineId, 'online')
  })
})

describe('RemoteMachines: otras direcciones de Tailscale', () => {
  // Las de «torre» en `tailscaleStatus()`.
  const V4 = '100.64.0.2'
  const V6 = 'fd7a:115c:a1e0::2'
  const BLOCKED =
    'Este equipo bloquea la conexión a Tailscale. Suele ser una VPN como Cloudflare WARP; también se ha probado la IPv6.'

  /** Desde este equipo, la IPv4 da `EACCES` (como con Cloudflare WARP) y la IPv6 llega al anfitrión de pruebas. */
  function warpNet(port: () => number): { connect: DialConnect; state: { v6Works: boolean } } {
    const state = { v6Works: true }
    const connect: DialConnect = ({ host }) => {
      if (host === V6 && state.v6Works) return netConnect({ host: '127.0.0.1', port: port() })
      const code = host === V4 ? 'EACCES' : 'ECONNREFUSED'
      const socket = Object.assign(new EventEmitter(), { destroy: () => undefined })
      queueMicrotask(() => socket.emit('error', Object.assign(new Error(code), { code })))
      return socket as unknown as Socket
    }
    return { connect, state }
  }

  it('con la IPv4 bloqueada, empareja y conecta por la IPv6: guarda la IPv4 y recuerda la IPv6', async () => {
    const host = await remoteHost('torre')
    const net = warpNet(() => host.port)
    const dialer = createMachineDialer({ tailscaleStatus: async () => tailscaleStatus(), connect: net.connect })
    const machines = remotes({ dialer })
    vi.spyOn(console, 'info').mockImplementation(() => undefined)

    const { machineId } = await machines.pairNew(`${V4}:${host.port}`, host.createCode())
    await until(machineId, 'online')
    expect(store.get(machineId)).toMatchObject({ address: V4, port: host.port })
    expect(router.info(machineId)?.remote).toMatchObject({ address: `${V4}:${host.port}`, message: null })
    expect(dialer.preferred(V4)).toBe(V6)
    expect(machines.reachableAddress(machineId)).toBe(V6)
  })

  it('bloqueadas las dos: el error del emparejamiento y el aviso de la lista lo dicen', async () => {
    const host = await remoteHost('torre')
    const net = warpNet(() => host.port)
    const dialer = createMachineDialer({ tailscaleStatus: async () => tailscaleStatus(), connect: net.connect })
    const machines = remotes({ dialer })
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { machineId } = await machines.pairNew(`${V4}:${host.port}`, host.createCode())
    await until(machineId, 'online')

    net.state.v6Works = false
    await expect(machines.pairNew(`${V4}:${host.port}`, host.createCode())).rejects.toThrow(BLOCKED)

    // Se cae y los reintentos no llegan por ninguna: sigue `offline`, ahora con el aviso (también en la lista enviada).
    await host.stop()
    await until(machineId, 'offline')
    await vi.waitFor(() => expect(router.info(machineId)?.remote?.message).toBe(BLOCKED))
    expect(lists.at(-1)?.find((m) => m.machineId === machineId)?.remote?.message).toBe(BLOCKED)
    expect(machines.reachableAddress(machineId)).toBe(V4)
  })
})

describe('RemoteMachines: acciones', () => {
  it('desconectar (guardado) y reconectar; quitar la saca de la lista y del archivo', async () => {
    const host = await remoteHost()
    const machines = remotes()
    const { machineId } = await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    await until(machineId, 'online')

    await machines.disconnect(machineId)
    expect(router.info(machineId)?.status).toBe('disconnected')
    expect(router.info(machineId)?.remote?.disconnectedAt).toEqual(expect.any(Number))
    machines.reconnect(machineId)
    await until(machineId, 'online')
    expect(router.info(machineId)?.remote?.disconnectedAt).toBeNull()

    await machines.remove(machineId)
    expect(router.info(machineId)).toBeNull()
    expect(store.list()).toEqual([])
    expect(machines.get(machineId)).toBeUndefined()
    await expect(machines.remove(machineId)).rejects.toThrow('Esa máquina ya no está en la lista.')
  })

  it('plegar (esta y las remotas) y spaces ocultos: guardados y en la lista', async () => {
    const host = await remoteHost()
    const machines = remotes()
    const { machineId } = await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())

    await machines.setCollapsed(LOCAL, true)
    await machines.setCollapsed(machineId, true)
    await machines.setHiddenSpaces(machineId, ['s1', 's2', 's1'])
    const [local, remote] = lists.at(-1) ?? []
    expect(local).toMatchObject({ machineId: LOCAL, collapsed: true })
    expect(remote).toMatchObject({ machineId, collapsed: true, remote: { hiddenSpaces: ['s1', 's2'] } })
    expect(store.localCollapsed()).toBe(true)

    await expect(machines.setHiddenSpaces(LOCAL, [])).rejects.toThrow(LOCAL_HIDDEN_SPACES_MESSAGE)
    await expect(machines.remove(LOCAL)).rejects.toThrow(LOCAL_MACHINE_ACTION_MESSAGE)
    await expect(machines.disconnect(LOCAL)).rejects.toThrow(LOCAL_MACHINE_ACTION_MESSAGE)
  })

  it('revocada en la otra máquina: `auth-failed` con su mensaje; volver a emparejar la reconecta', async () => {
    const host = await remoteHost()
    const machines = remotes()
    const { machineId } = await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    await until(machineId, 'online')
    await host.network.revokeDevice(deviceId)
    await until(machineId, 'auth-failed')
    expect(router.info(machineId)?.remote?.message).toMatch(/ya no acepta a este equipo/)

    await machines.repair(machineId, host.createCode())
    await until(machineId, 'online')
    expect(router.info(machineId)?.remote?.message).toBeNull()
  })

  it('volver a emparejar y que responda otra máquina: no se toca el token', async () => {
    const host = await remoteHost()
    const machines = remotes()
    const { machineId } = await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    const token = store.readToken(machineId)
    const other = await remoteHost('otra', join(base, 'otra'))
    await store.update(machineId, { port: other.port })
    await expect(machines.repair(machineId, other.createCode())).rejects.toThrow(REMOTE_MISMATCH_MESSAGE)
    expect(store.readToken(machineId)).toBe(token)
  })

  it('al abrir, conecta las guardadas; al cerrar, las cierra y guarda', async () => {
    const host = await remoteHost()
    const first = remotes()
    const { machineId } = await first.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    await until(machineId, 'online')
    await first.close()
    expect(router.info(machineId)?.status).toBe('disconnected')
    await router.remove(machineId)

    const second = remotes()
    expect(router.info(machineId)).not.toBeNull()
    await until(machineId, 'online')
    expect(second.get(machineId)).toBeDefined()
  })
})

describe('RemoteMachines: icono', () => {
  it('llega el que eligió su dueño (welcome), se guarda para verlo sin conexión y sus cambios llegan al momento', async () => {
    const host = await remoteHost('torre', join(base, 'remota'), 'nas')
    const machines = remotes()
    const { machineId } = await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    await until(machineId, 'online')
    await vi.waitFor(() => expect(router.info(machineId)).toMatchObject({ icon: 'nas', hostIcon: 'nas', remote: { icon: null } }))
    await vi.waitFor(() => expect(store.get(machineId)).toMatchObject({ icon: null, hostIcon: 'nas' }))

    // Su dueño lo cambia con este visor conectado: llega por la red (`machine:icon-changed`) y se guarda.
    host.identity.icon = 'server'
    host.emit(HOST_EVENT.machineIconChanged, { machineId, icon: 'server' })
    await vi.waitFor(() => expect(router.info(machineId)).toMatchObject({ icon: 'server', hostIcon: 'server' }))
    await vi.waitFor(() => expect(store.get(machineId)?.hostIcon).toBe('server'))
    // El de otra máquina no le toca.
    host.emit(HOST_EVENT.machineIconChanged, { machineId: randomUUID(), icon: 'phone' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(router.info(machineId)?.hostIcon).toBe('server')

    // Lo restablece: el de su tipo (el anfitrión de prueba no sabe el suyo: sobremesa).
    delete host.identity.icon
    host.emit(HOST_EVENT.machineIconChanged, { machineId, icon: null })
    await vi.waitFor(() => expect(router.info(machineId)).toMatchObject({ icon: 'desktop', hostIcon: null }))
    await vi.waitFor(() => expect(store.get(machineId)?.hostIcon).toBeNull())

    // Al reconectar, el del welcome nuevo.
    host.identity.icon = 'cloud'
    await machines.disconnect(machineId)
    machines.reconnect(machineId)
    await until(machineId, 'online')
    await vi.waitFor(() => expect(router.info(machineId)).toMatchObject({ icon: 'cloud', hostIcon: 'cloud' }))
    await vi.waitFor(() => expect(store.get(machineId)?.hostIcon).toBe('cloud'))
  })

  it('el que le pone este visor manda (guardado); null vuelve al de la máquina; el de este equipo no se cambia aquí', async () => {
    const host = await remoteHost('torre', join(base, 'remota'), 'nas')
    const machines = remotes()
    const { machineId } = await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    await until(machineId, 'online')
    await vi.waitFor(() => expect(router.info(machineId)?.hostIcon).toBe('nas'))

    await machines.setIcon(machineId, 'tower')
    expect(lists.at(-1)?.[1]).toMatchObject({ machineId, icon: 'tower', hostIcon: 'nas', remote: { icon: 'tower' } })
    expect(store.get(machineId)?.icon).toBe('tower')
    // Aunque su dueño lo cambie, aquí sigue el de este visor.
    host.emit(HOST_EVENT.machineIconChanged, { machineId, icon: 'server' })
    await vi.waitFor(() => expect(router.info(machineId)).toMatchObject({ icon: 'tower', hostIcon: 'server' }))

    await machines.setIcon(machineId, null)
    expect(router.info(machineId)).toMatchObject({ icon: 'server', hostIcon: 'server', remote: { icon: null } })
    expect(store.get(machineId)?.icon).toBeNull()

    await expect(machines.setIcon(LOCAL, 'laptop')).rejects.toThrow(LOCAL_MACHINE_ICON_MESSAGE)
    await expect(machines.setIcon(randomUUID(), 'laptop')).rejects.toThrow('Esa máquina ya no está en la lista.')
  })

  it('al abrir el visor con la otra máquina apagada: el último icono guardado (el propio o el de su dueño)', async () => {
    const host = await remoteHost('torre', join(base, 'remota'), 'nas')
    const first = remotes()
    const { machineId } = await first.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    await until(machineId, 'online')
    await vi.waitFor(() => expect(store.get(machineId)?.hostIcon).toBe('nas'))
    await first.close()
    await router.remove(machineId)
    await host.stop()

    const second = remotes()
    await vi.waitFor(() => expect(router.info(machineId)?.status).toBe('offline'))
    expect(router.info(machineId)).toMatchObject({ icon: 'nas', hostIcon: 'nas' })
    await second.setIcon(machineId, 'tablet')
    expect(router.info(machineId)).toMatchObject({ icon: 'tablet', hostIcon: 'nas' })
  })

  it('un anfitrión sin icono (o anterior a él): el de su tipo, y nada guardado', async () => {
    const host = await remoteHost()
    const machines = remotes()
    const { machineId } = await machines.pairNew(`127.0.0.1:${host.port}`, host.createCode())
    await until(machineId, 'online')
    await vi.waitFor(() => expect(router.info(machineId)?.name).toBe('torre'))
    expect(router.info(machineId)).toMatchObject({ icon: 'desktop', hostIcon: null })
    expect(store.get(machineId)).toMatchObject({ icon: null, hostIcon: null })
    const saved = JSON.parse(readFileSync(join(base, 'visor', MACHINES_FILE), 'utf8')) as { machines: object[] }
    expect(saved.machines[0]).not.toHaveProperty('hostIcon')
  })
})

describe('RemoteMachines: equipos de Tailscale', () => {
  it('del anfitrión local, con el nombre de los que ya están', async () => {
    const machines = remotes()
    expect(await machines.peers()).toEqual([
      {
        id: 'n1',
        hostName: 'torre',
        dnsName: 'torre.prueba.ts.net',
        ip: '100.64.0.2',
        os: 'windows',
        address: 'torre.prueba.ts.net',
        connectedAs: null
      }
    ])
    localDispatch.mockResolvedValueOnce({ ok: true, value: { kind: 'stopped' } })
    expect(await machines.peers()).toEqual([])
  })

  it('machinePeers: solo en línea y que puedan ser máquinas; reconoce las de la lista por nombre o IP', () => {
    const status = tailscaleStatus()
    status.peers.push(
      { id: 'n2', hostName: 'movil', dnsName: 'movil.prueba.ts.net.', tailscaleIPs: ['100.64.0.3'], os: 'iOS', online: true, userLogin: '' },
      { id: 'n3', hostName: 'apagada', dnsName: '', tailscaleIPs: ['100.64.0.4'], os: 'linux', online: false, userLogin: '' },
      { id: 'n4', hostName: 'vps', dnsName: '', tailscaleIPs: ['100.64.0.5'], os: 'linux', online: true, userLogin: '' }
    )
    const record = (address: string, name: string) => ({
      machineId: randomUUID(),
      name,
      address,
      port: 47100,
      deviceId,
      addedAt: 0,
      lastSeenAt: null,
      disconnectedAt: null,
      collapsed: false,
      hiddenSpaces: [],
      icon: null,
      hostIcon: null
    })
    const peers = machinePeers(status, [record('torre.prueba.ts.net', 'Torre'), record('100.64.0.5', 'Servidor')])
    expect(peers.map((p) => [p.hostName, p.address, p.connectedAs])).toEqual([
      ['torre', 'torre.prueba.ts.net', 'Torre'],
      ['vps', '100.64.0.5', 'Servidor']
    ])
  })
})
