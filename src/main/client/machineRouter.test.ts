import { describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE, HOST_SEND } from '@shared/ipc'
import type { HostEventChannel, HostInvokeChannel, IpcResult } from '@shared/ipc'
import type { MachineIconId, MachineInfo, MachineLinkStatus } from '@shared/types'
import type { MachineStatus, WelcomeInfo } from './machineConnection'
import {
  fromRemoteMachine,
  isHostInvokeChannel,
  isHostSendChannel,
  linkStatusOf,
  localRoutedMachine,
  MachineRouter,
  requestedProvider,
  UNKNOWN_MACHINE_MESSAGE
} from './machineRouter'
import type { RemoteMachineLike, RoutedConnection, RoutedMachine } from './machineRouter'
import type { RemoteMachine } from './remoteMachine'

// En compilación: la máquina remota (paso 11) encaja tal cual en el adaptador del router.
type RemoteFits = RemoteMachine extends RemoteMachineLike ? true : false
const remoteFits: RemoteFits = true

const LOCAL = '11111111-1111-4111-8111-111111111111'
const REMOTE = '22222222-2222-4222-8222-222222222222'
const AGENT = '33333333-3333-4333-8333-333333333333'

/** Conexión de mentira: cada `invoke` responde con el canal y la máquina, salvo `host:info`. */
class FakeConnection implements RoutedConnection {
  status: MachineStatus = 'online'
  welcome: WelcomeInfo | null
  readonly invoked: { channel: string; args: readonly unknown[] }[] = []
  readonly sent: { channel: string; args: readonly unknown[] }[] = []
  private readonly events = new Set<(channel: HostEventChannel, payload: unknown) => void>()
  private readonly statuses = new Set<(status: MachineStatus) => void>()
  closed = false

  constructor(
    readonly machineId: string,
    private readonly kind: string | null = 'laptop'
  ) {
    this.welcome = {
      protocol: 1,
      machineId,
      machineName: machineId === LOCAL ? 'Portátil' : 'Torre',
      platform: 'win32',
      hostVersion: '1.0.0',
      claudeVersion: null,
      now: 0,
      scope: 'full',
      caps: []
    }
  }

  async invoke(channel: string, args: readonly unknown[]): Promise<IpcResult<unknown>> {
    this.invoked.push({ channel, args })
    if (channel === HOST_INVOKE.hostMachineKind) return { ok: true, value: this.kind }
    return { ok: true, value: `${this.machineId}:${channel}` }
  }

  send(channel: string, args: readonly unknown[]): boolean {
    this.sent.push({ channel, args })
    return true
  }

  subscribe(): void {}
  unsubscribe(): void {}

  onEvent(listener: (channel: HostEventChannel, payload: unknown) => void): () => void {
    this.events.add(listener)
    return () => this.events.delete(listener)
  }

  onBuffer(): () => void {
    return () => undefined
  }

  onStatus(listener: (status: MachineStatus) => void): () => void {
    this.statuses.add(listener)
    return () => this.statuses.delete(listener)
  }

  async close(): Promise<void> {
    this.closed = true
  }

  emit(channel: HostEventChannel, payload: unknown): void {
    for (const listener of [...this.events]) listener(channel, payload)
  }

  setStatus(status: MachineStatus): void {
    this.status = status
    for (const listener of [...this.statuses]) listener(status)
  }

  get listenerCount(): number {
    return this.events.size + this.statuses.size
  }
}

function fakeTerminals() {
  return {
    getBuffer: vi.fn(async (kind: string, id: string) => ({ seq: 1, data: `${kind}:${id}`, epoch: 'e' })),
    release: vi.fn(),
    dispose: vi.fn()
  }
}

function setup() {
  const events: { machineId: string; channel: string; payload: unknown }[] = []
  const lists: MachineInfo[][] = []
  const terminals = new Map<RoutedConnection, ReturnType<typeof fakeTerminals>>()
  const router = new MachineRouter({
    emitEvent: (machineId, channel, payload) => events.push({ machineId, channel, payload }),
    emitMachines: (machines) => lists.push(machines),
    createTerminals: (connection) => {
      const bridge = fakeTerminals()
      terminals.set(connection, bridge)
      return bridge as never
    }
  })
  return { router, events, lists, terminals }
}

/** Una remota de mentira con la forma de `RemoteMachine`. */
function fakeRemote(connection: FakeConnection, status: MachineLinkStatus = 'online') {
  const listeners = new Set<(status: MachineLinkStatus) => void>()
  const remote = {
    machineId: connection.machineId,
    connection,
    status,
    lastSeenAt: 1_000 as number | null,
    record: {
      name: 'Torre de casa',
      address: 'torre.tail1234.ts.net',
      port: 47100,
      deviceId: 'visor-1',
      collapsed: false,
      hiddenSpaces: ['s-oculto'] as string[],
      disconnectedAt: null as number | null,
      icon: null as MachineIconId | null,
      hostIcon: null as MachineIconId | null
    },
    message: null as string | null,
    onStatusChange(listener: (s: MachineLinkStatus) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: vi.fn(async () => undefined),
    set(next: MachineLinkStatus) {
      remote.status = next
      for (const listener of [...listeners]) listener(next)
    }
  }
  return remote
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('MachineRouter', () => {
  it('la remota de verdad encaja en el adaptador', () => {
    expect(remoteFits).toBe(true)
  })

  it('cada llamada va a la máquina de su machineId', async () => {
    const { router } = setup()
    const local = new FakeConnection(LOCAL)
    const remote = new FakeConnection(REMOTE)
    router.add(localRoutedMachine(local as never, { machineId: LOCAL, fallbackName: 'x' }))
    router.add(fromRemoteMachine(fakeRemote(remote)))

    expect(await router.invoke(LOCAL, HOST_INVOKE.agentsList, [])).toEqual({ ok: true, value: `${LOCAL}:agents:list` })
    expect(await router.invoke(REMOTE, HOST_INVOKE.agentsList, [])).toEqual({ ok: true, value: `${REMOTE}:agents:list` })
    router.send(REMOTE, HOST_SEND.agentWrite, ['a', 'hola'])
    expect(remote.sent).toEqual([{ channel: HOST_SEND.agentWrite, args: ['a', 'hola'] }])
    expect(local.sent).toEqual([])
  })

  it('lanzar: sin provider o con Claude va siempre; un proveedor desconocido no sale', async () => {
    const { router } = setup()
    const remote = new FakeConnection(REMOTE) // anfitrión antiguo: su `welcome` no trae `providers`
    router.add(fromRemoteMachine(fakeRemote(remote)))
    const request = { projectPath: 'C:\\dev\\a', title: 'A', kind: 'claude', worktree: false }
    expect((await router.invoke(REMOTE, HOST_INVOKE.agentLaunch, [request])).ok).toBe(true)
    expect((await router.invoke(REMOTE, HOST_INVOKE.agentLaunch, [{ ...request, provider: 'claude' }])).ok).toBe(true)
    expect(await router.invoke(REMOTE, HOST_INVOKE.agentLaunch, [{ ...request, provider: 'codex' }])).toEqual({
      ok: false,
      error: 'Proveedor no válido.'
    })
    // Grok sí lo conoce esta versión, pero un anfitrión antiguo (sin `providers`) lanzaría Claude.
    expect((await router.invoke(REMOTE, HOST_INVOKE.agentLaunch, [{ ...request, provider: 'grok' }])).ok).toBe(false)
    expect(remote.invoked.filter((c) => c.channel === HOST_INVOKE.agentLaunch)).toHaveLength(2)
  })

  it('instalar Grok: solo en un anfitrión que anuncie la tarea (`install-grok` en caps)', async () => {
    const { router } = setup()
    const remote = new FakeConnection(REMOTE) // anfitrión antiguo: sin `caps` con `install-grok`
    router.add(fromRemoteMachine(fakeRemote(remote)))
    expect(await router.invoke(REMOTE, HOST_INVOKE.setupRun, ['install-grok', 80, 24])).toEqual({
      ok: false,
      error: 'Esa máquina no puede instalar Grok desde aquí: actualiza Orquesta en ella.'
    })
    expect((await router.invoke(REMOTE, HOST_INVOKE.setupRun, ['install-claude', 80, 24])).ok).toBe(true)
    if (remote.welcome) remote.welcome = { ...remote.welcome, caps: ['install-grok'] }
    expect((await router.invoke(REMOTE, HOST_INVOKE.setupRun, ['install-grok', 80, 24])).ok).toBe(true)
    expect(remote.invoked.filter((c) => c.channel === HOST_INVOKE.setupRun)).toHaveLength(2)
  })

  it('requestedProvider: sin provider, Claude; uno que esta versión no conoce, null', () => {
    expect(requestedProvider({})).toBe('claude')
    expect(requestedProvider(undefined)).toBe('claude')
    expect(requestedProvider({ provider: 'claude' })).toBe('claude')
    expect(requestedProvider({ provider: 'grok' })).toBe('grok')
    expect(requestedProvider({ provider: 'codex' })).toBeNull()
    expect(requestedProvider({ provider: 7 })).toBeNull()
  })

  it('máquina desconocida o canal que no es del anfitrión: error, sin llamar a nadie', async () => {
    const { router } = setup()
    const local = new FakeConnection(LOCAL)
    router.add(localRoutedMachine(local as never, { machineId: LOCAL, fallbackName: 'x' }))
    const before = local.invoked.length
    expect(await router.invoke('otra', HOST_INVOKE.agentsList, [])).toEqual({ ok: false, error: UNKNOWN_MACHINE_MESSAGE })
    expect(await router.invoke(LOCAL, 'app:info' as HostInvokeChannel, [])).toEqual({ ok: false, error: 'Canal no permitido' })
    router.send('otra', HOST_SEND.agentWrite, ['a', 'x'])
    expect(local.invoked.length).toBe(before)
    expect(local.sent).toEqual([])
  })

  it('los buffers de terminal salen del puente de esa máquina', async () => {
    const { router, terminals } = setup()
    const local = new FakeConnection(LOCAL)
    const remote = new FakeConnection(REMOTE)
    router.add(localRoutedMachine(local as never, { machineId: LOCAL, fallbackName: 'x' }))
    router.add(fromRemoteMachine(fakeRemote(remote)))
    expect(await router.invoke(REMOTE, HOST_INVOKE.agentBuffer, [AGENT])).toEqual({
      ok: true,
      value: { seq: 1, data: `agent:${AGENT}`, epoch: 'e' }
    })
    expect(terminals.get(remote)?.getBuffer).toHaveBeenCalledWith('agent', AGENT)
    expect(terminals.get(local)?.getBuffer).not.toHaveBeenCalled()
  })

  it('los eventos salen marcados con su máquina; un servidor borrado suelta su terminal', () => {
    const { router, events, terminals } = setup()
    const local = new FakeConnection(LOCAL)
    const remote = new FakeConnection(REMOTE)
    router.add(localRoutedMachine(local as never, { machineId: LOCAL, fallbackName: 'x' }))
    router.add(fromRemoteMachine(fakeRemote(remote)))
    const heard: string[] = []
    router.onEvent((machineId, channel) => heard.push(`${machineId}:${channel}`))

    remote.emit(HOST_EVENT.agentUpdate, { id: 1 })
    local.emit(HOST_EVENT.serverRemoved, 's1')
    expect(events).toEqual([
      { machineId: REMOTE, channel: HOST_EVENT.agentUpdate, payload: { id: 1 } },
      { machineId: LOCAL, channel: HOST_EVENT.serverRemoved, payload: 's1' }
    ])
    expect(heard).toEqual([`${REMOTE}:${HOST_EVENT.agentUpdate}`, `${LOCAL}:${HOST_EVENT.serverRemoved}`])
    expect(terminals.get(local)?.release).toHaveBeenCalledWith('proc', 's1')
    expect(terminals.get(remote)?.release).not.toHaveBeenCalled()
  })

  it('este equipo cambia de nombre (`machine:renamed`): la lista lo dice al momento y el welcome siguiente manda', () => {
    const { router, lists } = setup()
    const local = new FakeConnection(LOCAL)
    const remote = new FakeConnection(REMOTE)
    router.add(localRoutedMachine(local as never, { machineId: LOCAL, fallbackName: 'x' }))
    router.add(fromRemoteMachine(fakeRemote(remote)))
    lists.length = 0

    local.emit(HOST_EVENT.machineRenamed, { machineId: LOCAL, name: 'Torre del salón' })
    expect(lists).toHaveLength(1)
    expect(router.info(LOCAL)?.name).toBe('Torre del salón')
    // Repetido, de otra máquina, vacío o sin forma: nada.
    local.emit(HOST_EVENT.machineRenamed, { machineId: LOCAL, name: 'Torre del salón' })
    local.emit(HOST_EVENT.machineRenamed, { machineId: REMOTE, name: 'Otra' })
    local.emit(HOST_EVENT.machineRenamed, { machineId: LOCAL, name: '  ' })
    local.emit(HOST_EVENT.machineRenamed, 'Torre')
    expect(lists).toHaveLength(1)
    // El de una remota no toca su nombre (el que le dio este visor).
    remote.emit(HOST_EVENT.machineRenamed, { machineId: REMOTE, name: 'Otra' })
    expect(router.info(REMOTE)?.name).toBe('Torre de casa')
    expect(lists).toHaveLength(1)

    // Al reconectar, el welcome nuevo ya trae el nombre de ahora (aunque lo cambiaran por otro lado).
    local.setStatus('offline')
    local.welcome = { ...local.welcome!, machineName: 'Torre renombrada' }
    local.setStatus('online')
    expect(router.info(LOCAL)?.name).toBe('Torre renombrada')
  })

  it('icono: el que eligió su dueño (welcome) o el de su tipo; `machine:icon-changed` al momento y el welcome manda', async () => {
    const { router, lists } = setup()
    const local = new FakeConnection(LOCAL, 'laptop')
    local.welcome = { ...local.welcome!, machineIcon: 'nas' }
    const remote = new FakeConnection(REMOTE, 'server')
    router.add(localRoutedMachine(local as never, { machineId: LOCAL, fallbackName: 'x' }))
    router.add(fromRemoteMachine(fakeRemote(remote)))
    await flush()
    expect(router.info(LOCAL)).toMatchObject({ icon: 'nas', hostIcon: 'nas', kind: 'laptop' })
    // Un anfitrión sin icono (o anterior a él): el de su tipo.
    expect(router.info(REMOTE)).toMatchObject({ icon: 'server', hostIcon: null })
    lists.length = 0

    local.emit(HOST_EVENT.machineIconChanged, { machineId: LOCAL, icon: 'tower' })
    expect(lists).toHaveLength(1)
    expect(router.info(LOCAL)).toMatchObject({ icon: 'tower', hostIcon: 'tower' })
    // Repetido, de otra máquina o sin forma: nada.
    local.emit(HOST_EVENT.machineIconChanged, { machineId: LOCAL, icon: 'tower' })
    local.emit(HOST_EVENT.machineIconChanged, { machineId: REMOTE, icon: 'cloud' })
    local.emit(HOST_EVENT.machineIconChanged, 'cloud')
    local.emit(HOST_EVENT.machineIconChanged, null)
    expect(lists).toHaveLength(1)
    // Restablecido: el de su tipo. Uno que no se conoce (de una versión más nueva) cuenta igual.
    local.emit(HOST_EVENT.machineIconChanged, { machineId: LOCAL, icon: null })
    expect(router.info(LOCAL)).toMatchObject({ icon: 'laptop', hostIcon: null })
    local.emit(HOST_EVENT.machineIconChanged, { machineId: LOCAL, icon: 'cloud' })
    local.emit(HOST_EVENT.machineIconChanged, { machineId: LOCAL, icon: 'robot' })
    expect(router.info(LOCAL)).toMatchObject({ icon: 'laptop', hostIcon: null })

    // El de una remota también llega (su anfitrión lo manda a todos sus visores).
    remote.emit(HOST_EVENT.machineIconChanged, { machineId: REMOTE, icon: 'mini-pc' })
    expect(router.info(REMOTE)).toMatchObject({ icon: 'mini-pc', hostIcon: 'mini-pc' })

    // Al reconectar, el welcome nuevo ya trae el de ahora (aunque lo cambiaran por otro lado).
    local.setStatus('offline')
    local.welcome = { ...local.welcome!, machineIcon: 'board' }
    local.setStatus('online')
    expect(router.info(LOCAL)).toMatchObject({ icon: 'board', hostIcon: 'board' })
    local.setStatus('offline')
    local.welcome = { ...local.welcome!, machineIcon: 'robot' }
    local.setStatus('online')
    expect(router.info(LOCAL)).toMatchObject({ icon: 'laptop', hostIcon: null })
  })

  it('icono de una remota: el que le puso este visor manda; sin conexión todavía, el último guardado de su dueño', async () => {
    const { router } = setup()
    const connection = new FakeConnection(REMOTE, 'desktop')
    connection.welcome = { ...connection.welcome!, machineIcon: 'nas' }
    const fake = fakeRemote(connection)
    fake.record.icon = 'tower'
    fake.record.hostIcon = 'cloud'
    router.add(fromRemoteMachine(fake))
    await flush()
    // Conectada: el de su welcome (no el guardado), pero manda el de este visor.
    expect(router.info(REMOTE)).toMatchObject({ icon: 'tower', hostIcon: 'nas', remote: { icon: 'tower' } })
    connection.emit(HOST_EVENT.machineIconChanged, { machineId: REMOTE, icon: 'server' })
    expect(router.info(REMOTE)).toMatchObject({ icon: 'tower', hostIcon: 'server' })
    // Sin el de este visor (`refresh()` tras guardarlo), el de su dueño.
    fake.record.icon = null
    router.refresh()
    expect(router.info(REMOTE)).toMatchObject({ icon: 'server', hostIcon: 'server', remote: { icon: null } })

    // Una que aún no ha hablado con este visor: lo guardado; sin nada guardado, el de sobremesa (tipo sin saber).
    const { router: other } = setup()
    const offline = new FakeConnection(REMOTE)
    offline.welcome = null
    const stored = fakeRemote(offline, 'offline')
    stored.record.hostIcon = 'cloud'
    other.add(fromRemoteMachine(stored))
    await flush()
    expect(other.info(REMOTE)).toMatchObject({ kind: null, icon: 'cloud', hostIcon: 'cloud' })
    stored.record.hostIcon = null
    other.refresh()
    expect(other.info(REMOTE)).toMatchObject({ icon: 'desktop', hostIcon: null })
  })

  it('las capacidades del welcome llegan en hostCaps; sin ninguna, no va el campo', async () => {
    const { router } = setup()
    const connection = new FakeConnection(REMOTE)
    router.add(fromRemoteMachine(fakeRemote(connection)))
    await flush()
    expect(router.info(REMOTE)).not.toHaveProperty('hostCaps')
    if (connection.welcome) connection.welcome = { ...connection.welcome, caps: ['config-levels', 'otra'] }
    router.refresh()
    expect(router.info(REMOTE)?.hostCaps).toEqual(['config-levels', 'otra'])
    connection.welcome = null
    router.refresh()
    expect(router.info(REMOTE)).not.toHaveProperty('hostCaps')
  })

  it('un tipo que no se conoce (anfitrión más nuevo) no deja sin icono', async () => {
    const { router } = setup()
    router.add(fromRemoteMachine(fakeRemote(new FakeConnection(REMOTE, 'tablet'))))
    await flush()
    expect(router.info(REMOTE)).toMatchObject({ icon: 'desktop', hostIcon: null })
  })

  it('la lista: este equipo primero, con su nombre, sistema y tipo (de host:info)', async () => {
    const { router, lists } = setup()
    const remote = new FakeConnection(REMOTE, 'server')
    const local = new FakeConnection(LOCAL, 'laptop')
    router.add(fromRemoteMachine(fakeRemote(remote)))
    router.add(localRoutedMachine(local as never, { machineId: LOCAL, fallbackName: 'x', now: () => 5, collapsed: () => true }))
    await flush()
    expect(router.localMachineId).toBe(LOCAL)
    expect(router.list()).toEqual([
      {
        machineId: LOCAL,
        name: 'Portátil',
        kind: 'laptop',
        icon: 'laptop',
        hostIcon: null,
        platform: 'win32',
        isLocal: true,
        status: 'online',
        lastSeenAt: 5,
        hostVersion: '1.0.0',
        claudeVersion: null,
        collapsed: true,
        remote: null
      },
      {
        machineId: REMOTE,
        name: 'Torre de casa',
        kind: 'server',
        icon: 'server',
        hostIcon: null,
        platform: 'win32',
        isLocal: false,
        status: 'online',
        lastSeenAt: 1_000,
        hostVersion: '1.0.0',
        claudeVersion: null,
        collapsed: false,
        remote: {
          address: 'torre.tail1234.ts.net',
          deviceId: 'visor-1',
          hiddenSpaces: ['s-oculto'],
          icon: null,
          disconnectedAt: null,
          message: null
        }
      }
    ])
    expect(router.info(REMOTE)?.name).toBe('Torre de casa')
    expect(router.info('otra')).toBeNull()
    // Cada cambio manda la lista entera.
    expect(lists.at(-1)).toEqual(router.list())
  })

  it('los cambios de estado llegan con su máquina y mandan la lista; al conectar, pide el tipo', async () => {
    const { router, lists } = setup()
    const remote = new FakeConnection(REMOTE)
    const fake = fakeRemote(remote, 'connecting')
    router.add(fromRemoteMachine(fake))
    await flush()
    expect(remote.invoked.filter((c) => c.channel === HOST_INVOKE.hostMachineKind)).toHaveLength(0)
    const statuses: string[] = []
    router.onStatus((machineId, status) => statuses.push(`${machineId}:${status}`))

    fake.set('online')
    await flush()
    expect(statuses).toEqual([`${REMOTE}:online`])
    expect(remote.invoked.filter((c) => c.channel === HOST_INVOKE.hostMachineKind)).toHaveLength(1)
    expect(lists.at(-1)?.[0]).toMatchObject({ status: 'online', kind: 'laptop' })

    fake.set('offline')
    expect(lists.at(-1)?.[0]).toMatchObject({ status: 'offline', kind: 'laptop' })
  })

  it('quitar una máquina suelta sus oyentes, cierra su conexión y ya no encamina', async () => {
    const { router, lists, terminals } = setup()
    const remote = new FakeConnection(REMOTE)
    const fake = fakeRemote(remote)
    router.add(fromRemoteMachine(fake))
    await router.remove(REMOTE)
    expect(fake.close).toHaveBeenCalled()
    expect(remote.listenerCount).toBe(0)
    expect(terminals.get(remote)?.dispose).toHaveBeenCalled()
    expect(router.has(REMOTE)).toBe(false)
    expect(lists.at(-1)).toEqual([])
    expect(await router.invoke(REMOTE, HOST_INVOKE.agentsList, [])).toEqual({ ok: false, error: UNKNOWN_MACHINE_MESSAGE })
  })

  it('añadir otra con el mismo machineId sustituye a la anterior (sin duplicarla)', () => {
    const { router, events } = setup()
    const first = new FakeConnection(REMOTE)
    const second = new FakeConnection(REMOTE)
    router.add(fromRemoteMachine(fakeRemote(first)))
    router.add(fromRemoteMachine(fakeRemote(second)))
    expect(router.list()).toHaveLength(1)
    first.emit(HOST_EVENT.agentUpdate, 'viejo')
    second.emit(HOST_EVENT.agentUpdate, 'nuevo')
    expect(events.map((e) => e.payload)).toEqual(['nuevo'])
  })

  it('una remota: dirección con su puerto si no es el de siempre, mensaje y cambios guardados con refresh()', () => {
    const { router, lists } = setup()
    const fake = fakeRemote(new FakeConnection(REMOTE), 'auth-failed')
    fake.record.port = 47200
    fake.message = 'Vuelve a emparejarla'
    router.add(fromRemoteMachine(fake))
    expect(lists.at(-1)?.[0]?.remote).toMatchObject({ address: 'torre.tail1234.ts.net:47200', message: 'Vuelve a emparejarla' })

    // Lo que cambia en `machines.json` no avisa al router: `refresh()` manda la lista nueva.
    const sent = lists.length
    fake.record.name = 'Torre'
    fake.record.collapsed = true
    fake.record.hiddenSpaces = []
    router.refresh()
    expect(lists).toHaveLength(sent + 1)
    expect(lists.at(-1)?.[0]).toMatchObject({ name: 'Torre', collapsed: true, remote: { hiddenSpaces: [] } })
  })

  it('una remota sin conexión: sin pedir el tipo; al volver, lo pide y manda la lista', async () => {
    const { router, lists } = setup()
    const connection = new FakeConnection(REMOTE, 'desktop')
    const fake = fakeRemote(connection, 'offline')
    router.add(fromRemoteMachine(fake))
    await flush()
    expect(lists.at(-1)?.[0]).toMatchObject({ status: 'offline', kind: null, lastSeenAt: 1_000 })
    fake.set('online')
    await flush()
    expect(lists.at(-1)?.[0]).toMatchObject({ status: 'online', kind: 'desktop' })
  })

  it('un oyente que lanza no corta a los demás', () => {
    const { router, events } = setup()
    const local = new FakeConnection(LOCAL)
    router.add(localRoutedMachine(local as never, { machineId: LOCAL, fallbackName: 'x' }))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    router.onEvent(() => {
      throw new Error('roto')
    })
    local.emit(HOST_EVENT.agentUpdate, 1)
    expect(events).toHaveLength(1)
    errors.mockRestore()
  })
})

describe('máquina de esta ventana', () => {
  it('nombre del welcome (o el de reserva) y lastSeenAt: ahora si está conectada; si no, la última vez', () => {
    let now = 10
    const connection = new FakeConnection(LOCAL)
    const machine: RoutedMachine = localRoutedMachine(connection as never, {
      machineId: LOCAL,
      fallbackName: 'Reserva',
      now: () => now
    })
    expect(machine.isLocal).toBe(true)
    expect(machine.name).toBe('Portátil')
    expect(machine.lastSeenAt).toBe(10)
    now = 20
    connection.setStatus('offline')
    now = 30
    expect(machine.status).toBe('offline')
    expect(machine.lastSeenAt).toBe(20)
    connection.welcome = null
    expect(machine.name).toBe('Reserva')
  })

  it('nunca conectada: sin lastSeenAt', () => {
    const connection = new FakeConnection(LOCAL)
    connection.status = 'connecting'
    const machine = localRoutedMachine(connection as never, { machineId: LOCAL, fallbackName: 'x' })
    expect(machine.status).toBe('connecting')
    expect(machine.lastSeenAt).toBeNull()
  })
})

describe('canales y estados', () => {
  it('solo los canales del anfitrión pasan por el router', () => {
    expect(isHostInvokeChannel(HOST_INVOKE.agentsList)).toBe(true)
    expect(isHostInvokeChannel('app:info')).toBe(false)
    expect(isHostInvokeChannel(42)).toBe(false)
    expect(isHostSendChannel(HOST_SEND.agentWrite)).toBe(true)
    expect(isHostSendChannel(HOST_INVOKE.agentsList)).toBe(false)
  })

  it('estado de la conexión en términos de la lista', () => {
    expect(linkStatusOf('idle')).toBe('connecting')
    expect(linkStatusOf('connecting')).toBe('connecting')
    expect(linkStatusOf('online')).toBe('online')
    expect(linkStatusOf('auth-failed')).toBe('auth-failed')
    expect(linkStatusOf('closed')).toBe('disconnected')
  })
})
