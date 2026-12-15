// Servidor del protocolo de máquinas (`@shared/protocol`) sobre `node:net`, con dos tipos de escucha y el mismo
// código para todo lo demás:
// - Local: el endpoint de esta carpeta de datos (pipe con nombre en Windows, socket unix en macOS y Linux). `hello`
//   solo acepta el token local (ámbito `local`).
// - TCP por Tailscale (`listenTcp`): una escucha por cada IP de Tailscale de esta máquina, nunca `0.0.0.0` ni una
//   IP de LAN (se comprueba aquí otra vez). Solo se aceptan orígenes de Tailscale, loopback o las propias IPs; el
//   resto se corta sin responder. `hello` solo acepta tokens de dispositivo (`RemoteAccess`), nunca el local, y el
//   ámbito es el del dispositivo. Un token malo va al registro de seguridad. `pair` (emparejar con un código) solo
//   aquí: si vale, `paired` con el token nuevo y cierre. Los marcos grandes van comprimidos.
//
// - Saludo: `hello` con token (comparado en tiempo constante) → ámbito de la conexión → `welcome`; si no vale o el
//   protocolo no es compatible, `fail` y cierre. Antes de `welcome` no se atiende nada más.
// - `inv` → `dispatch(canal, args, ámbito)` → `res` con el mismo id; `send` → `send` del anfitrión.
// - Eventos: cada uno solo a las conexiones con su ámbito (`EVENT_SCOPES`). Los de terminal (`agent:data`,
//   `proc:data`), además, solo a quien está suscrito a ese stream. Se codifican una vez (comprimido o no) y el mismo
//   marco va a todas.
// - `sub`: primero lo que falta desde `afterSeq` (`buf`) y después los eventos en vivo. Todo es síncrono en este
//   proceso, así que entre la foto y el registro no se cuela nada: sin huecos ni duplicados. Si un evento no sigue
//   al último `seq` mandado (el agente volvió a empezar), se manda `resync` en vez de un hueco.
// - Tamaño de los PTYs (`agent:size`, `proc:size` y el `size` de `buf`): solo a quien sigue esa terminal, con quién
//   lo marcó visto desde cada conexión (`sizeOwners.ts`). Lo marca la conexión cuyo `send` (`agent:resize` /
//   `proc:resize`) hizo que el anfitrión lo emitiera: `send` es síncrono, así que se sabe quién es. Emitido fuera de
//   un `send` (el PTY arrancó), no es de nadie. Al cerrarse una conexión deja de ser dueña, sin avisar.
// - Contrapresión: si la cola de escritura de un visor pasa de 4 MB, se le cortan los streams y se le manda
//   `resync` (volverá a suscribirse con su último `seq`). Los demás eventos siguen; con 64 MB, se le cierra.
// - `ping` cada 15 s; sin noticias del visor en 30 s, se le cierra. El fallo de una conexión no toca a las demás.
// - Revocar (o volver a emparejar) un dispositivo corta al momento sus conexiones con `fail auth`.
// - Nada de tokens ni códigos en logs, errores ni eventos.

import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:net'
import type { Server, Socket } from 'node:net'
import { HOST_EVENT, HOST_INVOKE } from '@shared/ipc'
import type { HostEventChannel, IpcResult } from '@shared/ipc'
import {
  CAP_ASSIST,
  CAP_BACKUP,
  CLIENT_CAP_RELAY,
  CAP_DOCS,
  CAP_CONFIG_LEVELS,
  CAP_INITIAL_PROMPT,
  CAP_INSTALL_GROK,
  CAP_PROVIDER_SETTINGS,
  CAP_TURN_TIMELINE,
  MIN_PROTOCOL,
  PROTOCOL,
  streamKey
} from '@shared/protocol'
import type {
  FailCode,
  HelloMessage,
  HostMessage,
  InvokeMessage,
  PairMessage,
  StreamKind,
  StreamRef,
  SubscribeMessage
} from '@shared/protocol'
import type { AnnouncedProvider } from '@shared/providers'
import type {
  AgentDataEvent,
  BufferDelta,
  MachineIconChoice,
  MachineIconId,
  Platform,
  TerminalSize,
  TerminalSizeEvent
} from '@shared/types'
import { BUILD_ID } from '../buildInfo'
import { CLIENT_FRAME_MAX_BYTES, encodeFrame, FrameDecoder, FrameError, HOST_FRAME_MAX_BYTES } from '../net/framing'
import { platformName } from './createHost'
import type { HostEmit } from './createHost'
import type { HostDispatch, HostSendDispatch } from './dispatch'
import {
  ensureHostIdentity,
  ensureLocalToken,
  markHostLockStopping,
  removeHostLock,
  updateMachineIcon,
  updateMachineName,
  writeHostLock
} from './hostLock'
import type { HostIdentity, HostLock } from './hostLock'
import { listenExclusive, localEndpoint } from './localEndpoint'
import { invokeIdOf, parseClientMessage } from './protocolSchemas'
import { withRequestOrigin } from './requestOrigin'
import { eventScope, INVOKE_SCOPES, scopeAllows, strictestScope } from './scope'
import type { HostScope } from './scope'
import { SizeOwners } from './sizeOwners'
import { isAllowedBindAddress, normalizeIp } from './tailscale'

/** Lo que el servidor usa del anfitrión (`createHost`). */
export interface HostServerTarget {
  dispatch: HostDispatch
  send: HostSendDispatch
  onEmit(listener: HostEmit): () => void
  streamBuffer(kind: StreamKind, id: string, afterSeq?: number, epoch?: string): BufferDelta
}

export interface HostServerTimings {
  /** Para mandar `hello` tras conectar. */
  helloTimeoutMs: number
  pingIntervalMs: number
  /** Sin recibir nada del visor en este tiempo, se cierra la conexión. */
  pingTimeoutMs: number
  /** Cola de escritura a partir de la cual se cortan los streams de terminal de ese visor (`resync`). */
  streamCutBytes: number
  /** Cola a partir de la cual se cierra la conexión (un visor que no lee). */
  maxQueuedBytes: number
  /** Tras `fail`, lo que se espera a que el visor cierre antes de cortar. */
  closeGraceMs: number
}

export const DEFAULT_HOST_SERVER_TIMINGS: HostServerTimings = {
  helloTimeoutMs: 5000,
  pingIntervalMs: 15_000,
  pingTimeoutMs: 30_000,
  streamCutBytes: 4 * 1024 * 1024,
  maxQueuedBytes: 64 * 1024 * 1024,
  closeGraceMs: 1000
}

/** Conexiones TCP sin saludo aceptado a la vez, como mucho (lo que pase, se corta al llegar). */
export const MAX_PENDING_TCP_CONNECTIONS = 32
/** Como mucho una línea por minuto en el log por orígenes rechazados (con la cuenta de los que no se anotaron). */
const ORIGIN_REJECT_LOG_MS = 60_000

/** Lo que dice `welcome` de esta máquina. */
export interface HostDescription {
  platform: Platform
  hostVersion: string
  claudeVersion: string | null
  /** Proveedores que conoce este anfitrión (`welcome.providers`); omitido = no se manda. */
  providers?: AnnouncedProvider[]
}

/** Resultado de un intento de emparejar por TCP. */
export type PairOutcome =
  | { ok: true; token: string; deviceId: string }
  | { ok: false; code: Extract<FailCode, 'pair' | 'rate'>; message: string }

/** Un dispositivo autenticado por su token. */
export interface DeviceAuth {
  deviceId: string
  scope: HostScope
}

/** Dispositivos emparejados y códigos: lo que necesita la escucha TCP (lo da `network.ts`). */
export interface RemoteAccess {
  /** El dispositivo de ese token y su ámbito, o null. Nunca acepta el token local. */
  authenticateDevice(token: string): DeviceAuth | null
  /** Conexión aceptada de ese dispositivo (`lastSeenAt`). */
  deviceSeen(deviceId: string): void
  /** Token malo desde ese origen (al registro de seguridad). */
  authRejected(origin: string): void
  /** Intento de emparejar desde ese origen. No lanza. */
  pair(origin: string, message: PairMessage): Promise<PairOutcome>
  /** Avisa al revocar un dispositivo o sustituir su token. Devuelve la baja. */
  onDeviceRevoked(listener: (deviceId: string, reason: 'revoked' | 'replaced') => void): () => void
}

/** Dónde escucha por TCP. */
export interface TcpBinding {
  addresses: string[]
  port: number
}

export interface HostServerOptions {
  host: HostServerTarget
  identity: HostIdentity
  /** Ámbito que da un token por el endpoint local, o null si no vale. */
  authenticate(token: string): HostScope | null
  /** Sistema y versiones para `welcome` (se pide en cada saludo; `claude` puede haberse instalado después). */
  describe(): Promise<HostDescription>
  /** Compilación que se dice en `welcome`. Omitida = la de este build (`buildInfo.ts`). */
  buildId?: string
  /** Comprimir los marcos grandes en el endpoint local (por TCP siempre se comprime). */
  compress?: boolean
  /** Dispositivos y códigos para la escucha TCP (también con `setRemote`). */
  remote?: RemoteAccess
  timings?: Partial<HostServerTimings>
  now?: () => number
  /** Cambió el número de visores con saludo aceptado. */
  onViewerCountChange?(count: number): void
}

export const HELLO_MISSING_MESSAGE = 'La conexión tiene que empezar con el saludo.'
export const BAD_TOKEN_MESSAGE = 'Token no válido.'
export const PAIR_UNAVAILABLE_MESSAGE = 'Emparejar con un código solo se puede por Tailscale.'
export const PAIR_INVALID_MESSAGE = 'Petición de emparejamiento no válida.'
export const DEVICE_REVOKED_MESSAGE = 'Este dispositivo ya no tiene acceso a este equipo.'
export const DEVICE_REPLACED_MESSAGE = 'Este dispositivo se ha vuelto a emparejar: hay que conectar con el token nuevo.'
export const INVALID_MESSAGE = 'Mensaje no válido.'
export const RESPONSE_TOO_LARGE_MESSAGE = 'La respuesta es demasiado grande para mandarla.'
export const TCP_NOT_READY_MESSAGE = 'La escucha por Tailscale no está preparada en este anfitrión.'

export function incompatibleMessage(viewerProtocol: number): string {
  return (
    `Versiones de Orquesta incompatibles (este equipo habla el protocolo ${PROTOCOL} y el visor el ${viewerProtocol}). ` +
    'Actualiza Orquesta en los dos.'
  )
}

/** Comparación de tokens en tiempo constante (también con longitudes distintas). */
export function tokensMatch(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest()
  const hb = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(ha, hb)
}

/** Con el token local, ámbito `local`; con cualquier otro, nada. */
export function localTokenAuthenticator(localToken: string): (token: string) => HostScope | null {
  return (token) => (tokensMatch(token, localToken) ? 'local' : null)
}

interface StreamState extends StreamRef {
  /** Último `seq` mandado a este visor. */
  seq: number
}

/** Una escucha TCP (una por IP). */
interface TcpListener {
  address: string
  server: Server
}

type Transport = 'local' | 'tcp'

interface Connection {
  socket: Socket
  transport: Transport
  /** IP de quien se conecta (solo TCP; normalizada). */
  origin: string | null
  /** Escucha TCP por la que llegó (para cortarla si esa IP desaparece). */
  listener: TcpListener | null
  /** Dispositivo autenticado (solo TCP), para cortarlo si se revoca. */
  deviceId: string | null
  compress: boolean
  decoder: FrameDecoder
  /** null hasta `welcome`. */
  scope: HostScope | null
  /** Llegó `hello` (o `pair`) y se está preparando la respuesta. */
  greeting: boolean
  closed: boolean
  lastSeen: number
  helloTimer: NodeJS.Timeout | null
  streams: Map<string, StreamState>
  /** Capacidades que anunció el visor en `hello` (`CLIENT_CAP_RELAY`). */
  caps: string[]
}

/** Una petición del relé de Assist que espera la respuesta de un visor. */
interface RelayWait {
  conn: Connection
  resolve(reply: { ok: boolean; value?: unknown; error?: string; unreachable?: boolean }): void
}

export const RELAY_UNREACHABLE_MESSAGE = 'No se llega a esa máquina: abre una ventana de Orquesta conectada a ella.'
export const RELAY_TIMEOUT_MESSAGE = 'Esa máquina no respondió a tiempo.'

/** El relé de Assist por los visores conectados (`HostServer.relay`). */
export interface HostRelay {
  relay(machineId: string, op: string, args: unknown, timeoutMs: number): Promise<unknown>
}

const STREAM_EVENTS: Partial<Record<HostEventChannel, StreamKind>> = {
  [HOST_EVENT.agentData]: 'agent',
  [HOST_EVENT.procData]: 'proc'
}

/** Tamaño del PTY de una terminal: como su salida, solo a quien la sigue. */
const SIZE_EVENTS: Partial<Record<HostEventChannel, StreamKind>> = {
  [HOST_EVENT.agentSize]: 'agent',
  [HOST_EVENT.procSize]: 'proc'
}

/** Un `agent:size` / `proc:size` del anfitrión con la forma esperada; null si no. */
function sizeEventOf(payload: unknown): TerminalSizeEvent | null {
  if (typeof payload !== 'object' || payload === null) return null
  const { id, cols, rows } = payload as Record<string, unknown>
  if (typeof id !== 'string' || typeof cols !== 'number' || typeof rows !== 'number') return null
  return { id, cols, rows }
}

/** Ámbito necesario para seguir una terminal: el más exigente entre el de su evento y el de pedir su buffer. */
const STREAM_SCOPES: Record<StreamKind, HostScope> = {
  agent: strictestScope(eventScope(HOST_EVENT.agentData), INVOKE_SCOPES[HOST_INVOKE.agentBuffer]),
  proc: strictestScope(eventScope(HOST_EVENT.procData), INVOKE_SCOPES[HOST_INVOKE.procBuffer])
}

/** Versiones de un saludo o emparejamiento, aunque el resto no tenga la forma de este protocolo («incompatible»). */
function greetingVersions(raw: unknown): { protocol: number; minProtocol: number } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { t, protocol, minProtocol } = raw as Record<string, unknown>
  if ((t !== 'hello' && t !== 'pair') || typeof protocol !== 'number') return null
  return { protocol, minProtocol: typeof minProtocol === 'number' ? minProtocol : protocol }
}

/**
 * El origen (normalizado) de una conexión TCP si se acepta: de Tailscale, loopback o una de las IPs en las que se
 * escucha. Null: se corta sin responder.
 */
export function acceptedTcpOrigin(remoteAddress: unknown, ownAddresses: readonly string[]): string | null {
  const origin = normalizeIp(remoteAddress)?.address ?? null
  if (!origin) return null
  return isAllowedBindAddress(origin) || ownAddresses.includes(origin) ? origin : null
}

function isPairAttempt(raw: unknown): boolean {
  return typeof raw === 'object' && raw !== null && (raw as { t?: unknown }).t === 'pair'
}

/** IPv4 primero (para `host.lock`), sin repetidas y normalizadas. */
function sortAddresses(addresses: readonly string[]): string[] {
  const seen = new Map<string, 4 | 6>()
  for (const address of addresses) {
    const ip = normalizeIp(address)
    if (ip) seen.set(ip.address, ip.family)
  }
  return [...seen].sort((a, b) => a[1] - b[1]).map(([address]) => address)
}

function listenOn(server: Server, address: string, port: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const onError = (error: Error): void => reject(error)
    server.once('error', onError)
    server.listen({ host: address, port, exclusive: true }, () => {
      server.off('error', onError)
      const bound = server.address()
      resolve(typeof bound === 'object' && bound !== null ? bound.port : port)
    })
  })
}

function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!server.listening) return resolve()
    server.close(() => resolve())
  })
}

export class HostServer {
  private readonly server: Server
  private readonly connections = new Set<Connection>()
  private readonly timings: HostServerTimings
  private readonly now: () => number
  private unsubscribe: (() => void) | null = null
  private pingTimer: NodeJS.Timeout | null = null
  private viewers = 0
  private closing: Promise<void> | null = null
  private remote: RemoteAccess | null = null
  private remoteUnsubscribe: (() => void) | null = null
  private tcp: { port: number; listeners: TcpListener[] } | null = null
  /** Cambios de la escucha TCP, de uno en uno. */
  private tcpQueue: Promise<unknown> = Promise.resolve()
  private originRejects = { lastLogAt: 0, unlogged: 0 }
  /** Quién marcó el tamaño de cada terminal. */
  private readonly sizeOwners = new SizeOwners<Connection>()
  /** La conexión cuyo `send` se está atendiendo (null fuera de `send`). */
  private sender: Connection | null = null
  private relaySeq = 0
  private readonly relayWaits = new Map<number, RelayWait>()

  constructor(private readonly options: HostServerOptions) {
    this.timings = { ...DEFAULT_HOST_SERVER_TIMINGS, ...options.timings }
    this.now = options.now ?? Date.now
    this.server = createServer((socket) => this.accept(socket, 'local', null))
    if (options.remote) this.setRemote(options.remote)
  }

  /** Visores conectados con el saludo aceptado. */
  get viewerCount(): number {
    return this.viewers
  }

  /** Dónde escucha por TCP ahora (null: no escucha). */
  get tcpBinding(): TcpBinding | null {
    return this.tcp ? { addresses: this.tcp.listeners.map((l) => l.address), port: this.tcp.port } : null
  }

  /** Escucha en el endpoint. Rechaza con `EADDRINUSE` si ya hay otro anfitrión en él. */
  async listen(endpoint: string): Promise<void> {
    await listenExclusive(this.server, endpoint)
    // El error de escuchar ya lo recibe quien llama; a partir de aquí, solo se anota.
    this.server.on('error', (error) => console.error('[host] Error del servidor:', error))
    this.startCommon()
  }

  /** Dispositivos y códigos para la escucha TCP. Una sola vez. */
  setRemote(remote: RemoteAccess): void {
    if (this.remote) throw new Error('El acceso remoto ya está configurado.')
    this.remote = remote
    this.remoteUnsubscribe = remote.onDeviceRevoked((deviceId, reason) =>
      this.dropDevice(deviceId, reason === 'replaced' ? DEVICE_REPLACED_MESSAGE : DEVICE_REVOKED_MESSAGE)
    )
  }

  /**
   * Escucha por TCP en esas IPs (de Tailscale o loopback; cualquier otra se rechaza) y ese puerto (0 = uno libre,
   * el mismo para todas; si ya escuchaba, se mantiene el suyo). Si ya escuchaba, solo cambia lo que hace falta:
   * las IPs que ya no están se cierran (con sus conexiones) y las nuevas se abren; con otro puerto, todo de nuevo.
   * Si una IP falla, no queda nada escuchando y lanza (con el `code` de Node: `EADDRINUSE`…).
   */
  listenTcp(addresses: readonly string[], port: number): Promise<TcpBinding> {
    const run = this.tcpQueue.then(() => this.applyTcp(addresses, port))
    this.tcpQueue = run.catch(() => undefined)
    return run
  }

  /** Deja de escuchar por TCP y corta las conexiones que llegaron por ahí. */
  closeTcp(): Promise<void> {
    const run = this.tcpQueue.then(() => this.closeTcpNow())
    this.tcpQueue = run.catch(() => undefined)
    return run
  }

  /** Corta las conexiones de un dispositivo (revocado o con otro token), avisándole del motivo. */
  dropDevice(deviceId: string, message = DEVICE_REVOKED_MESSAGE): void {
    for (const conn of [...this.connections]) {
      if (conn.deviceId === deviceId) this.fail(conn, 'auth', message)
    }
  }

  /** Deja de escuchar (también por TCP) y cierra todas las conexiones. Idempotente. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      this.unsubscribe?.()
      this.unsubscribe = null
      this.remoteUnsubscribe?.()
      this.remoteUnsubscribe = null
      if (this.pingTimer) clearInterval(this.pingTimer)
      this.pingTimer = null
      for (const conn of [...this.connections]) this.destroy(conn)
      await this.closeTcp().catch(() => undefined)
      await closeServer(this.server)
    })()
    return this.closing
  }

  private startCommon(): void {
    if (this.unsubscribe) return
    this.unsubscribe = this.options.host.onEmit((channel, payload) => this.publish(channel, payload))
    this.pingTimer = setInterval(() => this.heartbeat(), this.timings.pingIntervalMs)
    this.pingTimer.unref()
  }

  // ── Escucha TCP ─────────────────────────────────────────────────────────────────────────────────────────

  private async applyTcp(requested: readonly string[], port: number): Promise<TcpBinding> {
    if (this.closing) throw new Error('El servidor se está cerrando.')
    if (!this.remote) throw new Error(TCP_NOT_READY_MESSAGE)
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Puerto no válido.')
    const addresses = sortAddresses(requested)
    if (addresses.length === 0) throw new Error('No hay ninguna IP de Tailscale en la que escuchar.')
    // Nunca `0.0.0.0`, `::` ni una IP de LAN: aunque quien llama ya filtra, aquí se vuelve a mirar.
    const forbidden = addresses.find((address) => !isAllowedBindAddress(address))
    if (forbidden) throw new Error(`No se escucha en ${forbidden}: no es una IP de Tailscale.`)

    if (this.tcp && port !== 0 && port !== this.tcp.port) await this.closeTcpNow()
    const current = this.tcp ?? { port, listeners: [] }
    this.tcp = current
    for (const listener of [...current.listeners]) {
      if (!addresses.includes(listener.address)) await this.closeListener(listener)
    }
    try {
      for (const address of addresses) {
        if (current.listeners.some((l) => l.address === address)) continue
        const listener: TcpListener = { address, server: createServer() }
        listener.server.on('connection', (socket) => this.acceptTcp(socket, listener))
        // El de antes (si ya escuchaba) o el pedido; con 0, el que dé la primera IP vale para las demás.
        const bound = await listenOn(listener.server, address, current.port)
        listener.server.on('error', (error) => console.error(`[host] Error de la escucha en ${address}:`, error))
        current.port = bound
        current.listeners.push(listener)
      }
    } catch (error) {
      await this.closeTcpNow()
      throw error
    }
    this.startCommon()
    return { addresses: current.listeners.map((l) => l.address), port: current.port }
  }

  private async closeTcpNow(): Promise<void> {
    const tcp = this.tcp
    this.tcp = null
    if (!tcp) return
    await Promise.all(tcp.listeners.map((listener) => this.closeListener(listener, tcp)))
  }

  /** Cierra una escucha y corta las conexiones que llegaron por ella. */
  private async closeListener(listener: TcpListener, tcp = this.tcp): Promise<void> {
    if (tcp) tcp.listeners = tcp.listeners.filter((l) => l !== listener)
    for (const conn of [...this.connections]) if (conn.listener === listener) this.destroy(conn)
    await closeServer(listener.server)
  }

  private acceptTcp(socket: Socket, listener: TcpListener): void {
    const own = this.tcp?.listeners.map((l) => l.address) ?? []
    const origin = acceptedTcpOrigin(socket.remoteAddress, own)
    if (!origin) {
      this.rejectOrigin(normalizeIp(socket.remoteAddress)?.address ?? null)
      socket.destroy()
      return
    }
    let pending = 0
    for (const conn of this.connections) if (conn.transport === 'tcp' && !conn.scope && !conn.closed) pending++
    if (pending >= MAX_PENDING_TCP_CONNECTIONS) {
      socket.destroy()
      return
    }
    this.accept(socket, 'tcp', listener, origin)
  }

  /** Origen fuera de Tailscale: se corta sin responder y se anota (como mucho una línea por minuto). */
  private rejectOrigin(origin: string | null): void {
    const now = this.now()
    if (now - this.originRejects.lastLogAt < ORIGIN_REJECT_LOG_MS) {
      this.originRejects.unlogged++
      return
    }
    const more = this.originRejects.unlogged
    this.originRejects = { lastLogAt: now, unlogged: 0 }
    console.warn(
      `[host] Conexión por TCP rechazada: el origen ${origin ?? 'desconocido'} no es de Tailscale` +
        (more > 0 ? ` (y ${more} más desde la última vez).` : '.')
    )
  }

  // ── Conexiones ──────────────────────────────────────────────────────────────────────────────────────────

  private accept(socket: Socket, transport: Transport, listener: TcpListener | null, origin: string | null = null): void {
    if (this.closing) {
      socket.destroy()
      return
    }
    const conn: Connection = {
      socket,
      transport,
      origin,
      listener,
      deviceId: null,
      compress: transport === 'tcp' || this.options.compress === true,
      decoder: new FrameDecoder({ maxBytes: CLIENT_FRAME_MAX_BYTES }),
      scope: null,
      greeting: false,
      closed: false,
      lastSeen: this.now(),
      helloTimer: null,
      streams: new Map(),
      caps: []
    }
    this.connections.add(conn)
    conn.helloTimer = setTimeout(() => this.fail(conn, 'auth', HELLO_MISSING_MESSAGE), this.timings.helloTimeoutMs)
    socket.on('data', (chunk: Buffer) => this.receive(conn, chunk))
    socket.on('error', () => this.destroy(conn))
    socket.on('close', () => this.forget(conn))
  }

  private receive(conn: Connection, chunk: Buffer): void {
    if (conn.closed) return
    conn.lastSeen = this.now()
    try {
      conn.decoder.push(chunk, (raw) => {
        if (!conn.closed) this.handle(conn, raw)
      })
    } catch (error) {
      if (error instanceof FrameError) console.warn(`[host] Conexión cerrada: ${error.message}`)
      else console.error('[host] Error al atender un mensaje:', error)
      this.destroy(conn)
    }
  }

  private handle(conn: Connection, raw: unknown): void {
    if (!conn.scope) {
      // Antes de `welcome` solo vale saludar; mientras se prepara la respuesta no se atiende nada más.
      if (conn.greeting) return
      this.greet(conn, raw)
      return
    }
    const message = parseClientMessage(raw)
    if (!message) {
      const id = invokeIdOf(raw)
      if (id !== null) this.write(conn, { t: 'res', id, ok: false, error: INVALID_MESSAGE })
      return
    }
    switch (message.t) {
      case 'inv':
        void this.invoke(conn, conn.scope, message)
        return
      case 'send':
        // Lo que emita el anfitrión mientras (`agent:size` tras un `resize`) es de esta conexión.
        this.sender = conn
        try {
          this.options.host.send(message.ch, message.args, conn.scope)
        } finally {
          this.sender = null
        }
        return
      case 'sub':
        this.subscribe(conn, conn.scope, message)
        return
      case 'unsub':
        for (const stream of message.streams) conn.streams.delete(streamKey(stream))
        return
      case 'ping':
        this.write(conn, { t: 'pong' })
        return
      case 'relay-reply': {
        // Solo vale la respuesta del mismo visor al que se pidió.
        const wait = this.relayWaits.get(message.id)
        if (!wait || wait.conn !== conn) return
        this.relayWaits.delete(message.id)
        wait.resolve(message)
        return
      }
      case 'pong':
      case 'hello':
      case 'pair':
        return
    }
  }

  // ── Relé de Assist ──────────────────────────────────────────────────────────────────────────────────────

  /**
   * Pide una operación del relé (`RELAY_OPS`) a los visores de ámbito `full` o más que la anuncian, primero el local.
   * Si uno no llega a esa máquina (no la tiene marcada o conectada), prueba el siguiente. Con todo, `timeoutMs` como
   * mucho. Lanza con un mensaje en español si ninguno puede.
   */
  async relay(machineId: string, op: string, args: unknown, timeoutMs: number): Promise<unknown> {
    const deadline = this.now() + timeoutMs
    const candidates = [...this.connections]
      .filter((c) => !c.closed && c.scope && scopeAllows(c.scope, 'full') && c.caps.includes(CLIENT_CAP_RELAY))
      .sort((a, b) => (a.transport === b.transport ? 0 : a.transport === 'local' ? -1 : 1))
    let timedOut = false
    for (const conn of candidates) {
      const left = deadline - this.now()
      if (left <= 0) {
        timedOut = true
        break
      }
      const id = ++this.relaySeq
      const reply = await new Promise<{ ok: boolean; value?: unknown; error?: string; unreachable?: boolean } | null>(
        (resolve) => {
          const timer = setTimeout(() => {
            this.relayWaits.delete(id)
            resolve(null)
          }, left)
          this.relayWaits.set(id, {
            conn,
            resolve: (r) => {
              clearTimeout(timer)
              resolve(r)
            }
          })
          if (!this.write(conn, { t: 'relay', id, machineId, op, args })) {
            this.relayWaits.delete(id)
            clearTimeout(timer)
            resolve({ ok: false, unreachable: true })
          }
        }
      )
      if (reply === null) {
        timedOut = true
        break
      }
      if (reply.ok) return reply.value
      if (!reply.unreachable) throw new Error(reply.error || 'No se pudo hacer en esa máquina.')
    }
    throw new Error(timedOut ? RELAY_TIMEOUT_MESSAGE : RELAY_UNREACHABLE_MESSAGE)
  }

  private greet(conn: Connection, raw: unknown): void {
    this.clearHelloTimer(conn)
    const versions = greetingVersions(raw)
    if (versions && (versions.minProtocol > PROTOCOL || versions.protocol < MIN_PROTOCOL)) {
      this.fail(conn, 'incompatible', incompatibleMessage(versions.protocol))
      return
    }
    const message = parseClientMessage(raw)
    if (isPairAttempt(raw)) {
      const remote = this.remote
      if (conn.transport !== 'tcp' || !remote || conn.origin === null) {
        this.fail(conn, 'pair', PAIR_UNAVAILABLE_MESSAGE)
        return
      }
      if (message?.t !== 'pair') {
        this.fail(conn, 'pair', PAIR_INVALID_MESSAGE)
        return
      }
      conn.greeting = true
      void this.pair(conn, remote, conn.origin, message)
      return
    }
    if (message?.t !== 'hello') {
      this.fail(conn, 'auth', HELLO_MISSING_MESSAGE)
      return
    }
    const scope = conn.transport === 'tcp' ? this.authenticateDevice(conn, message.token) : this.options.authenticate(message.token)
    if (!scope) {
      this.fail(conn, 'auth', BAD_TOKEN_MESSAGE)
      return
    }
    conn.greeting = true
    conn.caps = message.caps ?? []
    void this.welcome(conn, scope, message)
  }

  /** Por TCP: solo tokens de dispositivo, nunca `local`. Un token malo va al registro de seguridad. */
  private authenticateDevice(conn: Connection, token: string): HostScope | null {
    const device = this.remote?.authenticateDevice(token) ?? null
    if (!device || device.scope === 'local') {
      if (conn.origin !== null) this.remote?.authRejected(conn.origin)
      return null
    }
    conn.deviceId = device.deviceId
    return device.scope
  }

  private async welcome(conn: Connection, scope: HostScope, hello: HelloMessage): Promise<void> {
    let description: HostDescription
    try {
      description = await this.options.describe()
    } catch (error) {
      console.error('[host] No se pudo describir la máquina para el saludo:', error)
      description = { platform: platformName(process.platform), hostVersion: '', claudeVersion: null }
    }
    // Revocado mientras tanto: `dropDevice` ya la cerró.
    if (conn.closed) return
    conn.greeting = false
    conn.scope = scope
    conn.lastSeen = this.now()
    if (conn.deviceId !== null) this.remote?.deviceSeen(conn.deviceId)
    this.write(conn, {
      t: 'welcome',
      protocol: Math.min(PROTOCOL, hello.protocol),
      machineId: this.options.identity.machineId,
      machineName: this.options.identity.name,
      // Solo si su dueño eligió uno (sin él, cada visor pone el de su tipo).
      ...(this.options.identity.icon ? { machineIcon: this.options.identity.icon } : {}),
      platform: description.platform,
      hostVersion: description.hostVersion,
      buildId: this.options.buildId ?? BUILD_ID,
      claudeVersion: description.claudeVersion,
      // Aditivo: un visor antiguo lo ignora; uno nuevo solo pide los proveedores que estén aquí.
      ...(description.providers ? { providers: description.providers } : {}),
      now: Date.now(),
      scope,
      // Ajustes por nivel y su cascada (`config:level-*`, `cascade:*` y `agent-defaults:*-level`) y ajustes por IA
      // (`AGENTS.md`, subagentes de Grok y `provider-defaults:*-level`).
      // Copia continua en GitHub (`backup:*`).
      // Assist (`assist:*`, `agent:deliver`).
      caps: [
        CAP_CONFIG_LEVELS,
        CAP_PROVIDER_SETTINGS,
        CAP_INSTALL_GROK,
        CAP_TURN_TIMELINE,
        CAP_INITIAL_PROMPT,
        CAP_BACKUP,
        CAP_ASSIST,
        CAP_DOCS
      ]
    })
    this.countViewers()
  }

  /** `pair` por TCP: si el código vale, `paired` con el token (una sola vez) y cierre; si no, `fail`. */
  private async pair(conn: Connection, remote: RemoteAccess, origin: string, message: PairMessage): Promise<void> {
    let outcome: PairOutcome
    try {
      outcome = await remote.pair(origin, message)
    } catch (error) {
      console.error('[host] Error al emparejar:', error instanceof Error ? error.message : error)
      outcome = { ok: false, code: 'pair', message: PAIR_INVALID_MESSAGE }
    }
    if (conn.closed) return
    if (!outcome.ok) {
      this.fail(conn, outcome.code, outcome.message)
      return
    }
    this.finish(conn, { t: 'paired', token: outcome.token, machineId: this.options.identity.machineId, deviceId: outcome.deviceId })
  }

  private async invoke(conn: Connection, scope: HostScope, message: InvokeMessage): Promise<void> {
    const { id } = message
    let result: IpcResult<unknown>
    try {
      // `dispatch` no lanza; por si acaso, un fallo aquí no puede dejar la petición sin respuesta. Con quién lo pidió
      // (para el registro de seguridad: el perfil de energía).
      result = await withRequestOrigin({ deviceId: conn.deviceId }, () =>
        this.options.host.dispatch(message.ch, message.args, scope)
      )
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : 'Error inesperado' }
    }
    if (conn.closed) return
    const response: HostMessage = result.ok
      ? { t: 'res', id, ok: true, value: result.value }
      : { t: 'res', id, ok: false, error: result.error }
    if (!this.write(conn, response) && !conn.closed) {
      this.write(conn, { t: 'res', id, ok: false, error: RESPONSE_TOO_LARGE_MESSAGE })
    }
  }

  private subscribe(conn: Connection, scope: HostScope, message: SubscribeMessage): void {
    for (const stream of message.streams) {
      if (!scopeAllows(scope, STREAM_SCOPES[stream.kind])) continue
      const key = streamKey(stream)
      // Fuera antes de la foto: lo que la foto emita (lo pendiente del PTY) ya va dentro de ella.
      conn.streams.delete(key)
      let delta: BufferDelta
      try {
        delta = this.options.host.streamBuffer(stream.kind, stream.id, stream.afterSeq, stream.epoch)
      } catch (error) {
        console.error(`[host] No se pudo leer el buffer de ${key}:`, error)
        continue
      }
      const { size: ptySize, ...rest } = delta
      const size: TerminalSize | undefined = ptySize && { ...ptySize, owner: this.sizeOwners.ownerFor(key, conn) }
      if (!this.write(conn, { t: 'buf', kind: stream.kind, id: stream.id, ...rest, ...(size ? { size } : {}) })) continue
      conn.streams.set(key, { kind: stream.kind, id: stream.id, seq: delta.seq })
    }
  }

  // ── Eventos ─────────────────────────────────────────────────────────────────────────────────────────────

  private publish(channel: HostEventChannel, payload: unknown): void {
    const kind = STREAM_EVENTS[channel]
    if (kind) {
      this.publishStream(kind, channel, payload as AgentDataEvent)
      return
    }
    const sizeKind = SIZE_EVENTS[channel]
    if (sizeKind) {
      this.publishSize(sizeKind, channel, payload)
      return
    }
    const required = eventScope(channel)
    const frames = new FrameCache(() => ({ t: 'ev', ch: channel, p: payload }), (m, c) => this.encode(m, c))
    for (const conn of this.connections) {
      if (!conn.scope || conn.closed || !scopeAllows(conn.scope, required)) continue
      const frame = frames.get(conn.compress)
      if (!frame) return
      this.writeFrame(conn, frame)
    }
  }

  private publishStream(kind: StreamKind, channel: HostEventChannel, event: AgentDataEvent): void {
    const key = streamKey({ kind, id: event.id })
    const frames = new FrameCache(() => ({ t: 'ev', ch: channel, p: event }), (m, c) => this.encode(m, c))
    for (const conn of this.connections) {
      const stream = conn.streams.get(key)
      if (!stream || conn.closed || !conn.scope || !scopeAllows(conn.scope, STREAM_SCOPES[kind])) continue
      if (event.seq !== stream.seq + 1) {
        // No sigue a lo mandado (p. ej. el agente se quitó y se reanudó, y su `seq` volvió a empezar).
        conn.streams.delete(key)
        this.write(conn, { t: 'resync', kind, id: event.id })
        continue
      }
      if (conn.socket.writableLength > this.timings.streamCutBytes) {
        this.cutStreams(conn)
        continue
      }
      const frame = frames.get(conn.compress)
      if (!frame) return
      if (this.writeFrame(conn, frame)) stream.seq = event.seq
    }
  }

  /**
   * Tamaño del PTY de una terminal a quien la sigue, con quién lo marcó visto desde cada conexión. Si lo emitió el
   * `send` de una conexión (su `resize`), esa pasa a ser la dueña; si no (el PTY arrancó), no lo es nadie.
   */
  private publishSize(kind: StreamKind, channel: HostEventChannel, payload: unknown): void {
    const event = sizeEventOf(payload)
    if (!event) return
    const key = streamKey({ kind, id: event.id })
    if (!this.sender) this.sizeOwners.clear(key)
    else if (!this.sender.closed) this.sizeOwners.claim(key, this.sender)
    for (const conn of this.connections) {
      if (conn.closed || !conn.scope || !conn.streams.has(key) || !scopeAllows(conn.scope, STREAM_SCOPES[kind])) continue
      this.write(conn, { t: 'ev', ch: channel, p: { ...event, owner: this.sizeOwners.ownerFor(key, conn) } })
    }
  }

  /** Visor lento: fuera sus streams; volverá a suscribirse con su último `seq`. */
  private cutStreams(conn: Connection): void {
    const streams = [...conn.streams.values()]
    conn.streams.clear()
    for (const stream of streams) this.write(conn, { t: 'resync', kind: stream.kind, id: stream.id })
  }

  private heartbeat(): void {
    const now = this.now()
    for (const conn of [...this.connections]) {
      if (!conn.scope || conn.closed) continue
      if (now - conn.lastSeen > this.timings.pingTimeoutMs) {
        console.warn('[host] Visor sin respuesta: se cierra la conexión.')
        this.destroy(conn)
        continue
      }
      this.write(conn, { t: 'ping' })
    }
  }

  // ── Escritura y cierre ──────────────────────────────────────────────────────────────────────────────────

  private encode(message: HostMessage, compress: boolean): Buffer | null {
    try {
      return encodeFrame(message, { maxBytes: HOST_FRAME_MAX_BYTES, compress })
    } catch (error) {
      console.error(`[host] No se pudo mandar un mensaje ${message.t}:`, error instanceof Error ? error.message : error)
      return null
    }
  }

  private write(conn: Connection, message: HostMessage): boolean {
    if (conn.closed) return false
    const frame = this.encode(message, conn.compress)
    return frame !== null && this.writeFrame(conn, frame)
  }

  private writeFrame(conn: Connection, frame: Buffer): boolean {
    if (conn.closed) return false
    if (conn.socket.writableLength > this.timings.maxQueuedBytes) {
      console.warn('[host] Visor que no lee: se cierra la conexión.')
      this.destroy(conn)
      return false
    }
    conn.socket.write(frame)
    return true
  }

  /** `fail` y cierre ordenado (el visor lo lee antes del fin); si no cierra él, se corta. */
  private fail(conn: Connection, code: FailCode, message: string): void {
    this.finish(conn, { t: 'fail', code, message })
  }

  /** Último mensaje y cierre ordenado; si el visor no cierra, se corta. */
  private finish(conn: Connection, message: HostMessage): void {
    if (conn.closed) return
    this.write(conn, message)
    this.markClosed(conn)
    conn.socket.end()
    setTimeout(() => conn.socket.destroy(), this.timings.closeGraceMs).unref()
  }

  private destroy(conn: Connection): void {
    this.markClosed(conn)
    conn.socket.destroy()
  }

  private markClosed(conn: Connection): void {
    if (conn.closed) return
    conn.closed = true
    // Lo que se le pidió por el relé y no contestó: que pruebe otro visor.
    for (const [id, wait] of this.relayWaits) {
      if (wait.conn !== conn) continue
      this.relayWaits.delete(id)
      wait.resolve({ ok: false, unreachable: true })
    }
    conn.streams.clear()
    this.sizeOwners.release(conn)
    this.clearHelloTimer(conn)
    this.countViewers()
  }

  private forget(conn: Connection): void {
    this.markClosed(conn)
    this.connections.delete(conn)
  }

  private clearHelloTimer(conn: Connection): void {
    if (conn.helloTimer) clearTimeout(conn.helloTimer)
    conn.helloTimer = null
  }

  private countViewers(): void {
    let count = 0
    for (const conn of this.connections) if (conn.scope && !conn.closed) count++
    if (count === this.viewers) return
    this.viewers = count
    try {
      this.options.onViewerCountChange?.(count)
    } catch (error) {
      console.error('[host] Error al avisar de los visores:', error)
    }
  }
}

/** Un mensaje codificado como mucho dos veces (sin comprimir y comprimido), y solo si alguien lo necesita. */
class FrameCache {
  private readonly frames: [Buffer | null | undefined, Buffer | null | undefined] = [undefined, undefined]

  constructor(
    private readonly message: () => HostMessage,
    private readonly encode: (message: HostMessage, compress: boolean) => Buffer | null
  ) {}

  get(compress: boolean): Buffer | null {
    const i = compress ? 1 : 0
    if (this.frames[i] === undefined) this.frames[i] = this.encode(this.message(), compress)
    return this.frames[i] ?? null
  }
}

// ── Servidor local (visor de esta máquina) ──────────────────────────────────────────────────────────────────

export interface LocalHostServerOptions {
  host: HostServerTarget
  /** Carpeta de datos del anfitrión (absoluta). */
  userDataDir: string
  /** Versión de Orquesta (para el lock; la de `welcome` sale de `hostInfo`). */
  hostVersion: string
  /** Compilación (lock y `welcome`). Omitida = la de este build (`buildInfo.ts`). */
  buildId?: string
  /** ISO: cuándo arrancó el proceso (para el lock). Omitida = ahora. */
  startedAt?: string
  platform?: NodeJS.Platform
  /** Solo tests: otro endpoint. */
  endpoint?: string
  timings?: Partial<HostServerTimings>
  onViewerCountChange?(count: number): void
}

export interface LocalHostServer {
  server: HostServer
  endpoint: string
  identity: HostIdentity
  lock: HostLock
  /** Apunta en `host.lock` dónde escucha por TCP (o null). Después de `close()`, ya no cambia nada. */
  setTcp(tcp: HostLock['tcp']): Promise<void>
  /**
   * Cambia el nombre de la máquina en `host.json` (`updateMachineName`) y en `identity`: los `welcome` siguientes ya
   * lo dicen. Devuelve la identidad nueva.
   */
  rename(name: string): Promise<HostIdentity>
  /**
   * Cambia (o, con null, quita) el icono de la máquina en `host.json` (`updateMachineIcon`) y en `identity`: los
   * `welcome` siguientes ya lo dicen. Devuelve el elegido.
   */
  setIcon(icon: MachineIconId | null): Promise<MachineIconChoice>
  /**
   * Marca el lock `stopping` (si sigue siendo suyo), deja de escuchar y cierra las conexiones. El lock se queda:
   * un visor que llegue ahora espera a que se borre (`releaseLock`) en vez de lanzar otro anfitrión.
   */
  close(): Promise<void>
  /** Borra el lock si sigue siendo suyo. Después de `close()` y de guardarlo todo (`host.shutdown()`). */
  releaseLock(): Promise<void>
}

/**
 * Prepara `host.json` y el token local, escucha en el endpoint local (rechaza con `EADDRINUSE` si ya hay un
 * anfitrión con esta carpeta de datos) y, ya escuchando, escribe `host.lock`.
 */
export async function startLocalHostServer(options: LocalHostServerOptions): Promise<LocalHostServer> {
  const platform = options.platform ?? process.platform
  const buildId = options.buildId ?? BUILD_ID
  const identity = await ensureHostIdentity(options.userDataDir)
  const token = await ensureLocalToken(options.userDataDir)
  const endpoint = options.endpoint ?? localEndpoint(options.userDataDir, platform)
  const server = new HostServer({
    host: options.host,
    identity,
    authenticate: localTokenAuthenticator(token),
    describe: async () => {
      const info = await options.host.dispatch(HOST_INVOKE.hostInfo, [], 'local')
      if (!info.ok) return { platform: platformName(platform), hostVersion: options.hostVersion, claudeVersion: null }
      return {
        platform: info.value.platform,
        hostVersion: info.value.appVersion,
        claudeVersion: info.value.claudeVersion,
        // Sin rutas: al visor solo le hace falta qué proveedores hay y su versión.
        ...(info.value.providers ? { providers: info.value.providers.map(({ id, version }) => ({ id, version })) } : {})
      }
    },
    buildId,
    timings: options.timings,
    onViewerCountChange: options.onViewerCountChange
  })
  await server.listen(endpoint)
  const lock: HostLock = {
    pid: process.pid,
    version: options.hostVersion,
    buildId,
    protocol: PROTOCOL,
    machineId: identity.machineId,
    endpoint,
    tcp: null,
    startedAt: options.startedAt ?? new Date().toISOString()
  }
  try {
    await writeHostLock(options.userDataDir, lock)
  } catch (error) {
    await server.close()
    throw error
  }
  // Las escrituras del lock, de una en una: un `tcp` que llegue tarde no puede borrar la marca de «parando».
  let lockWrites: Promise<void> = Promise.resolve()
  let stopping = false
  const queueLockWrite = (write: () => Promise<void>): Promise<void> => {
    const run = lockWrites.then(write)
    lockWrites = run.catch(() => undefined)
    return run
  }
  return {
    server,
    endpoint,
    identity,
    lock,
    setTcp: (tcp) =>
      queueLockWrite(async () => {
        if (stopping) return
        if (lock.tcp?.addr === tcp?.addr && lock.tcp?.port === tcp?.port) return
        lock.tcp = tcp ? { addr: tcp.addr, port: tcp.port } : null
        await writeHostLock(options.userDataDir, lock)
      }),
    rename: async (name) => {
      // `identity` es el mismo objeto que lee el servidor en cada `welcome`.
      const renamed = await updateMachineName(options.userDataDir, identity.machineId, name)
      identity.name = renamed.name
      return { machineId: identity.machineId, name: identity.name }
    },
    setIcon: async (icon) => {
      const changed = await updateMachineIcon(options.userDataDir, identity.machineId, icon)
      if (changed.icon) identity.icon = changed.icon
      else delete identity.icon
      return { machineId: identity.machineId, icon: changed.icon }
    },
    close: async () => {
      // Primero la marca: entre dejar de escuchar y borrar el lock, un visor no debe tomarlo por viejo.
      await queueLockWrite(async () => {
        stopping = true
        await markHostLockStopping(options.userDataDir, lock.pid)
      }).catch((error: unknown) => console.error('[host] No se pudo marcar host.lock como «parando»:', error))
      await server.close()
    },
    releaseLock: () => removeHostLock(options.userDataDir, lock.pid)
  }
}
