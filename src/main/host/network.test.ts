import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer, Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE } from '@shared/ipc'
import { PROTOCOL } from '@shared/protocol'
import type {
  AgentInfo,
  DevServerInfo,
  ListenInfo,
  ListenState,
  PairChangedEvent,
  PairCodeInfo,
  PairedDevice,
  SpacesState,
  TailscaleLoginResult,
  TailscaleResult
} from '@shared/types'
import { auditLogPaths } from './audit'
import type { AvailabilitySource } from './availability/availabilitySource'
import type { HostSystem } from './createHost'
import { DEVICES_FILE } from './devices'
import { SCOPE_DENIED_MESSAGE } from './dispatch'
import { readHostLock, readLocalToken, updateListenConfig } from './hostLock'
import {
  acceptedTcpOrigin,
  BAD_TOKEN_MESSAGE,
  DEVICE_REPLACED_MESSAGE,
  DEVICE_REVOKED_MESSAGE,
  PAIR_INVALID_MESSAGE,
  PAIR_UNAVAILABLE_MESSAGE,
  startLocalHostServer,
  TCP_NOT_READY_MESSAGE
} from './hostServer'
import type { HostServerTimings, LocalHostServer, TcpBinding } from './hostServer'
import {
  HOST_STOPPING_MESSAGE,
  HostNetwork,
  NETWORK_UNAVAILABLE_MESSAGE,
  NO_TAILSCALE_IP_MESSAGE,
  PAIR_RATE_MESSAGE,
  PAIR_WRONG_CODE_MESSAGE
} from './network'
import { PAIR_RATE_PER_MINUTE } from './pairing'
import { requestOrigin } from './requestOrigin'
import type { TailscaleClient, TailscaleWhois } from './tailscale'
import { createTestHost, RawClient } from './testing'
import type { TestHost } from './testing'

const FAST: Partial<HostServerTimings> = { helloTimeoutMs: 2000, closeGraceMs: 200 }

function running(ips: string[]): TailscaleResult {
  return {
    kind: 'running',
    status: {
      backendState: 'Running',
      self: { hostName: 'torre', dnsName: 'torre.prueba.ts.net', tailscaleIPs: ips, os: 'windows', online: true },
      peers: [],
      magicDnsSuffix: 'prueba.ts.net',
      tailnetName: 'prueba'
    }
  }
}

/** Tailscale en memoria: `status` da lo que diga `result` (IPs de loopback, para escuchar de verdad). */
class FakeTailscale implements TailscaleClient {
  result: TailscaleResult = running(['127.0.0.1'])
  who: TailscaleWhois | null = {
    nodeName: 'portatil',
    computedName: 'portatil',
    hostName: 'portatil',
    os: 'windows',
    userLogin: 'ana@example.com',
    userDisplayName: 'Ana'
  }
  statusCalls = 0

  findCli(): string {
    return 'tailscale-de-prueba'
  }

  async status(): Promise<TailscaleResult> {
    this.statusCalls++
    return structuredClone(this.result)
  }

  async whois(): Promise<TailscaleWhois | null> {
    return this.who
  }

  async login(): Promise<TailscaleLoginResult> {
    return { kind: 'started' }
  }
}

let base: string
let tailscale: FakeTailscale
let th: TestHost | null
let local: LocalHostServer | null
let network: HostNetwork | null
let raws: RawClient[]

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-network-')))
  tailscale = new FakeTailscale()
  th = null
  local = null
  network = null
  raws = []
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const raw of raws) raw.socket.destroy()
  // En el orden del anfitrión de verdad (`hostProcess.ts`).
  await network?.stopListening()
  await local?.close()
  await th?.host.shutdown()
  await network?.close()
  await local?.releaseLock()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

interface StartOptions {
  /** Lo que se guarda en `host.json` antes de abrir la red. */
  listen?: { enabled?: boolean; port?: number }
  pollIntervalMs?: number
  listeningPollMs?: number
  interfaceAddresses?: () => string
  /** false: como el anfitrión dentro de la ventana (sin red). */
  withNetwork?: boolean
  /** Piezas del sistema falso del anfitrión de prueba que se sustituyen. */
  system?: Partial<HostSystem>
}

interface Started {
  th: TestHost
  local: LocalHostServer
}

/** Anfitrión de prueba + endpoint local + red (como `hostProcess.ts`, con Tailscale en memoria). */
async function start(options: StartOptions = {}): Promise<Started> {
  const host = createTestHost(base, { network: () => network, ...(options.system ? { system: options.system } : {}) })
  th = host
  await host.host.start()
  const server = await startLocalHostServer({ host: host.host, userDataDir: host.userData, hostVersion: '9.9.9', timings: FAST })
  local = server
  if (options.withNetwork !== false) {
    if (options.listen) await updateListenConfig(host.userData, options.listen)
    network = await HostNetwork.open({
      userDataDir: host.userData,
      emit: host.host.emit,
      server: server.server,
      setLockTcp: server.setTcp,
      tailscale,
      pollIntervalMs: options.pollIntervalMs,
      // Estos tests cambian la respuesta de Tailscale sin tocar las interfaces: se pregunta en cada vuelta.
      listeningPollMs: options.listeningPollMs ?? options.pollIntervalMs,
      ...(options.interfaceAddresses ? { interfaceAddresses: options.interfaceAddresses } : {})
    })
    network.start()
  }
  return { th: host, local: server }
}

function net(): HostNetwork {
  if (!network) throw new Error('Falta la red')
  return network
}

async function connect(endpoint: string | { host: string; port: number }): Promise<RawClient> {
  const client = await RawClient.connect(endpoint)
  raws.push(client)
  return client
}

const tcp = (port: number, host = '127.0.0.1'): Promise<RawClient> => connect({ host, port })

/** Visor local con el token local (ámbito `local`). */
async function localViewer(s: Started): Promise<RawClient> {
  const c = await connect(s.local.endpoint)
  await c.hello((await readLocalToken(s.th.userData)) ?? '')
  return c
}

function sendHello(c: RawClient, token: string): void {
  c.send({ t: 'hello', protocol: PROTOCOL, minProtocol: PROTOCOL, client: { kind: 'desktop', version: 'test' }, token })
}

function pairMessage(code: string, deviceId: string, kind: 'desktop' | 'web' = 'desktop'): Record<string, unknown> {
  return { t: 'pair', protocol: PROTOCOL, minProtocol: PROTOCOL, code, deviceId, deviceName: 'Portátil de Ana', kind }
}

/** Espera a que escuche (en esas IPs, si se dicen) y devuelve dónde. */
async function listening(addresses?: string[]): Promise<TcpBinding> {
  let binding: TcpBinding | null = null
  await vi.waitFor(async () => {
    const state = (await net().listenInfo()).state
    if (state.kind !== 'listening') throw new Error(`Aún no escucha (${state.kind})`)
    if (addresses) expect(state.addresses).toEqual(addresses)
    binding = { addresses: state.addresses, port: state.port }
  })
  if (!binding) throw new Error('No escucha')
  return binding
}

/** Empareja un dispositivo con un código recién creado. El anfitrión cierra tras `paired`. */
async function pairDevice(
  port: number,
  deviceId: string = randomUUID(),
  kind: 'desktop' | 'web' = 'desktop'
): Promise<{ token: string; deviceId: string }> {
  const code = net().createPairCode()
  const c = await tcp(port)
  c.send(pairMessage(code.display, deviceId, kind))
  const paired = await c.next('paired')
  await vi.waitFor(() => expect(c.closed).toBe(true))
  return { token: paired.token, deviceId: paired.deviceId }
}

/** Visor por TCP con el token de un dispositivo. */
async function deviceViewer(port: number, token: string, host = '127.0.0.1'): Promise<RawClient> {
  const c = await tcp(port, host)
  await c.hello(token)
  return c
}

/** ¿Nadie escucha ahí? */
async function refused(port: number, host = '127.0.0.1'): Promise<boolean> {
  try {
    const c = await tcp(port, host)
    c.socket.destroy()
    return false
  } catch {
    return true
  }
}

/** Ida y vuelta: lo que el anfitrión mandó antes a esta conexión ya ha llegado. */
async function roundTrip(c: RawClient): Promise<void> {
  const from = c.messages.length
  c.send({ t: 'ping' })
  await c.next('pong', from)
}

function auditLines(userData: string): { text: string; events: Record<string, unknown>[] } {
  const text = readFileSync(auditLogPaths(userData).file, 'utf8')
  const events = text
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  return { text, events }
}

describe('red: escucha por Tailscale', () => {
  it('apagada por defecto: no escucha, estado `off`, host.lock sin `tcp` y ni se mira Tailscale', async () => {
    const s = await start()
    expect(await net().listenInfo()).toEqual({ config: { enabled: false, port: 47100 }, state: { kind: 'off' } })
    expect(s.local.server.tcpBinding).toBeNull()
    expect((await readHostLock(s.th.userData))?.tcp).toBeNull()
    expect(tailscale.statusCalls).toBe(0)
    expect(net().listenEnabled).toBe(false)
  })

  it('listen:set por el endpoint local: escucha en la IP de Tailscale (puerto libre), lo apunta y avisa; apagada, nada escucha', async () => {
    const s = await start()
    const lv = await localViewer(s)
    const set = await lv.invoke<ListenInfo>(HOST_LOCAL_INVOKE.listenSet, [{ enabled: true, port: 0 }])
    if (!set.ok) throw new Error(set.error)
    expect(set.value).toMatchObject({ config: { enabled: true, port: 0 }, state: { kind: 'listening', addresses: ['127.0.0.1'] } })
    const { port } = set.value.state as Extract<ListenState, { kind: 'listening' }>
    expect(port).toBeGreaterThan(0)
    expect(s.local.server.tcpBinding).toEqual({ addresses: ['127.0.0.1'], port })
    expect((await readHostLock(s.th.userData))?.tcp).toEqual({ addr: '127.0.0.1', port })
    expect(net().listenEnabled).toBe(true)
    expect(await lv.invoke(HOST_LOCAL_INVOKE.listenGet, [])).toEqual(set)
    await vi.waitFor(() => expect(lv.events<ListenInfo>(HOST_EVENT.listenChanged).at(-1)).toEqual(set.value))
    expect(await refused(port)).toBe(false)

    const off = await lv.invoke<ListenInfo>(HOST_LOCAL_INVOKE.listenSet, [{ enabled: false }])
    expect(off).toEqual({ ok: true, value: { config: { enabled: false, port: 0 }, state: { kind: 'off' } } })
    expect(s.local.server.tcpBinding).toBeNull()
    expect(await refused(port)).toBe(true)
    expect((await readHostLock(s.th.userData))?.tcp).toBeNull()
    expect(net().listenEnabled).toBe(false)
  })

  it('activada en host.json: escucha al arrancar, sin pedirlo', async () => {
    await start({ listen: { enabled: true, port: 0 } })
    expect((await listening()).addresses).toEqual(['127.0.0.1'])
  })

  it('escuchando, no pregunta a Tailscale en cada vuelta: solo si cambian las IPs de las interfaces (o pasa el rato largo)', async () => {
    let interfaces = '100.64.0.1'
    await start({
      listen: { enabled: true, port: 0 },
      pollIntervalMs: 20,
      listeningPollMs: 60_000,
      interfaceAddresses: () => interfaces
    })
    await listening(['127.0.0.1'])
    const calls = tailscale.statusCalls
    await new Promise((done) => setTimeout(done, 200))
    expect(tailscale.statusCalls).toBe(calls)

    // Cambia la IP de Tailscale del equipo: se pregunta en la siguiente vuelta y se escucha en la nueva.
    tailscale.result = running(['127.0.0.2'])
    interfaces = '100.64.0.2'
    await listening(['127.0.0.2'])
    expect(tailscale.statusCalls).toBe(calls + 1)
    await new Promise((done) => setTimeout(done, 200))
    expect(tailscale.statusCalls).toBe(calls + 1)

    // Sin escuchar (Tailscale parado), en cada vuelta, para volver en cuanto se pueda.
    tailscale.result = { kind: 'stopped' }
    await net().tailscaleStatus()
    const stoppedCalls = tailscale.statusCalls
    await vi.waitFor(() => expect(tailscale.statusCalls).toBeGreaterThan(stoppedCalls + 2))
  })

  it('al cambiar las IPs, vuelve a escuchar en las nuevas con el mismo puerto y corta lo que entró por la vieja', async () => {
    const s = await start({ listen: { enabled: true, port: 0 }, pollIntervalMs: 50 })
    const { port } = await listening(['127.0.0.1'])
    const { token } = await pairDevice(port)
    const old = await deviceViewer(port, token)

    tailscale.result = running(['127.0.0.2'])
    await listening(['127.0.0.2'])
    expect((await net().listenInfo()).state).toEqual({ kind: 'listening', addresses: ['127.0.0.2'], port })
    await vi.waitFor(() => expect(old.closed).toBe(true))
    expect(await refused(port, '127.0.0.1')).toBe(true)
    expect((await deviceViewer(port, token, '127.0.0.2')).of('welcome')[0].scope).toBe('full')
    expect((await readHostLock(s.th.userData))?.tcp).toEqual({ addr: '127.0.0.2', port })

    // Una IP más: la de antes sigue (y sus conexiones), la nueva se abre con el mismo puerto.
    const kept = await deviceViewer(port, token, '127.0.0.2')
    tailscale.result = running(['127.0.0.2', '127.0.0.1'])
    await listening(['127.0.0.2', '127.0.0.1'])
    expect(await refused(port, '127.0.0.1')).toBe(false)
    await roundTrip(kept)
    expect(kept.closed).toBe(false)
  })

  it('si Tailscale se para, deja de escuchar, corta y lo anota; vuelve solo. Sin Tailscale, sin sesión o con error, tampoco escucha', async () => {
    const s = await start({ listen: { enabled: true, port: 0 }, pollIntervalMs: 50 })
    const { port } = await listening()
    const { token } = await pairDevice(port)
    const c = await deviceViewer(port, token)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    tailscale.result = { kind: 'stopped' }
    await vi.waitFor(async () => expect((await net().listenInfo()).state).toEqual({ kind: 'needs-login', reason: 'stopped' }))
    expect(s.local.server.tcpBinding).toBeNull()
    await vi.waitFor(() => expect(c.closed).toBe(true))
    expect(await refused(port)).toBe(true)
    expect((await readHostLock(s.th.userData))?.tcp).toBeNull()
    expect(warn).toHaveBeenCalledWith('[red] Se deja de escuchar por Tailscale: Tailscale está parado.')
    // Sigue activada: el anfitrión no se apaga por quedarse sin visores.
    expect(net().listenEnabled).toBe(true)

    tailscale.result = running(['127.0.0.1'])
    await listening(['127.0.0.1'])

    const cases: Array<[TailscaleResult, ListenState]> = [
      [{ kind: 'not-installed' }, { kind: 'no-tailscale' }],
      [{ kind: 'needs-login', machineAuth: false }, { kind: 'needs-login', reason: 'login' }],
      [{ kind: 'needs-login', machineAuth: true }, { kind: 'needs-login', reason: 'machine-auth' }],
      [{ kind: 'error', message: 'Tailscale no respondió a tiempo.' }, { kind: 'error', message: 'Tailscale no respondió a tiempo.' }],
      // Ni una IP de LAN ni `0.0.0.0`, aunque Tailscale las diera.
      [running(['192.168.1.5', '0.0.0.0']), { kind: 'error', message: NO_TAILSCALE_IP_MESSAGE }]
    ]
    for (const [result, state] of cases) {
      tailscale.result = result
      expect(await net().tailscaleStatus()).toEqual(result)
      expect((await net().listenInfo()).state).toEqual(state)
      expect(s.local.server.tcpBinding).toBeNull()
    }
  })

  it('puerto ocupado: estado `error` con el motivo y nada escucha; cuando se libera, escucha en ese puerto', async () => {
    const blocker = createServer()
    await new Promise<void>((resolve) => blocker.listen({ host: '127.0.0.1', port: 0 }, resolve))
    const port = (blocker.address() as AddressInfo).port
    const s = await start()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const info = await net().setListen({ enabled: true, port })
    expect(info).toEqual({
      config: { enabled: true, port },
      state: { kind: 'error', message: `El puerto ${port} ya está en uso en este equipo.` }
    })
    expect(s.local.server.tcpBinding).toBeNull()
    expect((await readHostLock(s.th.userData))?.tcp).toBeNull()
    await new Promise<void>((resolve) => blocker.close(() => resolve()))
    await net().tailscaleStatus()
    expect((await net().listenInfo()).state).toEqual({ kind: 'listening', addresses: ['127.0.0.1'], port })
  })

  it('el servidor nunca escucha en `0.0.0.0`, `::` ni en una IP de LAN (aunque se lo pidan)', async () => {
    const s = await start()
    for (const addresses of [['0.0.0.0'], ['::'], ['192.168.1.5'], ['127.0.0.1', '10.0.0.7'], []]) {
      await expect(s.local.server.listenTcp(addresses, 0)).rejects.toThrow()
      expect(s.local.server.tcpBinding).toBeNull()
    }
  })

  it('sin red (anfitrión dentro de la ventana): sus canales dicen que no está disponible y no hay escucha TCP', async () => {
    const s = await start({ withNetwork: false })
    const lv = await localViewer(s)
    expect(await lv.invoke(HOST_LOCAL_INVOKE.listenGet, [])).toEqual({ ok: false, error: NETWORK_UNAVAILABLE_MESSAGE })
    expect(await lv.invoke(HOST_LOCAL_INVOKE.pairCreate, [])).toEqual({ ok: false, error: NETWORK_UNAVAILABLE_MESSAGE })
    expect(await lv.invoke(HOST_INVOKE.devicesList, [])).toEqual({ ok: false, error: NETWORK_UNAVAILABLE_MESSAGE })
    await expect(s.local.server.listenTcp(['127.0.0.1'], 0)).rejects.toThrow(TCP_NOT_READY_MESSAGE)
    const c = await connect(s.local.endpoint)
    c.send(pairMessage('ABC-123', randomUUID()))
    expect(await c.next('fail')).toEqual({ t: 'fail', code: 'pair', message: PAIR_UNAVAILABLE_MESSAGE })
  })

  it('al parar: deja de escuchar, corta, quita `tcp` de host.lock y guarda devices.json y audit.log sin tokens ni códigos', async () => {
    const s = await start({ listen: { enabled: true, port: 0 } })
    const { port } = await listening()
    const code = net().createPairCode()
    const deviceId = randomUUID()
    const p = await tcp(port)
    p.send(pairMessage(code.display, deviceId))
    const { token } = await p.next('paired')
    const c = await deviceViewer(port, token)

    await net().stopListening()
    expect(s.local.server.tcpBinding).toBeNull()
    await vi.waitFor(() => expect(c.closed).toBe(true))
    expect((await readHostLock(s.th.userData))?.tcp).toBeNull()
    expect(net().listenEnabled).toBe(false)
    await expect(net().setListen({ enabled: true })).rejects.toThrow(HOST_STOPPING_MESSAGE)
    await net().close()

    const devices = readFileSync(join(s.th.userData, DEVICES_FILE), 'utf8')
    expect(devices).toContain(deviceId)
    expect(devices).not.toContain(token)
    const audit = auditLines(s.th.userData)
    expect(audit.events.map((e) => e['event'])).toEqual(['pair-code-created', 'paired'])
    for (const secret of [token, code.display, code.display.replace('-', '')]) expect(audit.text).not.toContain(secret)
  })
})

describe('red: emparejar y conectar por TCP', () => {
  it('código bueno: `paired` con el token → `hello` con él → `full` → `inv` funciona; los canales locales, no', async () => {
    const s = await start({ listen: { enabled: true, port: 0 } })
    const { port } = await listening()
    const lv = await localViewer(s)
    const created = await lv.invoke<PairCodeInfo>(HOST_LOCAL_INVOKE.pairCreate, [])
    if (!created.ok) throw new Error(created.error)
    expect(created.value).toEqual({ display: expect.stringMatching(/^[0-9A-Z]{3}-[0-9A-Z]{3}$/), expiresAt: expect.any(Number) })
    expect(await lv.invoke(HOST_LOCAL_INVOKE.pairActive, [])).toEqual(created)

    const deviceId = randomUUID()
    const p = await tcp(port)
    // Como lo teclearía alguien: minúsculas y sin guion.
    p.send(pairMessage(created.value.display.replace('-', '').toLowerCase(), deviceId))
    const paired = await p.next('paired')
    expect(paired).toEqual({ t: 'paired', token: expect.stringMatching(/^[\w-]{43}$/), machineId: s.local.identity.machineId, deviceId })
    await vi.waitFor(() => expect(p.closed).toBe(true))
    expect(await lv.invoke(HOST_LOCAL_INVOKE.pairActive, [])).toEqual({ ok: true, value: null })

    const c = await tcp(port)
    const welcome = await c.hello(paired.token)
    expect(welcome).toMatchObject({ scope: 'full', machineId: s.local.identity.machineId })
    const spaces = await c.invoke<SpacesState>(HOST_INVOKE.spacesList, [])
    expect(spaces.ok).toBe(true)
    expect(await c.invoke(HOST_LOCAL_INVOKE.listenGet, [])).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
    expect(await c.invoke(HOST_LOCAL_INVOKE.pairCreate, [])).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
    expect(await c.invoke(HOST_LOCAL_INVOKE.listenSet, [{ enabled: false }])).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })

    const list = await c.invoke<PairedDevice[]>(HOST_INVOKE.devicesList, [])
    expect(list).toEqual({
      ok: true,
      value: [
        {
          id: deviceId,
          name: 'Portátil de Ana',
          kind: 'desktop',
          scope: 'full',
          createdAt: expect.any(String),
          lastSeenAt: expect.any(String),
          tailscale: { node: 'portatil', login: 'ana@example.com' }
        }
      ]
    })
    expect(JSON.stringify(list)).not.toContain(paired.token)
    expect(JSON.stringify(list)).not.toMatch(/hash/i)

    // `pair:changed` dice que cambió, nunca cuál es el código.
    await vi.waitFor(() =>
      expect(lv.events<PairChangedEvent>(HOST_EVENT.pairChanged).map((e) => e.reason)).toEqual(['created', 'used'])
    )
    for (const event of lv.events<PairChangedEvent>(HOST_EVENT.pairChanged)) {
      expect(Object.keys(event).sort()).toEqual(['active', 'expiresAt', 'reason'])
    }
    await vi.waitFor(() => expect(lv.events<PairedDevice[]>(HOST_EVENT.devicesChanged).at(-1)).toHaveLength(1))
  })

  it('el perfil de energía sabe quién lo pidió: el dispositivo emparejado por TCP o, desde el visor local, nadie', async () => {
    const origins: (string | null | undefined)[] = []
    const record = async (): Promise<void> => {
      origins.push(requestOrigin()?.deviceId)
    }
    const source: AvailabilitySource = { read: async () => null, applyOffice: record, restore: record }
    const s = await start({ listen: { enabled: true, port: 0 }, system: { createAvailabilitySource: () => source } })
    const { port } = await listening()
    const { token, deviceId } = await pairDevice(port)
    const device = await deviceViewer(port, token)
    expect(await device.invoke(HOST_INVOKE.powerApply, [[]])).toEqual({ ok: true, value: null })
    const lv = await localViewer(s)
    expect(await lv.invoke(HOST_INVOKE.powerRestore, [[]])).toEqual({ ok: true, value: null })
    expect(origins).toEqual([deviceId, null])
    // Fuera de una petición (un temporizador, el arranque), nadie.
    expect(requestOrigin()).toBeNull()
  })

  it('el token local por TCP no vale: `fail auth` y al registro de seguridad con el origen (sin el token)', async () => {
    const s = await start({ listen: { enabled: true, port: 0 } })
    const { port } = await listening()
    const localToken = (await readLocalToken(s.th.userData)) ?? ''
    expect(localToken).not.toBe('')
    for (const token of [localToken, 'x'.repeat(43)]) {
      const c = await tcp(port)
      sendHello(c, token)
      expect(await c.next('fail')).toEqual({ t: 'fail', code: 'auth', message: BAD_TOKEN_MESSAGE })
      await vi.waitFor(() => expect(c.closed).toBe(true))
    }
    // Por el endpoint local sigue valiendo.
    expect((await localViewer(s)).of('welcome')[0].scope).toBe('local')

    await net().close()
    const audit = auditLines(s.th.userData)
    expect(audit.events.filter((e) => e['event'] === 'auth-rejected')).toEqual([
      { at: expect.any(String), event: 'auth-rejected', origin: '127.0.0.1' },
      { at: expect.any(String), event: 'auth-rejected', origin: '127.0.0.1' }
    ])
    expect(audit.text).not.toContain(localToken)
  })

  it('`pair` por el endpoint local: `fail pair` (solo por Tailscale), sin gastar el código', async () => {
    const s = await start()
    const code = net().createPairCode()
    const c = await connect(s.local.endpoint)
    c.send(pairMessage(code.display, randomUUID()))
    expect(await c.next('fail')).toEqual({ t: 'fail', code: 'pair', message: PAIR_UNAVAILABLE_MESSAGE })
    expect(net().activePairCode()).toEqual({ display: code.display, expiresAt: code.expiresAt })
  })

  it('código malo: `fail pair` con el mensaje de siempre; a los 5 fallos se anula; pasado el límite, `fail rate` aunque sea bueno', async () => {
    const s = await start({ listen: { enabled: true, port: 0 } })
    const { port } = await listening()
    const code = net().createPairCode()
    const wrong = code.display === 'AAA-AAA' ? 'BBB-BBB' : 'AAA-AAA'
    for (let i = 0; i < PAIR_RATE_PER_MINUTE; i++) {
      const c = await tcp(port)
      c.send(pairMessage(wrong, randomUUID()))
      expect(await c.next('fail')).toEqual({ t: 'fail', code: 'pair', message: PAIR_WRONG_CODE_MESSAGE })
    }
    expect(net().activePairCode()).toBeNull()
    expect(s.th.of(HOST_EVENT.pairChanged).at(-1)).toEqual({ active: false, expiresAt: null, reason: 'exhausted' })

    const fresh = net().createPairCode()
    const c = await tcp(port)
    c.send(pairMessage(fresh.display, randomUUID()))
    expect(await c.next('fail')).toEqual({ t: 'fail', code: 'rate', message: PAIR_RATE_MESSAGE })
    expect(net().listDevices()).toEqual([])
    expect(net().activePairCode()).not.toBeNull()
  })

  it('`pair` mal formado: `fail pair` sin contar como intento', async () => {
    await start({ listen: { enabled: true, port: 0 } })
    const { port } = await listening()
    const code = net().createPairCode()
    const bad = [
      { ...pairMessage(code.display, randomUUID()), deviceId: '../devices' },
      { ...pairMessage(code.display, randomUUID()), code: 'A'.repeat(17) },
      { ...pairMessage(code.display, randomUUID()), deviceName: 'n'.repeat(81) },
      { ...pairMessage(code.display, randomUUID()), kind: 'servidor' }
    ]
    for (const message of bad) {
      const c = await tcp(port)
      c.send(message)
      expect(await c.next('fail')).toEqual({ t: 'fail', code: 'pair', message: PAIR_INVALID_MESSAGE })
    }
    // El código sigue valiendo.
    expect((await pairDevice(port)).token).toBeTruthy()
  })

  it('revocar corta al momento sus conexiones y el token deja de valer; volver a emparejar corta las del token viejo', async () => {
    const s = await start({ listen: { enabled: true, port: 0 } })
    const { port } = await listening()
    const lv = await localViewer(s)
    const first = await pairDevice(port)
    const c = await deviceViewer(port, first.token)

    const again = await pairDevice(port, first.deviceId)
    expect(again.token).not.toBe(first.token)
    expect(await c.next('fail')).toEqual({ t: 'fail', code: 'auth', message: DEVICE_REPLACED_MESSAGE })
    await vi.waitFor(() => expect(c.closed).toBe(true))
    const stale = await tcp(port)
    sendHello(stale, first.token)
    expect(await stale.next('fail')).toMatchObject({ code: 'auth' })

    const c2 = await deviceViewer(port, again.token)
    expect(await lv.invoke(HOST_INVOKE.devicesRevoke, [first.deviceId])).toEqual({ ok: true, value: [] })
    expect(await c2.next('fail')).toEqual({ t: 'fail', code: 'auth', message: DEVICE_REVOKED_MESSAGE })
    await vi.waitFor(() => expect(c2.closed).toBe(true))
    const after = await tcp(port)
    sendHello(after, again.token)
    expect(await after.next('fail')).toMatchObject({ code: 'auth' })
    await vi.waitFor(() => expect(lv.events<PairedDevice[]>(HOST_EVENT.devicesChanged).at(-1)).toEqual([]))
  })

  it('cada evento, solo a quien tiene su ámbito (`EVENT_SCOPES`); por TCP, los marcos grandes van comprimidos', async () => {
    const s = await start({ listen: { enabled: true, port: 0 } })
    const { port } = await listening()
    const lv = await localViewer(s)
    const full = await deviceViewer(port, (await pairDevice(port)).token)
    const view = await deviceViewer(port, (await pairDevice(port, randomUUID(), 'web')).token)
    expect(view.of('welcome')[0].scope).toBe('view')
    // Lo de emparejar ya ha pasado: a partir de aquí, solo lo que se emite ahora.
    for (const c of [lv, full, view]) c.messages.length = 0

    const big = 'x'.repeat(200_000)
    const receivedBefore = { lv: lv.received, full: full.received }
    s.th.host.emit(HOST_EVENT.agentUpdate, { id: 'a', title: big } as unknown as AgentInfo)
    s.th.host.emit(HOST_EVENT.serverUpdate, { id: 's' } as unknown as DevServerInfo)
    s.th.host.emit(HOST_EVENT.devicesChanged, [])
    net().createPairCode()
    s.th.host.emit(HOST_EVENT.listenChanged, await net().listenInfo())
    for (const c of [lv, full, view]) await roundTrip(c)

    const seen = (c: RawClient): string[] => [...new Set(c.of('ev').map((e) => e.ch))].sort()
    expect(seen(lv)).toEqual(
      [HOST_EVENT.agentUpdate, HOST_EVENT.serverUpdate, HOST_EVENT.devicesChanged, HOST_EVENT.pairChanged, HOST_EVENT.listenChanged].sort()
    )
    expect(seen(full)).toEqual([HOST_EVENT.agentUpdate, HOST_EVENT.serverUpdate, HOST_EVENT.devicesChanged].sort())
    expect(seen(view)).toEqual([HOST_EVENT.agentUpdate])
    // El mismo evento grande: comprimido por TCP; por el endpoint local, tal cual.
    expect(full.events<{ title: string }>(HOST_EVENT.agentUpdate)[0].title).toBe(big)
    expect(full.received - receivedBefore.full).toBeLessThan(20_000)
    expect(lv.received - receivedBefore.lv).toBeGreaterThan(200_000)
  })

  it('origen fuera de Tailscale: se corta sin responder nada y se anota en el log', async () => {
    expect(acceptedTcpOrigin('100.100.7.8', [])).toBe('100.100.7.8')
    expect(acceptedTcpOrigin('::ffff:127.0.0.1', [])).toBe('127.0.0.1')
    expect(acceptedTcpOrigin('fd7a:115c:a1e0::5', [])).toBe('fd7a:115c:a1e0::5')
    expect(acceptedTcpOrigin('192.168.1.20', [])).toBeNull()
    expect(acceptedTcpOrigin('192.168.1.20', ['192.168.1.20'])).toBe('192.168.1.20')
    expect(acceptedTcpOrigin('8.8.8.8', ['100.64.0.1'])).toBeNull()
    expect(acceptedTcpOrigin(undefined, [])).toBeNull()

    const s = await start({ listen: { enabled: true, port: 0 } })
    const { port } = await listening()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    // Hacia loopback no se puede salir desde otra IP: se cambia la que ve el anfitrión (`remoteAddress` la saca
    // de `_getpeername`), solo en sus sockets (los que tienen el puerto de la escucha como local).
    const proto = Socket.prototype as unknown as { _getpeername(this: Socket): { address?: string } }
    const original = proto._getpeername
    vi.spyOn(proto, '_getpeername').mockImplementation(function (this: Socket) {
      const peer = original.call(this)
      return this.localPort === port && peer.address ? { ...peer, address: '192.168.1.20' } : peer
    })
    const c = await tcp(port)
    sendHello(c, 'x'.repeat(43))
    await vi.waitFor(() => expect(c.closed).toBe(true))
    expect(c.received).toBe(0)
    expect(warn).toHaveBeenCalledWith('[host] Conexión por TCP rechazada: el origen 192.168.1.20 no es de Tailscale.')
    expect(s.local.server.viewerCount).toBe(0)
  })
})
