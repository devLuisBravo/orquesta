// Servidor HTTP local que recibe los hooks y la status line de los agentes.
// Informa y solo transmite decisiones del usuario: escucha en 127.0.0.1, exige token y responde 204 vacío al
// momento. La única excepción es `PermissionRequest`: puede quedarse abierto hasta que el usuario responda en la
// app (permiso, `AskUserQuestion` o `ExitPlanMode`) y entonces devuelve exactamente esa respuesta. Nunca decide
// por su cuenta: sin ventana, si vence el plazo o si se contesta en la terminal, 204 vacío o se suelta la
// conexión, y decide el diálogo de Claude Code, que sigue activo en paralelo.
//
// Los proveedores cuyos hooks no admiten cabeceras (Grok) mandan el token y el agente en la ruta:
// `/hook/<token>/<agente>/<Evento>`. Misma regla: solo 127.0.0.1, token comparado en tiempo constante y 204 vacío al
// momento; con un token malo, 403 sin cuerpo. Nunca se retiene ni se decide nada.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { isHookEventName } from '../agents/activity'
import type { HookEventName } from '../agents/activity'

export const HOOK_HOST = '127.0.0.1'
export const MAX_BODY_BYTES = 1024 * 1024
export const AGENT_HEADER = 'x-orquesta-agent'

/** Petición ya autenticada. `body` es null si no era JSON o pasaba del tope. */
export interface HookRequest {
  /** Valor de `X-Orquesta-Agent` (vacío si la variable no estaba definida). */
  agentHeader: string | null
  body: unknown
}

/** Respuesta de un hook retenido: un objeto JSON (la salida del hook) o null = 204 vacío. */
export type HeldHookReply = object | null

export interface HookServerHandlers {
  onHook(event: HookEventName, request: HookRequest): void
  onStatus(request: HookRequest): void
  /**
   * Solo `PermissionRequest` (sustituye a `onHook` para ese evento). Puede devolver la respuesta más tarde.
   * `signal` se aborta si Claude cierra la conexión antes de que respondamos (se contestó en la terminal).
   * Sin este handler, `PermissionRequest` va a `onHook` con 204 inmediato, como los demás.
   */
  onHeldHook?(event: HookEventName, request: HookRequest, signal: AbortSignal): Promise<HeldHookReply> | HeldHookReply
  /**
   * Hook con el token y el agente en la ruta (`/hook/<token>/<agente>/<Evento>`), ya autenticado y respondido con 204.
   * `event` es el nombre tal cual (lo interpreta el adaptador del proveedor del agente). Sin este handler, se ignora.
   */
  onUrlHook?(agentId: string, event: string, request: HookRequest): void
}

/** Eventos que se pueden retener hasta que responda el usuario. */
export const HELD_EVENTS: ReadonlySet<HookEventName> = new Set<HookEventName>(['PermissionRequest'])

/** Tiempos del servidor (ms). Los de Node solo limitan la recepción de la petición, no una respuesta retenida. */
export interface HookServerTimeouts {
  request: number
  headers: number
  keepAlive: number
  /** Cada cuánto mira Node los plazos de `request` y `headers` (`connectionsCheckingInterval`). */
  checkInterval: number
  /** Al parar, cuánto se espera a que salgan los 204 de lo retenido antes de cortar las conexiones. */
  stopGrace: number
}

export const DEFAULT_HOOK_TIMEOUTS: HookServerTimeouts = {
  request: 10_000,
  headers: 5_000,
  keepAlive: 5_000,
  checkInterval: 30_000,
  stopGrace: 1_000
}

export interface HookServerOptions {
  /** Puerto fijo (tests). Por defecto, uno libre. */
  port?: number
  /** Token fijo (tests). Por defecto, `randomBytes(32)` en hex. */
  token?: string
  maxBodyBytes?: number
  /** Tiempos (tests). */
  timeouts?: Partial<HookServerTimeouts>
}

/** Una respuesta retenida. */
interface Held {
  res: ServerResponse
  controller: AbortController
}

const digest = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest()

type Route =
  | { kind: 'hook'; event: HookEventName }
  | { kind: 'status' }
  | { kind: 'url-hook'; token: string; agentId: string; event: string }

/** `/hook/<token>/<agente>/<Evento>`: el agente es un UUID y el evento, solo letras. */
const URL_HOOK_RE = /^\/hook\/([^/]{1,512})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([A-Za-z]{1,64})$/i

function parseRoute(url: string | undefined): Route | null {
  if (!url) return null
  const path = url.split('?')[0] ?? ''
  if (path === '/status') return { kind: 'status' }
  const m = /^\/hook\/([A-Za-z]+)$/.exec(path)
  if (m && isHookEventName(m[1] as string)) return { kind: 'hook', event: m[1] as HookEventName }
  const u = URL_HOOK_RE.exec(path)
  if (u) {
    let token: string
    try {
      token = decodeURIComponent(u[1] as string)
    } catch {
      return null
    }
    return { kind: 'url-hook', token, agentId: (u[2] as string).toLowerCase(), event: u[3] as string }
  }
  return null
}

export class HookServer {
  readonly token: string
  private readonly tokenDigest: Buffer
  /** El token solo (el de la ruta `/hook/<token>/…`). */
  private readonly urlTokenDigest: Buffer
  private readonly maxBody: number
  private readonly timeouts: HookServerTimeouts
  private readonly held = new Set<Held>()
  private server: Server | null = null
  private boundPort = 0

  constructor(
    private readonly handlers: HookServerHandlers,
    private readonly options: HookServerOptions = {}
  ) {
    this.token = options.token ?? randomBytes(32).toString('hex')
    this.tokenDigest = digest(`Bearer ${this.token}`)
    this.urlTokenDigest = digest(this.token)
    this.maxBody = options.maxBodyBytes ?? MAX_BODY_BYTES
    this.timeouts = { ...DEFAULT_HOOK_TIMEOUTS, ...options.timeouts }
  }

  /** Respuestas retenidas ahora mismo. */
  get heldCount(): number {
    return this.held.size
  }

  get port(): number {
    return this.boundPort
  }

  start(): Promise<number> {
    if (this.server) return Promise.resolve(this.boundPort)
    const t = this.timeouts
    const server = createServer({ connectionsCheckingInterval: t.checkInterval }, (req, res) => this.onRequest(req, res))
    // Solo limitan la recepción de la petición (y la espera entre peticiones): una respuesta retenida no caduca.
    server.requestTimeout = t.request
    server.headersTimeout = t.headers
    server.keepAliveTimeout = t.keepAlive
    server.on('clientError', (_err, socket) => socket.destroy())
    this.server = server
    return new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.options.port ?? 0, HOOK_HOST, () => {
        server.off('error', reject)
        server.on('error', (error) => console.error('[hooks] Error del servidor:', error))
        this.boundPort = (server.address() as AddressInfo).port
        resolve(this.boundPort)
      })
    })
  }

  /** Responde 204 a todo lo retenido (decide la terminal) y cierra. */
  stop(): Promise<void> {
    const server = this.server
    this.server = null
    for (const held of [...this.held]) this.finish(held, null, true)
    if (!server) return Promise.resolve()
    return new Promise((resolve) => {
      server.close(() => resolve())
      server.closeIdleConnections()
      // Los 204 de lo retenido llevan `Connection: close`; lo que quede se corta tras un margen.
      setTimeout(() => server.closeAllConnections(), this.timeouts.stopGrace).unref()
    })
  }

  private isAuthorized(req: IncomingMessage): boolean {
    if (req.method !== 'POST') return false
    if (req.headers.host !== `${HOOK_HOST}:${this.boundPort}`) return false
    const auth = req.headers.authorization
    if (typeof auth !== 'string') return false
    return timingSafeEqual(digest(auth), this.tokenDigest)
  }

  /** Token de la ruta: POST, `Host` 127.0.0.1 con nuestro puerto y el token en tiempo constante. */
  private isUrlAuthorized(req: IncomingMessage, token: string): boolean {
    if (req.method !== 'POST') return false
    if (req.headers.host !== `${HOOK_HOST}:${this.boundPort}`) return false
    return timingSafeEqual(digest(token), this.urlTokenDigest)
  }

  private onRequest(req: IncomingMessage, res: ServerResponse): void {
    const reply = (): void => {
      if (res.headersSent || res.writableEnded) return
      res.statusCode = 204
      res.end()
    }

    let parsed: Route | null
    try {
      parsed = parseRoute(req.url)
    } catch {
      parsed = null
    }
    if (parsed?.kind === 'url-hook') {
      this.onUrlHook(req, res, parsed, reply)
      return
    }

    let authorized: boolean
    try {
      authorized = this.isAuthorized(req)
    } catch {
      authorized = false
    }
    const route = authorized ? parsed : null
    if (!route) {
      // Inválido: 204 vacío y se descarta lo que quede del cuerpo, sin leerlo.
      res.setHeader('Connection', 'close')
      req.resume()
      reply()
      return
    }

    const agentHeader = typeof req.headers[AGENT_HEADER] === 'string' ? (req.headers[AGENT_HEADER] as string) : null
    this.readBody(req, reply, (body) => {
      if (route.kind === 'hook' && HELD_EVENTS.has(route.event) && this.handlers.onHeldHook && this.server) {
        this.hold(route.event, { agentHeader, body }, res)
        return
      }
      reply()
      this.dispatch(route, { agentHeader, body })
    })
  }

  /** `/hook/<token>/<agente>/<Evento>`: 403 vacío con un token malo; si vale, 204 al momento y luego el handler. */
  private onUrlHook(
    req: IncomingMessage,
    res: ServerResponse,
    route: Extract<Route, { kind: 'url-hook' }>,
    reply: () => void
  ): void {
    let authorized: boolean
    try {
      authorized = this.isUrlAuthorized(req, route.token)
    } catch {
      authorized = false
    }
    if (!authorized) {
      res.setHeader('Connection', 'close')
      req.resume()
      res.statusCode = 403
      res.end()
      return
    }
    this.readBody(req, reply, (body) => {
      reply()
      try {
        this.handlers.onUrlHook?.(route.agentId, route.event, { agentHeader: route.agentId, body })
      } catch (error) {
        console.error('[hooks] Error al procesar un evento:', error)
      }
    })
  }

  /** Lee el cuerpo (JSON, con tope); `body` es null si no era JSON o pasaba del tope. */
  private readBody(req: IncomingMessage, onError: () => void, done: (body: unknown) => void): void {
    const chunks: Buffer[] = []
    let size = 0
    let overflow = false
    req.on('data', (chunk: Buffer) => {
      if (overflow) return
      size += chunk.length
      if (size > this.maxBody) {
        overflow = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('error', () => onError())
    req.on('end', () => {
      let body: unknown = null
      if (!overflow) {
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          body = null
        }
      }
      done(body)
    })
  }

  /** Deja la respuesta abierta hasta que el handler conteste. Si Claude cierra antes, se aborta `signal`. */
  private hold(event: HookEventName, request: HookRequest, res: ServerResponse): void {
    const held: Held = { res, controller: new AbortController() }
    this.held.add(held)
    res.on('close', () => {
      const pending = this.held.delete(held)
      if (pending && !res.writableFinished) held.controller.abort()
    })
    const handler = this.handlers.onHeldHook as NonNullable<HookServerHandlers['onHeldHook']>
    let result: Promise<HeldHookReply> | HeldHookReply
    try {
      result = handler(event, request, held.controller.signal)
    } catch (error) {
      console.error('[hooks] Error al procesar un evento:', error)
      result = null
    }
    Promise.resolve(result).then(
      (reply) => this.finish(held, reply),
      (error: unknown) => {
        console.error('[hooks] Error al esperar una respuesta:', error)
        this.finish(held, null)
      }
    )
  }

  /** Responde a una petición retenida: JSON con la decisión o 204 vacío. Nada si Claude ya cerró. */
  private finish(held: Held, reply: HeldHookReply, closing = false): void {
    this.held.delete(held)
    const { res } = held
    if (res.headersSent || res.writableEnded || res.destroyed) return
    if (closing) res.setHeader('Connection', 'close')
    if (reply === null) {
      res.statusCode = 204
      res.end()
      return
    }
    const text = JSON.stringify(reply)
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Content-Length', Buffer.byteLength(text))
    res.end(text)
  }

  private dispatch(route: Route, request: HookRequest): void {
    try {
      if (route.kind === 'status') this.handlers.onStatus(request)
      else if (route.kind === 'hook') this.handlers.onHook(route.event, request)
    } catch (error) {
      console.error('[hooks] Error al procesar un evento:', error)
    }
  }
}
