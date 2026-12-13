// Las otras máquinas de este visor: las de `machines.json` (`machinesStore.ts`), cada una conectada por Tailscale
// (`remoteMachine.ts`) y en la lista del router (`machineRouter.ts`), y lo que hace con ellas la interfaz (canales del
// visor `machines:*`): emparejar (asistente «Conectar una máquina»), volver a emparejar, renombrar, cambiar su icono,
// desconectar, reconectar, quitar, plegar y ocultar spaces. Los equipos de Tailscale para el asistente los da el
// anfitrión local.
//
// - El token nunca sale de main: lo entrega `pairOverTcp`, lo guarda cifrado `MachinesStore` y lo lee `RemoteMachine`
//   al saludar. A la interfaz solo va `MachineInfo`.
// - Antes de emparejar se comprueba que se podrá guardar (`canStoreTokens`): el código se gasta al aceptarlo.
// - Nombre: al emparejar, el que dé el anfitrión en `paired` (hoy ninguno) o la dirección; en cada `welcome`, si el
//   usuario no le ha puesto otro (sigue siendo la dirección), el de esa máquina (`welcome.machineName`).
// - Icono: el usuario puede ponerle uno suyo (`icon` de `machines.json`, manda; null vuelve al de la máquina). El que
//   eligió su dueño (`welcome.machineIcon` y `machine:icon-changed`) se guarda como `hostIcon`, para enseñarlo también
//   sin conexión.
// - Volver a emparejar (`repair`, para `auth-failed`): en su dirección guardada y comprobando que responde la misma
//   máquina; el token nuevo sustituye al viejo y se reconecta ya.
// - Emparejar con este mismo equipo (su propia dirección) no se guarda: se quita en su anfitrión el dispositivo recién
//   creado y se avisa.
// - Al salir (`close`): se cierra cada conexión y se guarda lo pendiente (`flush`).
// - Conexiones y emparejamientos abren el TCP con un mismo `MachineDialer` (`dial.ts`): prueban las otras direcciones
//   de Tailscale de la máquina (de `tailscale status` del anfitrión local) y recuerdan la que funcionó.
//
// No usa Electron.

import { HOST_EVENT, HOST_INVOKE } from '@shared/ipc'
import { parseMachineIcon, parseMachineIconChoice } from '@shared/machineIcons'
import type { ClientKind } from '@shared/protocol'
import type { MachineIconId, MachineInfo, MachinePeer, TailscaleStatus } from '@shared/types'
import { createMachineDialer } from './dial'
import type { MachineDialer } from './dial'
import type { LocalHost } from './localHost'
import { formatMachineAddress, parseMachineAddress } from './machineAddress'
import type { MachineAddress } from './machineAddress'
import type { MachineConnectionTimings } from './machineConnection'
import { fromRemoteMachine } from './machineRouter'
import type { MachineRouter } from './machineRouter'
import { MACHINE_NOT_FOUND_MESSAGE, TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE } from './machinesStore'
import type { MachineRecord, MachinesStore } from './machinesStore'
import { normalizePairCodeInput, pairOverTcp } from './pairClient'
import type { PairDeviceInfo, PairOverTcpOptions, PairOverTcpResult } from './pairClient'
import { REMOTE_MISMATCH_MESSAGE, RemoteMachine } from './remoteMachine'

export const PAIR_SELF_MESSAGE =
  'Esa dirección es la de este equipo. Escribe la de la otra máquina (o elígela en la lista).'
export const LOCAL_MACHINE_RENAME_MESSAGE = 'El nombre de este equipo no se cambia desde aquí.'
export const LOCAL_MACHINE_ICON_MESSAGE = 'El icono de este equipo no se cambia desde aquí.'
export const LOCAL_HIDDEN_SPACES_MESSAGE = 'Los spaces de este equipo se quitan desde su menú en la columna izquierda.'
export const LOCAL_MACHINE_ACTION_MESSAGE = 'Eso solo se puede hacer con otra máquina, no con este equipo.'
export const MACHINES_UNAVAILABLE_MESSAGE =
  'No se pudo leer la lista de máquinas de este equipo (machines.json). Mira el registro de la app.'

/** Sistemas en los que no corre Orquesta: no salen como equipos que conectar. */
const NOT_A_MACHINE_OS = new Set(['ios', 'android', 'tvos'])

/** Lo que usa del store. */
export type RemoteMachinesStore = Pick<
  MachinesStore,
  | 'canStoreTokens'
  | 'list'
  | 'get'
  | 'add'
  | 'setToken'
  | 'update'
  | 'remove'
  | 'localCollapsed'
  | 'setLocalCollapsed'
  | 'onChange'
  | 'flush'
  | 'readToken'
  | 'markSeen'
  | 'setDisconnected'
>

export type PairFunction = (
  address: string | MachineAddress,
  code: string,
  device: PairDeviceInfo,
  options?: PairOverTcpOptions
) => Promise<PairOverTcpResult>

export interface RemoteMachinesOptions {
  store: RemoteMachinesStore
  router: Pick<MachineRouter, 'add' | 'remove' | 'info' | 'refresh' | 'localMachineId'>
  client: { kind: ClientKind; version: string }
  /** `deviceId` de este visor (`client.json`). */
  deviceId(): string
  /** Cómo se verá este equipo en la lista de dispositivos de la otra máquina. */
  deviceName(): string
  /** El anfitrión de esta máquina (sus equipos de Tailscale; quitar el dispositivo si se empareja consigo mismo). */
  localHost(): Pick<LocalHost, 'dispatch'> | null
  /** Solo tests. */
  pair?: PairFunction
  /** Solo tests. Por defecto, uno con el `tailscale status` del anfitrión local. */
  dialer?: MachineDialer
  timings?: Partial<MachineConnectionTimings>
}

/** Los equipos en línea de la tailnet que pueden ser máquinas, con el nombre con el que ya están en la lista. */
export function machinePeers(status: TailscaleStatus, records: readonly MachineRecord[]): MachinePeer[] {
  const peers: MachinePeer[] = []
  for (const peer of status.peers) {
    if (!peer.online || NOT_A_MACHINE_OS.has(peer.os.toLowerCase())) continue
    const dnsName = peer.dnsName.replace(/\.$/, '').toLowerCase()
    const ip = peer.tailscaleIPs.find((a) => a.includes('.')) ?? peer.tailscaleIPs[0] ?? null
    const names = new Set([dnsName, peer.hostName.toLowerCase(), ...peer.tailscaleIPs.map((a) => a.toLowerCase())])
    names.delete('')
    const known = records.find((r) => names.has(r.address.toLowerCase()))
    const address = dnsName || ip || peer.hostName
    if (!address) continue
    peers.push({
      id: peer.id,
      hostName: peer.hostName || dnsName.split('.')[0] || address,
      dnsName,
      ip,
      os: peer.os,
      address,
      connectedAs: known ? known.name : null
    })
  }
  return peers.sort((a, b) => a.hostName.localeCompare(b.hostName))
}

export class RemoteMachines {
  private readonly remotes = new Map<string, RemoteMachine>()
  private readonly disposers: (() => void)[] = []
  private readonly pair: PairFunction
  private readonly dialer: MachineDialer
  private started = false
  private closed = false

  constructor(private readonly options: RemoteMachinesOptions) {
    this.pair = options.pair ?? pairOverTcp
    this.dialer = options.dialer ?? createMachineDialer({ tailscaleStatus: () => this.tailscaleStatus() })
  }

  /** Conecta las guardadas y las pone en la lista. */
  start(): void {
    if (this.started || this.closed) return
    this.started = true
    for (const record of this.options.store.list()) this.attach(record.machineId)
    // Un nombre, el plegado o los spaces ocultos: la lista nueva a la ventana.
    this.disposers.push(this.options.store.onChange(() => this.options.router.refresh()))
  }

  /** Las conectadas ahora (solo pruebas y diagnóstico). */
  get(machineId: string): RemoteMachine | undefined {
    return this.remotes.get(machineId)
  }

  /** Equipos de la red de Tailscale de este equipo (vacío si Tailscale no está en marcha). */
  async peers(): Promise<MachinePeer[]> {
    const status = await this.tailscaleStatus()
    return status ? machinePeers(status, this.options.store.list()) : []
  }

  /**
   * La dirección con la que se llega ahora a una máquina de la lista (la de su conexión, que puede ser su otra IP de
   * Tailscale); null si no está.
   */
  reachableAddress(machineId: string): string | null {
    return this.remotes.get(machineId)?.reachableAddress ?? null
  }

  /**
   * «Conectar una máquina»: empareja con el código que muestra, la guarda y la conecta. Si ya estaba en la lista, le
   * cambia el token y la dirección y la reconecta. Lanza con el texto para la interfaz.
   */
  async pairNew(addressInput: string, codeInput: string): Promise<MachineInfo> {
    this.ensureOpen()
    const parsed = parseMachineAddress(addressInput)
    if (!parsed.ok) throw new Error(parsed.error)
    const code = normalizePairCodeInput(codeInput)
    if (!code.ok) throw new Error(code.message)
    if (!this.options.store.canStoreTokens()) throw new Error(TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE)

    const result = await this.pair(parsed.address, code.code, this.device(), { dial: this.dialer.dial })
    if (!result.ok) throw new Error(result.message)
    if (result.machineId === this.options.router.localMachineId) {
      await this.forgetSelf(result.deviceId)
      throw new Error(PAIR_SELF_MESSAGE)
    }
    this.ensureOpen()
    const { store } = this.options
    await store.add({
      machineId: result.machineId,
      name: result.name ?? '',
      address: result.address.host,
      port: result.address.port,
      deviceId: result.deviceId,
      token: result.token
    })
    const existing = this.remotes.get(result.machineId)
    if (existing) existing.reconnect()
    else this.attach(result.machineId)
    return this.infoOf(result.machineId)
  }

  /** Vuelve a emparejar una máquina de la lista (en su dirección guardada) con un código nuevo. */
  async repair(machineId: string, codeInput: string): Promise<MachineInfo> {
    this.ensureOpen()
    const { store } = this.options
    const record = store.get(machineId)
    if (!record) throw new Error(MACHINE_NOT_FOUND_MESSAGE)
    const code = normalizePairCodeInput(codeInput)
    if (!code.ok) throw new Error(code.message)
    if (!store.canStoreTokens()) throw new Error(TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE)
    const address = parseMachineAddress(formatMachineAddress(record.address, record.port))
    if (!address.ok) throw new Error(address.error)

    const result = await this.pair(address.address, code.code, this.device(), { dial: this.dialer.dial })
    if (!result.ok) throw new Error(result.message)
    if (result.machineId !== machineId) throw new Error(REMOTE_MISMATCH_MESSAGE)
    this.ensureOpen()
    await store.setToken(machineId, result.token, result.deviceId)
    const remote = this.remotes.get(machineId)
    if (remote) remote.reconnect()
    else this.attach(machineId)
    return this.infoOf(machineId)
  }

  async rename(machineId: string, name: string): Promise<void> {
    if (machineId === this.options.router.localMachineId) throw new Error(LOCAL_MACHINE_RENAME_MESSAGE)
    await this.options.store.update(machineId, { name })
  }

  /** Icono de otra máquina solo en este visor; null vuelve al que eligió su dueño (o al de su tipo). */
  async setIcon(machineId: string, icon: MachineIconId | null): Promise<void> {
    if (machineId === this.options.router.localMachineId) throw new Error(LOCAL_MACHINE_ICON_MESSAGE)
    await this.options.store.update(machineId, { icon })
  }

  /** «Desconectar»: deja de verla aquí (también tras reiniciar) hasta «Reconectar». */
  async disconnect(machineId: string): Promise<void> {
    await this.require(machineId).disconnect()
  }

  /** «Reconectar»: lo intenta ya. */
  reconnect(machineId: string): void {
    this.require(machineId).reconnect()
  }

  /** «Quitar»: fuera de la lista y su token con ella. En esa máquina no se toca nada. */
  async remove(machineId: string): Promise<void> {
    if (machineId === this.options.router.localMachineId) throw new Error(LOCAL_MACHINE_ACTION_MESSAGE)
    const removed = await this.options.store.remove(machineId)
    const remote = this.remotes.get(machineId)
    if (!removed && !remote) throw new Error(MACHINE_NOT_FOUND_MESSAGE)
    this.remotes.delete(machineId)
    // El router la saca de la lista y la cierra.
    await this.options.router.remove(machineId)
    await remote?.close()
  }

  /** Plegada o no en la columna izquierda (también la de esta ventana). */
  async setCollapsed(machineId: string, collapsed: boolean): Promise<void> {
    if (machineId === this.options.router.localMachineId) await this.options.store.setLocalCollapsed(collapsed)
    else await this.options.store.update(machineId, { collapsed })
  }

  async setHiddenSpaces(machineId: string, spaceIds: string[]): Promise<void> {
    if (machineId === this.options.router.localMachineId) throw new Error(LOCAL_HIDDEN_SPACES_MESSAGE)
    await this.options.store.update(machineId, { hiddenSpaces: spaceIds })
  }

  /** Al salir: cierra todas las conexiones y guarda lo pendiente. No lanza. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const dispose of this.disposers.splice(0)) dispose()
    const remotes = [...this.remotes.values()]
    this.remotes.clear()
    await Promise.allSettled(remotes.map((remote) => remote.close()))
    await this.options.store.flush()
  }

  // ── Interno ─────────────────────────────────────────────────────────────────────────────────────────────

  private ensureOpen(): void {
    if (this.closed) throw new Error('Orquesta se está cerrando.')
  }

  private device(): PairDeviceInfo {
    return { deviceId: this.options.deviceId(), deviceName: this.options.deviceName(), kind: this.options.client.kind }
  }

  /** `tailscale status` de este equipo (por su anfitrión); null si no está en marcha o no se puede saber. */
  private async tailscaleStatus(): Promise<TailscaleStatus | null> {
    const host = this.options.localHost()
    if (!host) return null
    const result = await host.dispatch(HOST_INVOKE.tailscaleStatus, [])
    return result.ok && result.value.kind === 'running' ? result.value.status : null
  }

  private require(machineId: string): RemoteMachine {
    if (machineId === this.options.router.localMachineId) throw new Error(LOCAL_MACHINE_ACTION_MESSAGE)
    const remote = this.remotes.get(machineId)
    if (!remote) throw new Error(MACHINE_NOT_FOUND_MESSAGE)
    return remote
  }

  private infoOf(machineId: string): MachineInfo {
    const info = this.options.router.info(machineId)
    if (!info) throw new Error(MACHINE_NOT_FOUND_MESSAGE)
    return info
  }

  /** Crea la conexión de una máquina guardada y la pone en la lista. */
  private attach(machineId: string): void {
    const remote = new RemoteMachine({
      store: this.options.store,
      machineId,
      client: this.options.client,
      dial: this.dialer.dial,
      ...(this.options.timings ? { timings: this.options.timings } : {})
    })
    remote.onStatusChange((status) => {
      if (status !== 'online') return
      void this.adoptName(remote)
      void this.adoptHostIcon(remote, parseMachineIcon(remote.connection.welcome?.machineIcon))
    })
    // Su aviso cambió sin cambiar el estado (p. ej., ya no la bloquea este equipo): la lista nueva a la ventana.
    remote.onInfoChange(() => {
      if (this.remotes.get(machineId) === remote) this.options.router.refresh()
    })
    remote.connection.onEvent((channel, payload) => {
      if (channel !== HOST_EVENT.machineIconChanged) return
      const choice = parseMachineIconChoice(payload)
      if (choice?.machineId === remote.machineId) void this.adoptHostIcon(remote, choice.icon)
    })
    this.remotes.set(machineId, remote)
    this.options.router.add(fromRemoteMachine(remote))
  }

  /** Sin un nombre puesto por el usuario (sigue siendo la dirección), el de la máquina en su `welcome`. */
  private async adoptName(remote: RemoteMachine): Promise<void> {
    const record = this.options.store.get(remote.machineId)
    const name = remote.connection.welcome?.machineName?.trim()
    if (!record || !name || record.name !== record.address || name === record.name) return
    try {
      await this.options.store.update(remote.machineId, { name })
    } catch (error) {
      console.error('[machines] No se pudo guardar el nombre de la máquina:', error)
    }
  }

  /** El icono que eligió su dueño, guardado para enseñarlo también sin conexión. */
  private async adoptHostIcon(remote: RemoteMachine, icon: MachineIconId | null): Promise<void> {
    const record = this.options.store.get(remote.machineId)
    if (!record || record.hostIcon === icon) return
    try {
      await this.options.store.update(remote.machineId, { hostIcon: icon })
    } catch (error) {
      console.error('[machines] No se pudo guardar el icono de la máquina:', error)
    }
  }

  /** Se emparejó consigo mismo: fuera ese dispositivo en el anfitrión de este equipo. */
  private async forgetSelf(deviceId: string): Promise<void> {
    const host = this.options.localHost()
    const result = await host?.dispatch(HOST_INVOKE.devicesRevoke, [deviceId])
    if (result && !result.ok) console.warn(`[machines] No se pudo quitar el dispositivo de este equipo: ${result.error}`)
  }
}
