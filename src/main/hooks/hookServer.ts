// Servidor HTTP local que recibe los hooks y la status line de los agentes.
// Solo informa: escucha en 127.0.0.1, exige token y responde SIEMPRE 204 vacío. Nunca decide nada.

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

export interface HookServerHandlers {
  onHook(event: HookEventName, request: HookRequest): void
  onStatus(request: HookRequest): void
}

export interface HookServerOptions {
  /** Puerto fijo (tests). Por defecto, uno libre. */
  port?: number
  /** Token fijo (tests). Por defecto, `randomBytes(32)` en hex. */
  token?: string
  maxBodyBytes?: number
}

const digest = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest()

type Route = { kind: 'hook'; event: HookEventName } | { kind: 'status' }

function parseRoute(url: string | undefined): Route | null {
  if (!url) return null
  const path = url.split('?')[0] ?? ''
  if (path === '/status') return { kind: 'status' }
  const m = /^\/hook\/([A-Za-z]+)$/.exec(path)
  if (m && isHookEventName(m[1] as string)) return { kind: 'hook', event: m[1] as HookEventName }
  return null
}

export class HookServer {
  readonly token: string
  private readonly tokenDigest: Buffer
  private readonly maxBody: number
  private server: Server | null = null
  private boundPort = 0

  constructor(
    private readonly handlers: HookServerHandlers,
    private readonly options: HookServerOptions = {}
  ) {
    this.token = options.token ?? randomBytes(32).toString('hex')
    this.tokenDigest = digest(`Bearer ${this.token}`)
    this.maxBody = options.maxBodyBytes ?? MAX_BODY_BYTES
  }

  get port(): number {
    return this.boundPort
  }

  start(): Promise<number> {
    if (this.server) return Promise.resolve(this.boundPort)
    const server = createServer((req, res) => this.onRequest(req, res))
    server.requestTimeout = 10_000
    server.headersTimeout = 5_000
    server.keepAliveTimeout = 5_000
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

  stop(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) return Promise.resolve()
    return new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }

  private isAuthorized(req: IncomingMessage): boolean {
    if (req.method !== 'POST') return false
    if (req.headers.host !== `${HOOK_HOST}:${this.boundPort}`) return false
    const auth = req.headers.authorization
    if (typeof auth !== 'string') return false
    return timingSafeEqual(digest(auth), this.tokenDigest)
  }

  private onRequest(req: IncomingMessage, res: ServerResponse): void {
    const reply = (): void => {
      if (res.headersSent || res.writableEnded) return
      res.statusCode = 204
      res.end()
    }

    let route: Route | null = null
    let authorized = false
    try {
      authorized = this.isAuthorized(req)
      route = authorized ? parseRoute(req.url) : null
    } catch {
      route = null
    }

    if (!authorized || !route) {
      // Inválido: 204 vacío y se descarta lo que quede del cuerpo, sin leerlo.
      res.setHeader('Connection', 'close')
      req.resume()
      reply()
      return
    }

    const agentHeader = typeof req.headers[AGENT_HEADER] === 'string' ? (req.headers[AGENT_HEADER] as string) : null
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
    req.on('error', () => reply())
    req.on('end', () => {
      reply()
      let body: unknown = null
      if (!overflow) {
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          body = null
        }
      }
      this.dispatch(route, { agentHeader, body })
    })
  }

  private dispatch(route: Route, request: HookRequest): void {
    try {
      if (route.kind === 'status') this.handlers.onStatus(request)
      else this.handlers.onHook(route.event, request)
    } catch (error) {
      console.error('[hooks] Error al procesar un evento:', error)
    }
  }
}
