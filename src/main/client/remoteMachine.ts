// Otra máquina (por Tailscale) desde el visor: un `MachineConnection` por TCP con el token guardado en
// `machines.json` (`machinesStore.ts`) y su estado para la interfaz.
//
// - Dirección y token se leen del store en cada intento: si se cambia la dirección o se vuelve a emparejar (token
//   nuevo), el siguiente intento ya los usa (`reconnect()` para no esperar). El token no sale de main.
// - En cada `welcome` se comprueba que el `machineId` es el guardado. Si no, en esa dirección responde otra máquina:
//   se corta antes de quedar `online` (sin mandarle nada más), estado `mismatch` y no se reintenta.
// - Estados (`MachineLinkStatus`): `connecting` (primer intento o tras «Reconectar»), `online`, `offline` (se cayó o
//   no llega; se sigue reintentando, y los reintentos no vuelven a `connecting` para que no parpadee),
//   `auth-failed` (token revocado o no válido, o el guardado no se puede leer: hay que volver a emparejar),
//   `incompatible`, `mismatch` y `disconnected` (lo pidió el usuario o se cerró: no se reintenta; lo pedido por el
//   usuario se guarda, y al abrir otra vez el visor sigue desconectada).
// - Reintentos más espaciados que con el anfitrión local (de 2 s a 60 s): una máquina remota apagada puede estarlo
//   horas. El saludo tiene 15 s (Tailscale puede tardar en abrir el camino).
// - `lastSeenAt`: ahora mientras está conectada; si no, la última vez que lo estuvo. Va al store al conectar, cada
//   minuto conectada y al caerse (`markSeen`: en disco como mucho una vez por minuto; `flush()` del store al salir).
// - Para el estado, `status`/`onStatusChange` de aquí, no los de `connection` (que no sabe de `mismatch` ni de
//   `disconnected`). `connection` sirve para `invoke`, `send`, `subscribe`, `onEvent` y `onBuffer`.
// - El TCP se abre con `dial` (`dial.ts`: las otras direcciones de Tailscale de la máquina y la que funcionó la última
//   vez). Si el último intento no conectó porque este equipo lo bloquea (VPN como Cloudflare WARP), `offline` lleva
//   ese aviso en `message` (y `onInfoChange` avisa si cambia sin cambiar el estado). La dirección guardada no cambia.
//
// No usa Electron.

import type { ClientKind } from '@shared/protocol'
import type { MachineLinkStatus } from '@shared/types'
import { dialBlockedMessage, directDial } from './dial'
import type { DialResult, TcpDial } from './dial'
import { MachineConnection } from './machineConnection'
import type { MachineConnectionTimings, MachineStatus, TcpEndpoint, WelcomeInfo } from './machineConnection'
import { formatMachineAddress } from './machineAddress'
import { MACHINE_NOT_FOUND_MESSAGE, MachineTokenError } from './machinesStore'
import type { MachineRecord, MachinesStore } from './machinesStore'

export type RemoteMachineStatus = MachineLinkStatus

export const DEFAULT_REMOTE_MACHINE_TIMINGS: MachineConnectionTimings = {
  reconnectMinMs: 2000,
  reconnectMaxMs: 60_000,
  handshakeTimeoutMs: 15_000,
  idleTimeoutMs: 45_000
}

/** Cada cuánto se apunta «vista ahora» mientras está conectada. */
export const REMOTE_SEEN_REFRESH_MS = 60_000

export const REMOTE_MISMATCH_MESSAGE =
  'Esta dirección ahora responde otra máquina. Quítala de la lista y vuelve a conectarla.'

export function remoteAuthFailedMessage(name: string): string {
  return (
    `«${name}» ya no acepta a este equipo: puede que lo hayan quitado de sus dispositivos emparejados. Vuelve a ` +
    'emparejarla con un código nuevo.'
  )
}

export function remoteIncompatibleMessage(name: string): string {
  return `«${name}» tiene una versión de Orquesta que no se entiende con esta. Actualiza Orquesta en las dos máquinas.`
}

/** Lo que usa del store (`MachinesStore`). */
export type RemoteMachineStore = Pick<MachinesStore, 'get' | 'readToken' | 'markSeen' | 'setDisconnected'>

export interface RemoteMachineOptions {
  store: RemoteMachineStore
  machineId: string
  client: { kind: ClientKind; version: string }
  timings?: Partial<MachineConnectionTimings>
  /** Cómo se abre el TCP (`MachineDialer.dial`, con alternativas y memoria). Por defecto, la dirección tal cual. */
  dial?: TcpDial
  /** Solo tests. */
  seenRefreshMs?: number
  now?: () => number
}

/** Por qué la conexión quedó parada (`idle`). */
type StopReason = 'user' | 'mismatch' | 'token'

export class RemoteMachine {
  readonly machineId: string
  readonly connection: MachineConnection
  private state: RemoteMachineStatus
  private stopReason: StopReason | null = null
  private tokenProblem: string | null = null
  /** Aviso del último intento si no conectó porque este equipo lo bloquea; null si no. */
  private blockedProblem: string | null = null
  /** La dirección por la que conectó la última vez (la guardada o una alternativa). */
  private connectedHost: string | null = null
  private lastRecord: MachineRecord
  private seenTimer: NodeJS.Timeout | null = null
  private closed = false
  private readonly listeners = new Set<(status: RemoteMachineStatus) => void>()
  private readonly infoListeners = new Set<() => void>()
  private readonly disposeStatus: () => void
  private readonly store: RemoteMachineStore
  private readonly dialTcp: TcpDial
  private readonly now: () => number
  private readonly seenRefreshMs: number

  /** Empieza a conectar enseguida, salvo que el usuario la dejara desconectada. Lanza si no está en el store. */
  constructor(options: RemoteMachineOptions) {
    const record = options.store.get(options.machineId)
    if (!record) throw new Error(MACHINE_NOT_FOUND_MESSAGE)
    this.machineId = options.machineId
    this.store = options.store
    this.dialTcp = options.dial ?? directDial
    this.now = options.now ?? Date.now
    this.seenRefreshMs = options.seenRefreshMs ?? REMOTE_SEEN_REFRESH_MS
    this.lastRecord = record
    this.connection = new MachineConnection({
      endpoint: () => this.endpoint(),
      token: () => this.token(),
      client: options.client,
      timings: { ...DEFAULT_REMOTE_MACHINE_TIMINGS, ...options.timings },
      acceptWelcome: (welcome) => this.checkWelcome(welcome),
      dial: (target, signal) => this.dial(target, signal)
    })
    this.disposeStatus = this.connection.onStatus((status) => this.onConnectionStatus(status))
    if (record.disconnectedAt !== null) {
      this.state = 'disconnected'
      this.stopReason = 'user'
    } else {
      this.state = 'connecting'
      this.connection.start()
    }
  }

  get status(): RemoteMachineStatus {
    return this.state
  }

  /**
   * Texto para la interfaz cuando hace falta hacer algo (`auth-failed`, `incompatible`, `mismatch`, u `offline` porque
   * este equipo bloquea la conexión); si no, null.
   */
  get message(): string | null {
    switch (this.state) {
      case 'auth-failed':
        return this.stopReason === 'token' && this.tokenProblem ? this.tokenProblem : remoteAuthFailedMessage(this.record.name)
      case 'incompatible':
        return remoteIncompatibleMessage(this.record.name)
      case 'mismatch':
        return REMOTE_MISMATCH_MESSAGE
      case 'offline':
        return this.blockedProblem
      default:
        return null
    }
  }

  /**
   * La dirección con la que se llega ahora a esta máquina (sin puerto): mientras está conectada, por la que conectó
   * (puede ser su otra IP de Tailscale); si no, la guardada.
   */
  get reachableAddress(): string {
    return this.state === 'online' && this.connectedHost ? this.connectedHost : this.record.address
  }

  /** ms desde 1970: ahora si está conectada; si no, la última vez que lo estuvo (null si nunca). */
  get lastSeenAt(): number | null {
    if (this.state === 'online') return this.now()
    return this.record.lastSeenAt
  }

  /** Lo guardado de esta máquina, sin el token (el último conocido, si ya no está en el store). */
  get record(): MachineRecord {
    const record = this.store.get(this.machineId)
    if (record) this.lastRecord = record
    return { ...this.lastRecord, hiddenSpaces: [...this.lastRecord.hiddenSpaces] }
  }

  /** Avisa de cada cambio de estado. Devuelve la baja. */
  onStatusChange(listener: (status: RemoteMachineStatus) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Avisa si cambia `message` sin cambiar el estado (p. ej., ya no es un bloqueo de este equipo). Devuelve la baja. */
  onInfoChange(listener: () => void): () => void {
    this.infoListeners.add(listener)
    return () => {
      this.infoListeners.delete(listener)
    }
  }

  /**
   * «Desconectar»: corta y deja de reintentar, también tras reiniciar el visor (se guarda), hasta `reconnect()`.
   * En la otra máquina no se toca nada.
   */
  async disconnect(): Promise<void> {
    if (this.closed) return
    this.stopReason = 'user'
    const saved = this.store
      .setDisconnected(this.machineId, true)
      .catch((error: unknown) => console.error('[machine] No se pudo guardar que la máquina está desconectada:', error))
    await this.connection.disconnect()
    this.leaveOnline()
    this.setStatus('disconnected')
    await saved
  }

  /** «Reconectar»: lo intenta ya (también tras `auth-failed` con un token nuevo, `incompatible` o `mismatch`). */
  reconnect(): void {
    if (this.closed || this.state === 'online') return
    if (this.stopReason === 'user' || this.record.disconnectedAt !== null) {
      void this.store
        .setDisconnected(this.machineId, false)
        .catch((error: unknown) => console.error('[machine] No se pudo guardar que la máquina ya no está desconectada:', error))
    }
    this.stopReason = null
    this.tokenProblem = null
    this.setStatus('connecting')
    // Si ya hay un intento en curso, sigue ese.
    this.connection.reconnectNow()
  }

  /** Cierra para siempre (al quitarla de la lista o al salir). Avisa `disconnected` y suelta a los oyentes. */
  async close(): Promise<void> {
    if (this.closed) return
    this.leaveOnline()
    this.setStatus('disconnected')
    this.closed = true
    this.listeners.clear()
    this.infoListeners.clear()
    this.disposeStatus()
    await this.connection.close()
  }

  // ── Conexión ────────────────────────────────────────────────────────────────────────────────────────────

  private endpoint(): TcpEndpoint {
    const record = this.store.get(this.machineId)
    if (!record) {
      // La quitaron de la lista sin cerrarla: no tiene sentido reintentar.
      this.stopWithoutToken(new MachineTokenError('missing', MACHINE_NOT_FOUND_MESSAGE))
      throw new Error(MACHINE_NOT_FOUND_MESSAGE)
    }
    this.lastRecord = record
    return { host: record.address, port: record.port }
  }

  /** Abre el TCP y apunta por dónde conectó o si lo bloquea este equipo. */
  private async dial(target: TcpEndpoint, signal: AbortSignal): Promise<DialResult> {
    const result = await this.dialTcp(target, signal)
    if (result.ok) this.connectedHost = result.host
    const blocked = dialBlockedMessage(result)
    if (blocked !== this.blockedProblem) {
      this.blockedProblem = blocked
      if (blocked) console.warn(`[machine] ${this.describe()}: ${blocked}`)
      // Sigue `offline` (un reintento no pasa por `connecting` para la interfaz): el aviso nuevo, a la lista.
      if (this.state === 'offline' && !this.closed) this.notifyInfo()
    }
    return result
  }

  /** El token guardado. Si no se puede leer, no tiene sentido reintentar: `auth-failed` hasta volver a emparejar. */
  private token(): string {
    try {
      return this.store.readToken(this.machineId)
    } catch (error) {
      if (error instanceof MachineTokenError) this.stopWithoutToken(error)
      throw error
    }
  }

  /** Para de intentar (`idle` → `auth-failed`) desde dentro de un intento: el `throw` de quien llama ya no cuenta. */
  private stopWithoutToken(error: MachineTokenError): void {
    console.warn(`[machine] Sin token para ${this.describe()}: ${error.reason}.`)
    this.stopReason = 'token'
    this.tokenProblem = error.message
    void this.connection.disconnect()
  }

  private checkWelcome(welcome: WelcomeInfo): boolean {
    if (welcome.machineId === this.machineId) return true
    console.warn(
      `[machine] En ${this.describe()} responde otra máquina («${welcome.machineName}», ${welcome.machineId}) y no ` +
        `${this.machineId}: se deja de conectar.`
    )
    this.stopReason = 'mismatch'
    return false
  }

  private onConnectionStatus(status: MachineStatus): void {
    if (this.closed) return
    switch (status) {
      case 'online':
        this.stopReason = null
        this.tokenProblem = null
        this.store.markSeen(this.machineId, this.now())
        this.startSeenTimer()
        this.setStatus('online')
        return
      case 'connecting':
        // Un reintento tras caerse sigue siendo «sin conexión».
        if (this.state !== 'offline') this.setStatus('connecting')
        return
      case 'offline':
      case 'auth-failed':
      case 'incompatible':
        this.leaveOnline()
        this.setStatus(status)
        return
      case 'idle':
        this.leaveOnline()
        this.setStatus(this.stopReason === 'mismatch' ? 'mismatch' : this.stopReason === 'token' ? 'auth-failed' : 'disconnected')
        return
      case 'closed':
        this.leaveOnline()
        this.setStatus('disconnected')
        return
    }
  }

  /** Si estaba conectada, apunta que se la vio hasta ahora. */
  private leaveOnline(): void {
    this.stopSeenTimer()
    if (this.state === 'online') this.store.markSeen(this.machineId, this.now())
  }

  private startSeenTimer(): void {
    if (this.seenTimer) return
    this.seenTimer = setInterval(() => this.store.markSeen(this.machineId, this.now()), this.seenRefreshMs)
    this.seenTimer.unref()
  }

  private stopSeenTimer(): void {
    if (this.seenTimer) clearInterval(this.seenTimer)
    this.seenTimer = null
  }

  private setStatus(status: RemoteMachineStatus): void {
    if (this.state === status) return
    this.state = status
    for (const listener of [...this.listeners]) {
      try {
        listener(status)
      } catch (error) {
        console.error('[machine] Error en un oyente:', error)
      }
    }
  }

  private notifyInfo(): void {
    for (const listener of [...this.infoListeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[machine] Error en un oyente:', error)
      }
    }
  }

  private describe(): string {
    return `«${this.lastRecord.name}» (${formatMachineAddress(this.lastRecord.address, this.lastRecord.port)})`
  }
}
