// Las máquinas de una ventana y el camino de cada llamada a la suya: la de esta ventana (por su endpoint local,
// `localRoutedMachine`) y las emparejadas (por Tailscale, `fromRemoteMachine`; las lleva `remoteMachines.ts`).
//
// - Cada máquina es una conexión del protocolo (`MachineConnection`) con su `TerminalBridge` (buffers de terminal por
//   suscripción) y su `LocalHost` (`createLocalHost`: los canales del anfitrión, con los buffers resueltos aquí).
// - `invoke` y `send` van a la máquina de ese `machineId`; solo canales de `HOST_INVOKE`/`HOST_SEND` (los de ámbito
//   `local` nunca pasan por aquí: los usa el main de la ventana con su propia máquina).
// - Los eventos de cada anfitrión salen marcados con su `machineId` (`emitEvent`), también los datos de terminal que
//   saca el puente de un `buf` no pedido.
// - La lista (`list`, `emitMachines`): este equipo primero y después en el orden en que se añadieron, con su estado,
//   cuándo se vio por última vez, el sistema y las versiones (del `welcome`), el tipo (de `host:machine-kind`, que se
//   pide al conectar), si está plegada y, de las remotas, lo guardado en `machines.json` (nunca el token). Lo que
//   cambia fuera del router (un nombre, el plegado) se manda con `refresh()`.
// - El nombre de este equipo es el de su `welcome`; si se cambia (`machine:renamed`, que su anfitrión solo manda a los
//   visores locales), el nuevo vale hasta el siguiente `welcome`, que ya lo trae.
// - El icono que eligió el dueño de cada máquina (`hostIcon`), igual: el de su `welcome` (o, de una remota que aún no
//   ha conectado, el guardado en `machines.json`) y, si cambia (`machine:icon-changed`, que va a todos sus visores),
//   el nuevo hasta el siguiente `welcome`. El que se enseña (`icon`) es el que le puso este visor a una remota, si no
//   ese, y si no, el de su tipo (`resolveMachineIcon`).
//
// No usa Electron.

import { HOST_EVENT, HOST_INVOKE, HOST_SEND } from '@shared/ipc'
import type { HostEventChannel, HostInvokeChannel, HostSendChannel, IpcResult } from '@shared/ipc'
import { parseMachineIcon, parseMachineIconChoice, resolveMachineIcon } from '@shared/machineIcons'
import { agentProvider, hostAcceptsProvider, isProviderId, PROVIDER_INFO } from '@shared/providers'
import type { ProviderId } from '@shared/providers'
import type {
  MachineIconId,
  MachineInfo,
  MachineKind,
  MachineLinkStatus,
  Platform,
  RemoteMachineInfo
} from '@shared/types'
import { CAP_INSTALL_GROK } from '@shared/protocol'
import { parseWelcomeProviders } from '../host/protocolSchemas'
import { formatMachineAddress } from './machineAddress'
import { createLocalHost } from './localHost'
import type { LocalHost } from './localHost'
import type { MachineConnection, MachineStatus } from './machineConnection'
import { TerminalBridge } from './terminalBridge'
import type { TerminalChannel } from './terminalBridge'

/** Lo que el router usa de la conexión de una máquina. */
export type RoutedConnection = Pick<
  MachineConnection,
  'invoke' | 'send' | 'subscribe' | 'unsubscribe' | 'onEvent' | 'onBuffer' | 'onStatus' | 'status' | 'welcome'
>

/**
 * Una máquina para el router: la de esta ventana (`localRoutedMachine`) o una remota (`fromRemoteMachine`). Solo
 * cambia `isLocal`: todo lo demás va por el mismo camino.
 */
export interface RoutedMachine {
  readonly machineId: string
  readonly isLocal: boolean
  readonly connection: RoutedConnection
  readonly status: MachineLinkStatus
  /** Devuelve la baja. */
  onStatusChange(listener: (status: MachineLinkStatus) => void): () => void
  /** Epoch ms de la última vez que estuvo conectada; null si nunca. */
  readonly lastSeenAt: number | null
  /** Nombre visible (el que le dio el usuario o el de su `welcome`). */
  readonly name: string
  /**
   * Icono que eligió su dueño (`icon` de su `host.json`): el de su `welcome` o, de una remota que aún no ha conectado,
   * el guardado. null si ninguno o no se sabe.
   */
  readonly hostIcon: MachineIconId | null
  /** Plegada en la columna izquierda. */
  readonly collapsed: boolean
  /** Lo guardado de una remota (para la interfaz, sin el token); null en la de esta ventana. */
  readonly remote: RemoteMachineInfo | null
  close(): Promise<void>
}

/** Lo que expone la máquina remota (`remoteMachine.ts`) y el router necesita. */
export interface RemoteMachineLike {
  readonly machineId: string
  readonly connection: RoutedConnection
  readonly status: MachineLinkStatus
  onStatusChange(listener: (status: MachineLinkStatus) => void): () => void
  readonly lastSeenAt: number | null
  readonly record: {
    readonly name: string
    readonly address: string
    readonly port: number
    readonly deviceId: string
    readonly collapsed: boolean
    readonly hiddenSpaces: readonly string[]
    readonly disconnectedAt: number | null
    /** El que le puso este visor; null = el de la máquina. */
    readonly icon: MachineIconId | null
    /** El último que eligió su dueño (para enseñarlo sin conexión). */
    readonly hostIcon: MachineIconId | null
  }
  /** Qué hacer cuando no se conecta sola; null si nada. */
  readonly message: string | null
  close(): Promise<void>
}

/** Lo de una remota para la interfaz. */
export function remoteInfoOf(remote: Pick<RemoteMachineLike, 'record' | 'message'>): RemoteMachineInfo {
  const { record } = remote
  return {
    address: formatMachineAddress(record.address, record.port),
    deviceId: record.deviceId,
    hiddenSpaces: [...record.hiddenSpaces],
    icon: record.icon,
    disconnectedAt: record.disconnectedAt,
    message: remote.message
  }
}

/** Una máquina remota tal cual para el router. */
export function fromRemoteMachine(remote: RemoteMachineLike): RoutedMachine {
  return {
    get collapsed() {
      return remote.record.collapsed
    },
    get remote() {
      return remoteInfoOf(remote)
    },
    get machineId() {
      return remote.machineId
    },
    isLocal: false,
    get connection() {
      return remote.connection
    },
    get status() {
      return remote.status
    },
    onStatusChange: (listener) => remote.onStatusChange(listener),
    get lastSeenAt() {
      return remote.lastSeenAt
    },
    get name() {
      return remote.record.name
    },
    get hostIcon() {
      // Conectada alguna vez en esta sesión: lo que dijo su `welcome`; si no, lo último guardado.
      const welcome = remote.connection.welcome
      return welcome ? parseMachineIcon(welcome.machineIcon) : remote.record.hostIcon
    },
    close: () => remote.close()
  }
}

/** El estado de la conexión con el anfitrión de esta máquina, en los términos de la lista de máquinas. */
export function linkStatusOf(status: MachineStatus): MachineLinkStatus {
  switch (status) {
    case 'idle':
    case 'connecting':
      return 'connecting'
    case 'online':
      return 'online'
    case 'offline':
      return 'offline'
    case 'auth-failed':
      return 'auth-failed'
    case 'incompatible':
      return 'incompatible'
    case 'closed':
      return 'disconnected'
  }
}

/**
 * La máquina de esta ventana sobre su conexión local. Su nombre es el del último `welcome` (o `fallbackName`); la
 * conexión, sus reintentos y sus paradas los lleva `LocalMachine`.
 */
export function localRoutedMachine(
  connection: RoutedConnection & Pick<MachineConnection, 'close'>,
  options: { machineId: string; fallbackName: string; now?: () => number; collapsed?: () => boolean }
): RoutedMachine {
  const collapsed = options.collapsed ?? (() => false)
  const now = options.now ?? (() => Date.now())
  let lastSeenAt: number | null = connection.status === 'online' ? now() : null
  // Se lleva la cuenta aquí (antes que los oyentes de fuera) para que `lastSeenAt` esté al día al avisar.
  connection.onStatus((status) => {
    if (status === 'online' || lastSeenAt !== null) lastSeenAt = now()
  })
  return {
    machineId: options.machineId,
    isLocal: true,
    connection,
    get status() {
      return linkStatusOf(connection.status)
    },
    onStatusChange: (listener) => connection.onStatus((status) => listener(linkStatusOf(status))),
    get lastSeenAt() {
      return connection.status === 'online' ? now() : lastSeenAt
    },
    get name() {
      return connection.welcome?.machineName ?? options.fallbackName
    },
    get hostIcon() {
      return parseMachineIcon(connection.welcome?.machineIcon)
    },
    get collapsed() {
      return collapsed()
    },
    remote: null,
    close: () => connection.close()
  }
}

export const UNKNOWN_MACHINE_MESSAGE = 'Esa máquina ya no está en la lista.'

const HOST_INVOKE_CHANNELS = new Set<string>(Object.values(HOST_INVOKE))
const HOST_SEND_CHANNELS = new Set<string>(Object.values(HOST_SEND))

export function isHostInvokeChannel(channel: unknown): channel is HostInvokeChannel {
  return typeof channel === 'string' && HOST_INVOKE_CHANNELS.has(channel)
}

export function isHostSendChannel(channel: unknown): channel is HostSendChannel {
  return typeof channel === 'string' && HOST_SEND_CHANNELS.has(channel)
}

export interface MachineRouterOptions {
  /** A la ventana: un evento del anfitrión de esa máquina. */
  emitEvent(machineId: string, channel: HostEventChannel, payload: unknown): void
  /** A la ventana: la lista entera, cada vez que cambia algo. */
  emitMachines(machines: MachineInfo[]): void
  /** Solo pruebas: el puente de terminales de cada máquina. */
  createTerminals?(connection: RoutedConnection, emit: TerminalEmit): Pick<TerminalBridge, 'getBuffer' | 'release' | 'dispose'>
}

type TerminalEmit = (channel: TerminalChannel, payload: unknown) => void

interface Entry {
  machine: RoutedMachine
  host: LocalHost
  terminals: Pick<TerminalBridge, 'getBuffer' | 'release' | 'dispose'>
  kind: MachineKind | null
  /** Nombre nuevo de este equipo (`machine:renamed`) hasta el siguiente `welcome`; null si no ha cambiado. */
  renamed: string | null
  /** Icono nuevo que eligió su dueño (`machine:icon-changed`) hasta el siguiente `welcome`; null si no ha cambiado. */
  iconChanged: { icon: MachineIconId | null } | null
  disposers: (() => void)[]
}

/** El nombre de un `machine:renamed` de esa máquina; null si no es suyo o no se entiende. */
function renamedName(payload: unknown, machineId: string): string | null {
  if (typeof payload !== 'object' || payload === null) return null
  const { machineId: id, name } = payload as { machineId?: unknown; name?: unknown }
  if (id !== machineId || typeof name !== 'string' || name.trim() === '') return null
  return name.trim()
}

type EventListener = (machineId: string, channel: HostEventChannel, payload: unknown) => void
type StatusListener = (machineId: string, status: MachineLinkStatus) => void

export class MachineRouter {
  private readonly entries = new Map<string, Entry>()
  private readonly eventListeners = new Set<EventListener>()
  private readonly statusListeners = new Set<StatusListener>()

  constructor(private readonly options: MachineRouterOptions) {}

  /** Añade una máquina (o sustituye la que tenga ese `machineId`). */
  add(machine: RoutedMachine): void {
    const previous = this.entries.get(machine.machineId)
    if (previous) this.detach(previous)
    const { machineId, connection } = machine
    const emitTerminal: TerminalEmit = (channel, payload) => this.forward(machineId, channel, payload)
    const terminals = this.options.createTerminals
      ? this.options.createTerminals(connection, emitTerminal)
      : new TerminalBridge({ connection, emit: emitTerminal, keepOnDisconnect: !machine.isLocal })
    const entry: Entry = {
      machine,
      host: createLocalHost(connection, terminals),
      terminals,
      kind: null,
      renamed: null,
      iconChanged: null,
      disposers: []
    }
    entry.disposers.push(
      connection.onEvent((channel, payload) => {
        this.forward(machineId, channel, payload)
        // Un servidor borrado ya no manda nada: se deja de seguir su terminal.
        if (channel === HOST_EVENT.serverRemoved && typeof payload === 'string') terminals.release('proc', payload)
        if (channel === HOST_EVENT.machineRenamed && machine.isLocal) this.onRenamed(entry, payload)
        // El icono, de cualquier máquina (su anfitrión lo manda a todos sus visores).
        if (channel === HOST_EVENT.machineIconChanged) this.onIconChanged(entry, payload)
      }),
      machine.onStatusChange((status) => this.statusChanged(entry, status))
    )
    this.entries.set(machineId, entry)
    if (machine.status === 'online') void this.fetchKind(entry)
    this.changed()
  }

  /** Quita la máquina de la lista y cierra su conexión. */
  async remove(machineId: string): Promise<void> {
    const entry = this.entries.get(machineId)
    if (!entry) return
    this.detach(entry)
    this.entries.delete(machineId)
    this.changed()
    await entry.machine.close()
  }

  has(machineId: string): boolean {
    return this.entries.has(machineId)
  }

  /** La máquina tal como la ve la interfaz; null si no está. */
  info(machineId: string): MachineInfo | null {
    const entry = this.entries.get(machineId)
    return entry ? this.infoOf(entry) : null
  }

  /** Vuelve a mandar la lista: algo de una máquina cambió fuera del router (su nombre, el plegado, los spaces ocultos). */
  refresh(): void {
    this.changed()
  }

  /** `machineId` de la máquina de esta ventana; null si aún no está. */
  get localMachineId(): string | null {
    for (const entry of this.entries.values()) if (entry.machine.isLocal) return entry.machine.machineId
    return null
  }

  /** Las máquinas: este equipo primero y las demás en el orden en que se añadieron. */
  list(): MachineInfo[] {
    const entries = [...this.entries.values()]
    const ordered = [...entries.filter((e) => e.machine.isLocal), ...entries.filter((e) => !e.machine.isLocal)]
    return ordered.map((entry) => this.infoOf(entry))
  }

  /** Canal con respuesta del anfitrión de esa máquina. Nunca lanza. */
  async invoke(machineId: string, channel: HostInvokeChannel, args: readonly unknown[]): Promise<IpcResult<unknown>> {
    const entry = this.entries.get(machineId)
    if (!entry) return { ok: false, error: UNKNOWN_MACHINE_MESSAGE }
    if (!isHostInvokeChannel(channel)) return { ok: false, error: 'Canal no permitido' }
    if (channel === HOST_INVOKE.agentLaunch || channel === HOST_INVOKE.accountCreateFor) {
      // Un anfitrión antiguo ignoraría `provider` y lanzaría Claude (o no tendría el canal): solo se pide un proveedor
      // que anuncie.
      const launch = channel === HOST_INVOKE.agentLaunch
      const provider = launch ? requestedProvider(args[0]) : isProviderId(args[0]) ? args[0] : null
      if (provider === null) return { ok: false, error: 'Proveedor no válido.' }
      const announced = parseWelcomeProviders(entry.machine.connection.welcome?.providers)
      if (!hostAcceptsProvider(announced, provider)) {
        const what = launch ? 'lanzar agentes' : 'crear cuentas'
        return { ok: false, error: `Esa máquina no puede ${what} de ${PROVIDER_INFO[provider].name}: actualiza Orquesta en ella.` }
      }
    }
    if (channel === HOST_INVOKE.setupRun && args[0] === 'install-grok') {
      // Un anfitrión anterior no conoce la tarea (la rechazaría sin explicar por qué): solo a uno que la anuncie.
      const welcome = entry.machine.connection.welcome
      const caps: unknown[] = Array.isArray(welcome?.caps) ? welcome.caps : []
      if (!caps.includes(CAP_INSTALL_GROK)) {
        return { ok: false, error: 'Esa máquina no puede instalar Grok desde aquí: actualiza Orquesta en ella.' }
      }
    }
    return entry.host.dispatch(channel, args)
  }

  /** Canal sin respuesta del anfitrión de esa máquina (sin conexión, se pierde). */
  send(machineId: string, channel: HostSendChannel, args: readonly unknown[]): void {
    const entry = this.entries.get(machineId)
    if (!entry || !isHostSendChannel(channel)) return
    entry.host.send(channel, args)
  }

  /** Los canales del anfitrión de esa máquina (también los de ámbito `local`, si la conexión lo tiene). */
  host(machineId: string): LocalHost | null {
    return this.entries.get(machineId)?.host ?? null
  }

  /** Eventos de todos los anfitriones, con su máquina (para las notificaciones del sistema). */
  onEvent(listener: EventListener): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  /** Cambios de estado de cada máquina. */
  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  /** Suelta todas las máquinas sin cerrar sus conexiones (eso lo hace quien las creó). */
  dispose(): void {
    for (const entry of this.entries.values()) this.detach(entry)
    this.entries.clear()
    this.eventListeners.clear()
    this.statusListeners.clear()
  }

  // ── Interno ─────────────────────────────────────────────────────────────────────────────────────────────

  private forward(machineId: string, channel: HostEventChannel, payload: unknown): void {
    this.options.emitEvent(machineId, channel, payload)
    for (const listener of [...this.eventListeners]) {
      try {
        listener(machineId, channel, payload)
      } catch (error) {
        console.error('[machines] Error en un oyente de eventos:', error)
      }
    }
  }

  private statusChanged(entry: Entry, status: MachineLinkStatus): void {
    // Una máquina ya quitada (o sustituida) no avisa más.
    if (this.entries.get(entry.machine.machineId) !== entry) return
    if (status === 'online') {
      // El `welcome` nuevo ya trae el nombre y el icono de ahora.
      entry.renamed = null
      entry.iconChanged = null
      void this.fetchKind(entry)
    }
    for (const listener of [...this.statusListeners]) {
      try {
        listener(entry.machine.machineId, status)
      } catch (error) {
        console.error('[machines] Error en un oyente de estado:', error)
      }
    }
    this.changed()
  }

  /** Este equipo cambió de nombre: vale el nuevo hasta el siguiente `welcome`. */
  private onRenamed(entry: Entry, payload: unknown): void {
    if (this.entries.get(entry.machine.machineId) !== entry) return
    const name = renamedName(payload, entry.machine.machineId)
    if (name === null || name === (entry.renamed ?? entry.machine.name)) return
    entry.renamed = name
    this.changed()
  }

  /** Su dueño cambió el icono: vale el nuevo hasta el siguiente `welcome`. */
  private onIconChanged(entry: Entry, payload: unknown): void {
    if (this.entries.get(entry.machine.machineId) !== entry) return
    const choice = parseMachineIconChoice(payload)
    if (!choice || choice.machineId !== entry.machine.machineId || choice.icon === this.hostIconOf(entry)) return
    entry.iconChanged = { icon: choice.icon }
    this.changed()
  }

  /** El icono que eligió su dueño, según lo último que se sabe. */
  private hostIconOf(entry: Entry): MachineIconId | null {
    return entry.iconChanged ? entry.iconChanged.icon : entry.machine.hostIcon
  }

  /** El tipo de máquina lo cuenta su anfitrión en `host:machine-kind` (lo detecta al arrancar). */
  private async fetchKind(entry: Entry): Promise<void> {
    // Un anfitrión anterior a este canal responde con error: se queda sin tipo (icono genérico).
    const result = await entry.host.dispatch(HOST_INVOKE.hostMachineKind, [])
    if (!result.ok || this.entries.get(entry.machine.machineId) !== entry) return
    const kind = result.value
    if (kind === entry.kind) return
    entry.kind = kind
    this.changed()
  }

  private infoOf(entry: Entry): MachineInfo {
    const { machine } = entry
    const welcome = machine.connection.welcome
    const platform: Platform | null = welcome?.platform ?? null
    const hostIcon = this.hostIconOf(entry)
    const remote = machine.remote
    // Solo con alguna (aditivo: sin el campo, ninguna). Un anfitrión antiguo puede no mandar `caps` bien formado.
    const caps = Array.isArray(welcome?.caps) ? welcome.caps.filter((c) => typeof c === 'string') : []
    return {
      machineId: machine.machineId,
      name: entry.renamed ?? machine.name,
      kind: entry.kind,
      icon: resolveMachineIcon(remote?.icon ?? hostIcon, entry.kind),
      hostIcon,
      platform,
      isLocal: machine.isLocal,
      status: machine.status,
      lastSeenAt: machine.lastSeenAt,
      hostVersion: welcome?.hostVersion ?? null,
      claudeVersion: welcome?.claudeVersion ?? null,
      ...(caps.length > 0 ? { hostCaps: caps } : {}),
      collapsed: machine.collapsed,
      remote
    }
  }

  private changed(): void {
    try {
      this.options.emitMachines(this.list())
    } catch (error) {
      console.error('[machines] No se pudo mandar la lista de máquinas:', error)
    }
  }

  private detach(entry: Entry): void {
    for (const dispose of entry.disposers.splice(0)) dispose()
    entry.terminals.dispose()
  }
}

/**
 * Proveedor de una petición de lanzamiento aún sin validar (el resto lo valida el anfitrión con zod): sin `provider`,
 * Claude; null si trae uno que esta versión no conoce (un anfitrión antiguo lo quitaría y lanzaría Claude).
 */
export function requestedProvider(request: unknown): ProviderId | null {
  const raw = typeof request === 'object' && request !== null ? (request as { provider?: unknown }).provider : undefined
  if (raw === undefined) return agentProvider({})
  return isProviderId(raw) ? raw : null
}
