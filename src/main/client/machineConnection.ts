// Conexión de un visor con un anfitrión por el protocolo de máquinas (`@shared/protocol`). Hoy, con el de esta
// máquina por su endpoint local; más adelante, también con los remotos por Tailscale.
//
// - Conecta, saluda (`hello` con el token) y queda `online` al recibir `welcome`.
// - `invoke` con promesas e ids; sin conexión, o si se cae con la petición en vuelo, responde con error (no se
//   reintenta: puede no ser idempotente). `send` sin respuesta (sin conexión, se pierde).
// - `subscribe(stream, afterSeq, epoch)`: recuerda el último `seq` visto de cada terminal y el `epoch` de su buffer
//   (el del último `buf`) y, al reconectar o tras un `resync`, vuelve a suscribirse desde ahí mandando los dos: si el
//   anfitrión tiene otro buffer con ese id (agente reanudado, reinicio), contesta con el buffer entero y `reset`.
// - Si se cae, reconecta con espera exponencial (con algo de azar). Con `fail` de token o de versión, para: hace
//   falta otro token u otra versión (`reconnectNow` lo vuelve a intentar).
// - Sin noticias del anfitrión (manda `ping` cada 15 s) durante `idleTimeoutMs`, da la conexión por muerta.
// - `disconnect()` corta sin cerrar para siempre (queda `idle` hasta `reconnectNow`), y `acceptWelcome` puede
//   rechazar un `welcome` (otra máquina en esa dirección) antes de quedar `online`: igual, `idle` y sin mandar nada.
// - Un endpoint TCP se abre con `dial` (`dial.ts`: con las direcciones alternativas de Tailscale, si quien la crea se
//   las da) y el saludo va por el socket que gane.
//
// No usa Electron.

import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { HOST_EVENT } from '@shared/ipc'
import type {
  HostDispatchChannel,
  HostDispatchContract,
  HostEventChannel,
  HostSendChannel,
  HostSendContract,
  IpcResult
} from '@shared/ipc'
import { CLIENT_CAP_RELAY, MIN_PROTOCOL, PROTOCOL, streamKey, terminalSizeOf } from '@shared/protocol'
import type {
  BufferMessage,
  ClientKind,
  ClientMessage,
  FailCode,
  StreamKind,
  StreamRef,
  StreamSubscription,
  WelcomeMessage
} from '@shared/protocol'
import type { AgentDataEvent } from '@shared/types'
import { CLIENT_FRAME_MAX_BYTES, encodeFrame, FrameDecoder, HOST_FRAME_MAX_BYTES } from '../net/framing'
import { directDial } from './dial'
import type { DialResult, TcpDial } from './dial'

export type MachineStatus = 'idle' | 'connecting' | 'online' | 'offline' | 'auth-failed' | 'incompatible' | 'closed'

export type WelcomeInfo = Omit<WelcomeMessage, 't'>

export interface MachineConnectionTimings {
  reconnectMinMs: number
  reconnectMaxMs: number
  /** Desde que se abre el socket hasta `welcome`. */
  handshakeTimeoutMs: number
  /** Sin recibir nada del anfitrión en este tiempo, se cierra y se reconecta. */
  idleTimeoutMs: number
}

export const DEFAULT_MACHINE_CONNECTION_TIMINGS: MachineConnectionTimings = {
  reconnectMinMs: 1000,
  reconnectMaxMs: 30_000,
  handshakeTimeoutMs: 10_000,
  idleTimeoutMs: 45_000
}

type Provider<T> = T | (() => T | Promise<T>)

/** Anfitrión remoto por TCP (Tailscale): IP o nombre MagicDNS y puerto. */
export interface TcpEndpoint {
  host: string
  port: number
}

export interface MachineConnectionOptions {
  /** Endpoint local (pipe o socket unix) o remoto por TCP. Se resuelve en cada intento. */
  endpoint: Provider<string | TcpEndpoint>
  /** Token del saludo. Se resuelve en cada intento (el anfitrión puede haberlo creado entretanto). */
  token: Provider<string>
  client: { kind: ClientKind; version: string }
  timings?: Partial<MachineConnectionTimings>
  /**
   * Comprueba el `welcome` antes de darlo por bueno (p. ej., que responde la máquina esperada). false (o si lanza):
   * se corta sin mandar nada más, queda `idle` sin reintentar y `ready()` falla; `reconnectNow()` vuelve a probar.
   */
  acceptWelcome?(welcome: WelcomeInfo): boolean
  /**
   * Cómo se abre un endpoint TCP (p. ej., probando las otras direcciones de Tailscale de esa máquina). Por defecto,
   * la dirección tal cual. Se aborta con el tope del saludo o al cortar.
   */
  dial?: TcpDial
}

export const OFFLINE_MESSAGE = 'Sin conexión con el anfitrión.'
export const WELCOME_REJECTED_MESSAGE = 'El anfitrión que respondió no es el esperado.'
export const CONNECTION_LOST_MESSAGE = 'Se perdió la conexión con el anfitrión.'
export const REQUEST_TOO_LARGE_MESSAGE = 'Los datos son demasiado grandes para mandarlos al anfitrión.'

/** Terminal suscrita: el último `seq` visto (null = nada todavía: el buffer entero). */
interface Subscription extends StreamRef {
  lastSeq: number | null
  /** `epoch` del buffer de `lastSeq` (el del último `buf`); null si no se sabe. */
  epoch: string | null
}

const STREAM_EVENT_KIND: Partial<Record<string, StreamKind>> = {
  [HOST_EVENT.agentData]: 'agent',
  [HOST_EVENT.procData]: 'proc'
}

type Listener<A extends unknown[]> = (...args: A) => void

function resolveProvider<T>(provider: Provider<T>): Promise<T> {
  return Promise.resolve(typeof provider === 'function' ? (provider as () => T | Promise<T>)() : provider)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Quien atiende el relé de Assist en este visor (`mcpRelay.ts`): de qué máquina viene y la petición sin validar.
 * Mientras haya uno, cada conexión lo anuncia en `hello` (`CLIENT_CAP_RELAY`).
 */
export type RelayHandler = (fromMachineId: string, request: unknown) => Promise<{
  ok: boolean
  value?: unknown
  error?: string
  unreachable?: boolean
}>

let relayHandler: RelayHandler | null = null

/** Pone (o quita) quien atiende el relé en todas las conexiones de este proceso (las que saluden desde ahora). */
export function setRelayHandler(handler: RelayHandler | null): void {
  relayHandler = handler
}

export class MachineConnection {
  private readonly timings: MachineConnectionTimings
  private state: MachineStatus = 'idle'
  private socket: Socket | null = null
  /** El marcado TCP en curso (antes de tener socket): se aborta al cortar. */
  private dialing: AbortController | null = null
  private welcomeInfo: WelcomeInfo | null = null
  private failure: { code: FailCode; message: string } | null = null
  private nextId = 1
  private readonly pending = new Map<number, (result: IpcResult<unknown>) => void>()
  private readonly subs = new Map<string, Subscription>()
  private attempt = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  private handshakeTimer: NodeJS.Timeout | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private readonly eventListeners = new Set<Listener<[HostEventChannel, unknown]>>()
  private readonly bufferListeners = new Set<Listener<[BufferMessage]>>()
  private readonly statusListeners = new Set<Listener<[MachineStatus]>>()
  private readyWaiters: { resolve(info: WelcomeInfo): void; reject(error: Error): void }[] = []

  constructor(private readonly options: MachineConnectionOptions) {
    this.timings = { ...DEFAULT_MACHINE_CONNECTION_TIMINGS, ...options.timings }
  }

  get status(): MachineStatus {
    return this.state
  }

  /** Lo que dijo el anfitrión en el último `welcome`. */
  get welcome(): WelcomeInfo | null {
    return this.welcomeInfo
  }

  /** Último `fail` del anfitrión. */
  get lastFailure(): { code: FailCode; message: string } | null {
    return this.failure
  }

  /** Empieza a conectar (y a reconectar cuando se caiga). */
  start(): void {
    if (this.state !== 'idle') return
    void this.connectOnce()
  }

  /** Reintenta ya (p. ej. tras `auth-failed`, con un token nuevo). */
  reconnectNow(): void {
    if (this.state === 'closed' || this.state === 'online' || this.state === 'connecting') return
    this.clearReconnect()
    this.attempt = 0
    void this.connectOnce()
  }

  /** Cierra para siempre: lo pendiente falla y no se reconecta. */
  close(): Promise<void> {
    if (this.state === 'closed') return Promise.resolve()
    return this.drop('closed', OFFLINE_MESSAGE)
  }

  /**
   * Corta sin cerrar para siempre (p. ej., el usuario desconecta una máquina): queda `idle` y no reintenta hasta
   * `reconnectNow()` o `start()`. Lo pendiente falla; las suscripciones se guardan para cuando vuelva.
   */
  disconnect(): Promise<void> {
    if (this.state === 'closed') return Promise.resolve()
    return this.drop('idle', OFFLINE_MESSAGE)
  }

  /** Se resuelve con el `welcome` en cuanto esté `online`; falla si se cierra o el anfitrión lo rechaza. */
  ready(): Promise<WelcomeInfo> {
    if (this.state === 'online' && this.welcomeInfo) return Promise.resolve(this.welcomeInfo)
    if (this.state === 'closed' || this.state === 'auth-failed' || this.state === 'incompatible') {
      return Promise.reject(new Error(this.failure?.message ?? OFFLINE_MESSAGE))
    }
    return new Promise<WelcomeInfo>((resolve, reject) => this.readyWaiters.push({ resolve, reject }))
  }

  /** Canal con respuesta del anfitrión. Nunca lanza: sin conexión, `{ ok: false }`. */
  invoke<C extends HostDispatchChannel>(
    channel: C,
    args: HostDispatchContract[C]['args']
  ): Promise<IpcResult<HostDispatchContract[C]['result']>>
  invoke(channel: string, args: readonly unknown[]): Promise<IpcResult<unknown>>
  invoke(channel: string, args: readonly unknown[]): Promise<IpcResult<unknown>> {
    if (this.state !== 'online') return Promise.resolve({ ok: false, error: OFFLINE_MESSAGE })
    const id = this.nextId++
    return new Promise<IpcResult<unknown>>((resolve) => {
      this.pending.set(id, resolve)
      const sent = this.writeMessage({ t: 'inv', id, ch: channel, args: [...args] })
      if (sent !== 'sent') {
        this.pending.delete(id)
        resolve({ ok: false, error: sent === 'too-large' ? REQUEST_TOO_LARGE_MESSAGE : OFFLINE_MESSAGE })
      }
    })
  }

  /** Canal sin respuesta. false si no se pudo mandar (sin conexión). */
  send<C extends HostSendChannel>(channel: C, args: HostSendContract[C]): boolean
  send(channel: string, args: readonly unknown[]): boolean
  send(channel: string, args: readonly unknown[]): boolean {
    if (this.state !== 'online') return false
    return this.write({ t: 'send', ch: channel, args: [...args] })
  }

  /**
   * Sigue una terminal: llega un `buf` con lo que falta desde `afterSeq` (o todo) y después sus eventos en vivo.
   * Se mantiene al reconectar, desde el último `seq` visto y con el `epoch` de su buffer.
   * Un `afterSeq` sin `epoch` no se puede comprobar: se manda tal cual (el anfitrión se fía del `seq`, como antes)
   * hasta que llegue el primer `buf`, que trae el `epoch` y lo deja guardado para las reconexiones.
   */
  subscribe(stream: StreamRef, afterSeq?: number, epoch?: string): void {
    const sub: Subscription = {
      kind: stream.kind,
      id: stream.id,
      lastSeq: afterSeq ?? null,
      epoch: afterSeq === undefined ? null : (epoch ?? null)
    }
    this.subs.set(streamKey(stream), sub)
    if (this.state === 'online') this.write({ t: 'sub', streams: [this.subscription(sub)] })
  }

  unsubscribe(stream: StreamRef): void {
    if (!this.subs.delete(streamKey(stream))) return
    if (this.state === 'online') this.write({ t: 'unsub', streams: [{ kind: stream.kind, id: stream.id }] })
  }

  /** Último `seq` visto de una terminal suscrita (null si ninguno o no está suscrita). */
  lastSeq(stream: StreamRef): number | null {
    return this.subs.get(streamKey(stream))?.lastSeq ?? null
  }

  /** `epoch` del buffer del que viene el último `seq` visto (null si no se sabe o no está suscrita). */
  lastEpoch(stream: StreamRef): string | null {
    return this.subs.get(streamKey(stream))?.epoch ?? null
  }

  /** Eventos del anfitrión (los de terminal, solo de las suscritas). */
  onEvent(listener: (channel: HostEventChannel, payload: unknown) => void): () => void {
    return this.listen(this.eventListeners, listener)
  }

  /** Respuesta a una suscripción: lo que falta o, con `reset`, el buffer entero (limpiar la terminal antes). */
  onBuffer(listener: (snapshot: BufferMessage) => void): () => void {
    return this.listen(this.bufferListeners, listener)
  }

  onStatus(listener: (status: MachineStatus) => void): () => void {
    return this.listen(this.statusListeners, listener)
  }

  // ── Conexión ────────────────────────────────────────────────────────────────────────────────────────────

  private async connectOnce(): Promise<void> {
    this.setStatus('connecting')
    let endpoint: string | TcpEndpoint
    let token: string
    try {
      endpoint = await resolveProvider(this.options.endpoint)
      token = await resolveProvider(this.options.token)
    } catch (error) {
      if (this.state !== 'connecting') return
      console.warn('[machine] No se pudo preparar la conexión:', error instanceof Error ? error.message : error)
      this.lost()
      return
    }
    if (this.state !== 'connecting') return

    if (typeof endpoint === 'string') {
      const socket = connect({ path: endpoint })
      // Conectar y saludar tienen un tope juntos: sin `welcome` a tiempo, se corta y se reintenta.
      this.handshakeTimer = setTimeout(() => socket.destroy(), this.timings.handshakeTimeoutMs)
      this.attach(socket, token, false)
      return
    }

    // Por TCP, igual: el tope cuenta desde que se empieza a marcar (y aborta lo que siga marcando).
    const controller = new AbortController()
    this.dialing = controller
    let dialed: Socket | null = null
    this.handshakeTimer = setTimeout(() => {
      if (dialed) dialed.destroy()
      else controller.abort()
    }, this.timings.handshakeTimeoutMs)
    let result: DialResult
    try {
      result = await (this.options.dial ?? directDial)({ host: endpoint.host, port: endpoint.port }, controller.signal)
    } catch (error) {
      console.warn('[machine] No se pudo abrir la conexión:', error instanceof Error ? error.message : error)
      result = { ok: false, aborted: false, blocked: false, tried: [], failures: [] }
    }
    if (this.dialing !== controller) {
      // Se cortó mientras se marcaba (`drop`): ya está todo hecho, y por aquí no se manda nada.
      if (result.ok) result.socket.destroy()
      return
    }
    this.dialing = null
    if (!result.ok || result.socket.destroyed) {
      if (result.ok) result.socket.destroy()
      this.lost()
      return
    }
    dialed = result.socket
    this.attach(result.socket, token, true)
  }

  /** Atiende un socket (ya conectado o aún conectando) y saluda en cuanto esté conectado. */
  private attach(socket: Socket, token: string, connected: boolean): void {
    this.socket = socket
    const decoder = new FrameDecoder({ maxBytes: HOST_FRAME_MAX_BYTES })
    const hello = (): void => {
      if (this.socket !== socket) return
      this.write({
        t: 'hello',
        protocol: PROTOCOL,
        minProtocol: MIN_PROTOCOL,
        client: this.options.client,
        token,
        ...(relayHandler ? { caps: [CLIENT_CAP_RELAY] } : {})
      })
    }
    if (!connected) socket.on('connect', hello)
    socket.on('data', (chunk: Buffer) => {
      if (this.socket !== socket) return
      this.touch()
      try {
        decoder.push(chunk, (message) => {
          if (this.socket === socket) this.receive(message)
        })
      } catch (error) {
        console.warn('[machine] Conexión cerrada:', error instanceof Error ? error.message : error)
        socket.destroy()
      }
    })
    socket.on('error', () => undefined)
    socket.on('close', () => {
      if (this.socket !== socket) return
      this.socket = null
      this.lost()
    })
    if (connected) hello()
  }

  /** Se cayó (o no se pudo abrir): falla lo pendiente y, si procede, se reintenta más tarde. */
  private lost(): void {
    this.clearTimers()
    this.failPending(CONNECTION_LOST_MESSAGE)
    if (this.state === 'closed' || this.state === 'idle' || this.state === 'auth-failed' || this.state === 'incompatible') return
    this.setStatus('offline')
    const base = Math.min(this.timings.reconnectMaxMs, this.timings.reconnectMinMs * 2 ** this.attempt)
    this.attempt = Math.min(this.attempt + 1, 30)
    const delay = Math.round(base / 2 + Math.random() * (base / 2))
    this.clearReconnect()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.state === 'offline') void this.connectOnce()
    }, delay)
  }

  private receive(raw: unknown): void {
    if (!isObject(raw) || typeof raw['t'] !== 'string') return
    switch (raw['t']) {
      case 'welcome':
        this.onWelcome(raw as unknown as WelcomeMessage)
        return
      case 'fail':
        this.onFail(raw)
        return
      case 'res':
        this.onResult(raw)
        return
      case 'ev':
        if (typeof raw['ch'] === 'string') this.onHostEvent(raw['ch'] as HostEventChannel, raw['p'])
        return
      case 'buf':
        this.onBufferMessage(raw)
        return
      case 'resync':
        this.onResync(raw)
        return
      case 'ping':
        this.write({ t: 'pong' })
        return
      case 'relay':
        this.onRelay(raw)
        return
    }
  }

  /** Petición del relé de Assist: la atiende `mcpRelay.ts` y se contesta con el mismo `id`. */
  private onRelay(raw: Record<string, unknown>): void {
    const id = raw['id']
    const from = this.welcomeInfo?.machineId
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || !from) return
    const socket = this.socket
    const handler = relayHandler
    const reply = handler
      ? handler(from, { id, machineId: raw['machineId'], op: raw['op'], args: raw['args'] }).catch(() => ({ ok: false, error: 'Error inesperado' }))
      : Promise.resolve({ ok: false, unreachable: true })
    void reply.then((r) => {
      // Si se cayó la conexión mientras, el anfitrión ya lo dio por perdido.
      if (this.socket !== socket) return
      this.write({ t: 'relay-reply', id, ...r })
    })
  }

  private onWelcome(message: WelcomeMessage): void {
    if (this.state !== 'connecting') return
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer)
    this.handshakeTimer = null
    const { t: _t, ...info } = message
    if (this.options.acceptWelcome && !this.welcomeAccepted(info)) {
      void this.drop('idle', WELCOME_REJECTED_MESSAGE)
      return
    }
    this.welcomeInfo = info
    this.failure = null
    this.attempt = 0
    this.setStatus('online')
    this.touch()
    if (this.subs.size > 0) this.write({ t: 'sub', streams: [...this.subs.values()].map((s) => this.subscription(s)) })
    const waiters = this.readyWaiters
    this.readyWaiters = []
    for (const w of waiters) w.resolve(info)
  }

  private onFail(raw: Record<string, unknown>): void {
    const code = typeof raw['code'] === 'string' ? (raw['code'] as FailCode) : 'auth'
    const message = typeof raw['message'] === 'string' ? raw['message'] : 'El anfitrión rechazó la conexión.'
    this.failure = { code, message }
    if (code === 'auth' || code === 'incompatible') {
      this.setStatus(code === 'auth' ? 'auth-failed' : 'incompatible')
      this.rejectReady(new Error(message))
    }
    // El anfitrión cierra después de `fail`; `close` hace el resto.
  }

  private onResult(raw: Record<string, unknown>): void {
    const id = raw['id']
    if (typeof id !== 'number') return
    const resolve = this.pending.get(id)
    if (!resolve) return
    this.pending.delete(id)
    resolve(
      raw['ok'] === true
        ? { ok: true, value: raw['value'] }
        : { ok: false, error: typeof raw['error'] === 'string' ? raw['error'] : 'Error inesperado' }
    )
  }

  private onHostEvent(channel: HostEventChannel, payload: unknown): void {
    const kind = STREAM_EVENT_KIND[channel]
    if (kind) {
      const event = payload as Partial<AgentDataEvent> | null
      if (!isObject(event) || typeof event.id !== 'string' || typeof event.seq !== 'number') return
      const sub = this.subs.get(streamKey({ kind, id: event.id }))
      if (!sub) return
      sub.lastSeq = event.seq
    }
    this.notify(this.eventListeners, channel, payload)
  }

  private onBufferMessage(raw: Record<string, unknown>): void {
    const { kind, id, data, seq, reset, epoch } = raw
    if (kind !== 'agent' && kind !== 'proc') return
    if (typeof id !== 'string' || typeof data !== 'string' || typeof seq !== 'number') return
    const sub = this.subs.get(streamKey({ kind, id }))
    if (!sub) return
    sub.lastSeq = seq
    // Un `epoch` vacío (stream que no existe) no sirve para comprobar nada: se guarda como desconocido.
    const bufferEpoch = typeof epoch === 'string' ? epoch : ''
    sub.epoch = bufferEpoch === '' ? null : bufferEpoch
    // El tamaño del PTY, si lo manda (un anfitrión anterior no).
    const size = terminalSizeOf(raw['size'])
    this.notify(this.bufferListeners, {
      t: 'buf',
      kind,
      id,
      data,
      seq,
      epoch: bufferEpoch,
      reset: reset === true,
      ...(size ? { size } : {})
    })
  }

  private onResync(raw: Record<string, unknown>): void {
    const { kind, id } = raw
    if ((kind !== 'agent' && kind !== 'proc') || typeof id !== 'string') return
    const sub = this.subs.get(streamKey({ kind, id }))
    if (sub) this.write({ t: 'sub', streams: [this.subscription(sub)] })
  }

  // ── Utilidades ──────────────────────────────────────────────────────────────────────────────────────────

  private welcomeAccepted(info: WelcomeInfo): boolean {
    try {
      return this.options.acceptWelcome?.(info) !== false
    } catch (error) {
      console.error('[machine] Error al comprobar el saludo:', error)
      return false
    }
  }

  /** Deja de conectar (`closed` para siempre, `idle` hasta que se pida): corta el socket y falla lo pendiente. */
  private drop(status: 'closed' | 'idle', message: string): Promise<void> {
    this.setStatus(status)
    this.clearReconnect()
    this.clearTimers()
    this.failPending(message)
    this.rejectReady(new Error(message))
    const dialing = this.dialing
    this.dialing = null
    dialing?.abort()
    const socket = this.socket
    this.socket = null
    if (!socket || socket.destroyed) return Promise.resolve()
    return new Promise<void>((resolve) => {
      socket.once('close', () => resolve())
      socket.destroy()
    })
  }

  private subscription(sub: Subscription): StreamSubscription {
    if (sub.lastSeq === null) return { kind: sub.kind, id: sub.id }
    const stream: StreamSubscription = { kind: sub.kind, id: sub.id, afterSeq: sub.lastSeq }
    if (sub.epoch !== null) stream.epoch = sub.epoch
    return stream
  }

  private write(message: ClientMessage): boolean {
    return this.writeMessage(message) === 'sent'
  }

  /** `offline`: no hay socket abierto; `too-large`: el mensaje no cabe en un marco (o no se puede pasar a JSON). */
  private writeMessage(message: ClientMessage): 'sent' | 'offline' | 'too-large' {
    const socket = this.socket
    if (!socket || socket.destroyed) return 'offline'
    let frame: Buffer
    try {
      frame = encodeFrame(message, { maxBytes: CLIENT_FRAME_MAX_BYTES })
    } catch (error) {
      console.warn(`[machine] No se pudo mandar ${message.t}:`, error instanceof Error ? error.message : error)
      return 'too-large'
    }
    socket.write(frame)
    return 'sent'
  }

  /** Llegó algo del anfitrión: vuelve a contar el tiempo sin noticias. */
  private touch(): void {
    if (this.state !== 'online') return
    if (this.idleTimer) {
      this.idleTimer.refresh()
      return
    }
    // Se anula al caerse la conexión (`clearTimers`), así que siempre es el socket de ahora.
    this.idleTimer = setTimeout(() => {
      console.warn('[machine] El anfitrión no responde: se reconecta.')
      this.socket?.destroy()
    }, this.timings.idleTimeoutMs)
  }

  private setStatus(status: MachineStatus): void {
    if (this.state === status) return
    this.state = status
    this.notify(this.statusListeners, status)
  }

  private failPending(error: string): void {
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const resolve of pending) resolve({ ok: false, error })
  }

  private rejectReady(error: Error): void {
    const waiters = this.readyWaiters
    this.readyWaiters = []
    for (const w of waiters) w.reject(error)
  }

  private clearTimers(): void {
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer)
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.handshakeTimer = null
    this.idleTimer = null
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  private listen<A extends unknown[]>(set: Set<Listener<A>>, listener: Listener<A>): () => void {
    set.add(listener)
    return () => {
      set.delete(listener)
    }
  }

  private notify<A extends unknown[]>(set: Set<Listener<A>>, ...args: A): void {
    for (const listener of [...set]) {
      try {
        listener(...args)
      } catch (error) {
        console.error('[machine] Error en un oyente:', error)
      }
    }
  }
}
