// Servidor del protocolo de máquinas (`@shared/protocol`) sobre `node:net`. Hoy escucha solo en el endpoint local
// (pipe con nombre en Windows); más adelante también por TCP en las IPs de Tailscale, con el mismo código.
//
// - Saludo: `hello` con token (comparado en tiempo constante) → ámbito de la conexión → `welcome`; si no vale o el
//   protocolo no es compatible, `fail` y cierre. Antes de `welcome` no se atiende nada más.
// - `inv` → `dispatch(canal, args, ámbito)` → `res` con el mismo id; `send` → `send` del anfitrión.
// - Eventos: los de terminal (`agent:data`, `proc:data`) solo a quien está suscrito a ese stream; los demás, a
//   todas las conexiones. Se codifican una vez y el mismo marco va a todas.
// - `sub`: primero lo que falta desde `afterSeq` (`buf`) y después los eventos en vivo. Todo es síncrono en este
//   proceso, así que entre la foto y el registro no se cuela nada: sin huecos ni duplicados. Si un evento no sigue
//   al último `seq` mandado (el agente volvió a empezar), se manda `resync` en vez de un hueco.
// - Contrapresión: si la cola de escritura de un visor pasa de 4 MB, se le cortan los streams y se le manda
//   `resync` (volverá a suscribirse con su último `seq`). Los demás eventos siguen; con 64 MB, se le cierra.
// - `ping` cada 15 s; sin noticias del visor en 30 s, se le cierra. El fallo de una conexión no toca a las demás.

import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:net'
import type { Server, Socket } from 'node:net'
import { HOST_EVENT, HOST_INVOKE } from '@shared/ipc'
import type { HostEventChannel, IpcResult } from '@shared/ipc'
import { MIN_PROTOCOL, PROTOCOL, streamKey } from '@shared/protocol'
import type {
  FailCode,
  HelloMessage,
  HostMessage,
  InvokeMessage,
  StreamKind,
  StreamRef,
  SubscribeMessage
} from '@shared/protocol'
import type { AgentDataEvent, BufferDelta, Platform } from '@shared/types'
import { BUILD_ID } from '../buildInfo'
import { CLIENT_FRAME_MAX_BYTES, encodeFrame, FrameDecoder, FrameError, HOST_FRAME_MAX_BYTES } from '../net/framing'
import { platformName } from './createHost'
import type { HostEmit } from './createHost'
import type { HostDispatch, HostSendDispatch } from './dispatch'
import { ensureHostIdentity, ensureLocalToken, markHostLockStopping, removeHostLock, writeHostLock } from './hostLock'
import type { HostIdentity, HostLock } from './hostLock'
import { listenExclusive, localEndpoint } from './localEndpoint'
import { invokeIdOf, parseClientMessage } from './protocolSchemas'
import { INVOKE_SCOPES, scopeAllows } from './scope'
import type { HostScope } from './scope'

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

/** Lo que dice `welcome` de esta máquina. */
export interface HostDescription {
  platform: Platform
  hostVersion: string
  claudeVersion: string | null
}

export interface HostServerOptions {
  host: HostServerTarget
  identity: HostIdentity
  /** Ámbito que da un token, o null si no vale. */
  authenticate(token: string): HostScope | null
  /** Sistema y versiones para `welcome` (se pide en cada saludo; `claude` puede haberse instalado después). */
  describe(): Promise<HostDescription>
  /** Compilación que se dice en `welcome`. Omitida = la de este build (`buildInfo.ts`). */
  buildId?: string
  /** Comprimir los marcos grandes (solo TCP). */
  compress?: boolean
  timings?: Partial<HostServerTimings>
  now?: () => number
  /** Cambió el número de visores con saludo aceptado. */
  onViewerCountChange?(count: number): void
}

export const HELLO_MISSING_MESSAGE = 'La conexión tiene que empezar con el saludo.'
export const BAD_TOKEN_MESSAGE = 'Token no válido.'
export const PAIR_UNAVAILABLE_MESSAGE = 'Emparejar con un código aún no está disponible en este equipo.'
export const INVALID_MESSAGE = 'Mensaje no válido.'
export const RESPONSE_TOO_LARGE_MESSAGE = 'La respuesta es demasiado grande para mandarla.'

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

interface Connection {
  socket: Socket
  decoder: FrameDecoder
  /** null hasta `welcome`. */
  scope: HostScope | null
  /** Llegó `hello` y se está preparando `welcome`. */
  greeting: boolean
  closed: boolean
  lastSeen: number
  helloTimer: NodeJS.Timeout | null
  streams: Map<string, StreamState>
}

const STREAM_EVENTS: Partial<Record<HostEventChannel, StreamKind>> = {
  [HOST_EVENT.agentData]: 'agent',
  [HOST_EVENT.procData]: 'proc'
}

/** Ámbito necesario para seguir una terminal: el mismo que para pedir su buffer. */
const STREAM_SCOPES: Record<StreamKind, HostScope> = {
  agent: INVOKE_SCOPES[HOST_INVOKE.agentBuffer],
  proc: INVOKE_SCOPES[HOST_INVOKE.procBuffer]
}

/** Versiones de un saludo, aunque el resto no tenga la forma de este protocolo (para decir «incompatible»). */
function helloVersions(raw: unknown): { protocol: number; minProtocol: number } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { t, protocol, minProtocol } = raw as Record<string, unknown>
  if (t !== 'hello' || typeof protocol !== 'number') return null
  return { protocol, minProtocol: typeof minProtocol === 'number' ? minProtocol : protocol }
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

  constructor(private readonly options: HostServerOptions) {
    this.timings = { ...DEFAULT_HOST_SERVER_TIMINGS, ...options.timings }
    this.now = options.now ?? Date.now
    this.server = createServer((socket) => this.accept(socket))
  }

  /** Visores conectados con el saludo aceptado. */
  get viewerCount(): number {
    return this.viewers
  }

  /** Escucha en el endpoint. Rechaza con `EADDRINUSE` si ya hay otro anfitrión en él. */
  async listen(endpoint: string): Promise<void> {
    await listenExclusive(this.server, endpoint)
    // El error de escuchar ya lo recibe quien llama; a partir de aquí, solo se anota.
    this.server.on('error', (error) => console.error('[host] Error del servidor:', error))
    this.unsubscribe = this.options.host.onEmit((channel, payload) => this.publish(channel, payload))
    this.pingTimer = setInterval(() => this.heartbeat(), this.timings.pingIntervalMs)
    this.pingTimer.unref()
  }

  /** Deja de escuchar y cierra todas las conexiones. Idempotente. */
  close(): Promise<void> {
    this.closing ??= new Promise<void>((resolve) => {
      this.unsubscribe?.()
      this.unsubscribe = null
      if (this.pingTimer) clearInterval(this.pingTimer)
      this.pingTimer = null
      for (const conn of [...this.connections]) this.destroy(conn)
      if (!this.server.listening) return resolve()
      this.server.close(() => resolve())
    })
    return this.closing
  }

  // ── Conexiones ──────────────────────────────────────────────────────────────────────────────────────────

  private accept(socket: Socket): void {
    if (this.closing) {
      socket.destroy()
      return
    }
    const conn: Connection = {
      socket,
      decoder: new FrameDecoder({ maxBytes: CLIENT_FRAME_MAX_BYTES }),
      scope: null,
      greeting: false,
      closed: false,
      lastSeen: this.now(),
      helloTimer: null,
      streams: new Map()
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
        this.options.host.send(message.ch, message.args, conn.scope)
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
      case 'pong':
      case 'hello':
      case 'pair':
        return
    }
  }

  private greet(conn: Connection, raw: unknown): void {
    this.clearHelloTimer(conn)
    const versions = helloVersions(raw)
    if (versions && (versions.minProtocol > PROTOCOL || versions.protocol < MIN_PROTOCOL)) {
      this.fail(conn, 'incompatible', incompatibleMessage(versions.protocol))
      return
    }
    const message = parseClientMessage(raw)
    if (message?.t === 'pair') {
      this.fail(conn, 'pair', PAIR_UNAVAILABLE_MESSAGE)
      return
    }
    if (message?.t !== 'hello') {
      this.fail(conn, 'auth', HELLO_MISSING_MESSAGE)
      return
    }
    const scope = this.options.authenticate(message.token)
    if (!scope) {
      this.fail(conn, 'auth', BAD_TOKEN_MESSAGE)
      return
    }
    conn.greeting = true
    void this.welcome(conn, scope, message)
  }

  private async welcome(conn: Connection, scope: HostScope, hello: HelloMessage): Promise<void> {
    let description: HostDescription
    try {
      description = await this.options.describe()
    } catch (error) {
      console.error('[host] No se pudo describir la máquina para el saludo:', error)
      description = { platform: platformName(process.platform), hostVersion: '', claudeVersion: null }
    }
    if (conn.closed) return
    conn.greeting = false
    conn.scope = scope
    conn.lastSeen = this.now()
    this.write(conn, {
      t: 'welcome',
      protocol: Math.min(PROTOCOL, hello.protocol),
      machineId: this.options.identity.machineId,
      machineName: this.options.identity.name,
      platform: description.platform,
      hostVersion: description.hostVersion,
      buildId: this.options.buildId ?? BUILD_ID,
      claudeVersion: description.claudeVersion,
      now: Date.now(),
      scope,
      caps: []
    })
    this.countViewers()
  }

  private async invoke(conn: Connection, scope: HostScope, message: InvokeMessage): Promise<void> {
    const { id } = message
    let result: IpcResult<unknown>
    try {
      // `dispatch` no lanza; por si acaso, un fallo aquí no puede dejar la petición sin respuesta.
      result = await this.options.host.dispatch(message.ch, message.args, scope)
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
      if (!this.write(conn, { t: 'buf', kind: stream.kind, id: stream.id, ...delta })) continue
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
    let frame: Buffer | null = null
    for (const conn of this.connections) {
      if (!conn.scope || conn.closed) continue
      frame ??= this.encode({ t: 'ev', ch: channel, p: payload })
      if (!frame) return
      this.writeFrame(conn, frame)
    }
  }

  private publishStream(kind: StreamKind, channel: HostEventChannel, event: AgentDataEvent): void {
    const key = streamKey({ kind, id: event.id })
    let frame: Buffer | null = null
    for (const conn of this.connections) {
      const stream = conn.streams.get(key)
      if (!stream || conn.closed) continue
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
      frame ??= this.encode({ t: 'ev', ch: channel, p: event })
      if (!frame) return
      if (this.writeFrame(conn, frame)) stream.seq = event.seq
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

  private encode(message: HostMessage): Buffer | null {
    try {
      return encodeFrame(message, { maxBytes: HOST_FRAME_MAX_BYTES, compress: this.options.compress === true })
    } catch (error) {
      console.error(`[host] No se pudo mandar un mensaje ${message.t}:`, error instanceof Error ? error.message : error)
      return null
    }
  }

  private write(conn: Connection, message: HostMessage): boolean {
    if (conn.closed) return false
    const frame = this.encode(message)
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
    if (conn.closed) return
    this.write(conn, { t: 'fail', code, message })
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
    conn.streams.clear()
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
      return { platform: info.value.platform, hostVersion: info.value.appVersion, claudeVersion: info.value.claudeVersion }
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
  return {
    server,
    endpoint,
    identity,
    lock,
    close: async () => {
      // Primero la marca: entre dejar de escuchar y borrar el lock, un visor no debe tomarlo por viejo.
      await markHostLockStopping(options.userDataDir, lock.pid).catch((error: unknown) =>
        console.error('[host] No se pudo marcar host.lock como «parando»:', error)
      )
      await server.close()
    },
    releaseLock: () => removeHostLock(options.userDataDir, lock.pid)
  }
}
