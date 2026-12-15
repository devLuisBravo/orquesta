// Servidor MCP de Orquesta (`docs/rediseno/04-agentes-y-assist.md`, D1 y D2): HTTP en 127.0.0.1, ruta `/mcp`, un
// subconjunto sin estado de Streamable HTTP escrito a mano (sin SDK). Va aparte del servidor de hooks: aquel solo
// informa; este actúa a petición de un agente, y solo dentro de lo que el usuario habilitó (eso lo decide `tools.ts`).
//
// - `POST /mcp` con un mensaje JSON-RPC 2.0: `initialize`, `ping`, `tools/list`, `tools/call`; las notificaciones,
//   202 vacío. Respuestas siempre `application/json`, sin `Mcp-Session-Id` ni SSE (`GET` → 405).
// - Antes de nada: `Host` local con nuestro puerto y sin cabecera `Origin` (403: ni páginas web ni DNS rebinding);
//   `Authorization: Bearer <token>` de un agente (401); cuerpo ≤ 256 KB (413); 60 llamadas por minuto por agente (429).
// - Quién llama sale siempre del token. Si el cliente cierra la conexión, se aborta la llamada en curso.
// Nunca registra tokens ni el contenido de las llamadas.

import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { MCP_PATH, MCP_SERVER_INSTRUCTIONS, MCP_SERVER_NAME } from '@shared/agentLinks'
import type { McpCaller } from './tokens'

export const MCP_HOST = '127.0.0.1'
export const MCP_MAX_BODY_BYTES = 256 * 1024
export const MCP_CALLS_PER_MINUTE = 60

/** Versiones del protocolo que entendemos, de la más nueva a la más vieja. */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const

export interface McpToolAnnotations {
  readOnlyHint?: boolean
  idempotentHint?: boolean
}

export interface McpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: McpToolAnnotations
}

export interface McpToolResult {
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

/** Lo que el servidor necesita de las herramientas (lo implementa `createLinkTools`). */
export interface McpToolProvider {
  /** ¿Tiene ese agente el MCP encendido? Sin esto, `initialize` no lleva instrucciones. */
  enabled(caller: McpCaller): Promise<boolean>
  /** Instrucciones para ese agente (Assist tiene las suyas). Omitido: `MCP_SERVER_INSTRUCTIONS`. */
  instructions?(caller: McpCaller): string
  listTools(caller: McpCaller): Promise<McpToolDefinition[]>
  callTool(caller: McpCaller, name: string, args: unknown, signal: AbortSignal): Promise<McpToolResult>
}

export interface McpServerOptions {
  /** Solo hace falta `caller` (el registro de `tokens.ts`). */
  tokens: { caller(token: string): McpCaller | null }
  tools: McpToolProvider
  /** Versión de Orquesta (`serverInfo.version`). */
  version: string
  host?: string
  /** Puerto fijo; por defecto, uno libre. */
  port?: number
  maxBodyBytes?: number
  callsPerMinute?: number
  /** Reloj (tests). */
  now?: () => number
}

export interface McpServerHandle {
  port: number
  close(): Promise<void>
}

type JsonRpcId = string | number

interface JsonRpcRequest {
  id: JsonRpcId
  method: string
  params: unknown
}

/** Error JSON-RPC con su código (lo devuelve `handle`). */
class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string
  ) {
    super(message)
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** La versión pedida si la conocemos; si no, la más nueva. */
export function negotiateProtocolVersion(requested: unknown): string {
  return typeof requested === 'string' && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : MCP_PROTOCOL_VERSIONS[0]
}

export function startMcpServer(options: McpServerOptions): Promise<McpServerHandle> {
  const host = options.host ?? MCP_HOST
  const maxBody = options.maxBodyBytes ?? MCP_MAX_BODY_BYTES
  const perMinute = options.callsPerMinute ?? MCP_CALLS_PER_MINUTE
  const now = options.now ?? Date.now
  /** Llamadas recientes por agente (marcas de tiempo del último minuto). */
  const calls = new Map<string, number[]>()
  const inFlight = new Set<AbortController>()
  let boundPort = 0

  const allowedHosts = (): string[] => [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`]

  /** Responde sin cuerpo (o con uno JSON) y descarta lo que quede de la petición sin leerlo. */
  const reject = (req: IncomingMessage, res: ServerResponse, status: number, headers: Record<string, string> = {}): void => {
    res.setHeader('Connection', 'close')
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
    req.resume()
    res.statusCode = status
    res.end()
  }

  const sendJson = (res: ServerResponse, status: number, payload: unknown): void => {
    if (res.headersSent || res.writableEnded || res.destroyed) return
    const body = JSON.stringify(payload)
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Content-Length', Buffer.byteLength(body))
    res.end(body)
  }

  const rpcError = (id: JsonRpcId | null, code: number, message: string): unknown => ({
    jsonrpc: '2.0',
    id,
    error: { code, message }
  })

  /** ¿Le queda cupo este minuto? Cuenta la llamada si sí. */
  const takeCall = (agentId: string): boolean => {
    const t = now()
    const recent = (calls.get(agentId) ?? []).filter((at) => t - at < 60_000)
    if (recent.length >= perMinute) {
      calls.set(agentId, recent)
      return false
    }
    recent.push(t)
    calls.set(agentId, recent)
    return true
  }

  const handle = async (caller: McpCaller, msg: JsonRpcRequest, signal: AbortSignal): Promise<unknown> => {
    switch (msg.method) {
      case 'initialize': {
        const params = isRecord(msg.params) ? msg.params : {}
        const enabled = await options.tools.enabled(caller)
        return {
          protocolVersion: negotiateProtocolVersion(params.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_SERVER_NAME, version: options.version },
          ...(enabled ? { instructions: options.tools.instructions?.(caller) ?? MCP_SERVER_INSTRUCTIONS } : {})
        }
      }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: await options.tools.listTools(caller) }
      case 'tools/call': {
        const params = msg.params
        if (!isRecord(params) || typeof params.name !== 'string' || (params.arguments !== undefined && !isRecord(params.arguments))) {
          throw new RpcError(-32602, 'Invalid params')
        }
        return options.tools.callTool(caller, params.name, params.arguments ?? {}, signal)
      }
      default:
        throw new RpcError(-32601, 'Method not found')
    }
  }

  const onMessage = (caller: McpCaller, raw: string, res: ServerResponse): void => {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      sendJson(res, 400, rpcError(null, -32700, 'Parse error'))
      return
    }
    // Sin lotes (batch): un mensaje por petición.
    if (!isRecord(parsed) || parsed.jsonrpc !== '2.0') {
      sendJson(res, 400, rpcError(null, -32600, 'Invalid Request'))
      return
    }
    // Notificaciones (sin `id`) y respuestas del cliente: 202 vacío.
    if (!('id' in parsed) || parsed.method === undefined) {
      if (parsed.method !== undefined && typeof parsed.method !== 'string') {
        sendJson(res, 400, rpcError(null, -32600, 'Invalid Request'))
        return
      }
      res.statusCode = 202
      res.end()
      return
    }
    const id = parsed.id
    if ((typeof id !== 'string' && typeof id !== 'number') || typeof parsed.method !== 'string') {
      sendJson(res, 400, rpcError(null, -32600, 'Invalid Request'))
      return
    }
    const controller = new AbortController()
    inFlight.add(controller)
    res.on('close', () => {
      if (!res.writableFinished) controller.abort()
    })
    handle(caller, { id, method: parsed.method, params: parsed.params }, controller.signal)
      .then(
        (result) => sendJson(res, 200, { jsonrpc: '2.0', id, result }),
        (error: unknown) => {
          if (error instanceof RpcError) sendJson(res, 200, rpcError(id, error.code, error.message))
          else {
            console.error('[mcp] Error al atender una llamada:', error instanceof Error ? error.message : error)
            sendJson(res, 200, rpcError(id, -32603, 'Internal error'))
          }
        }
      )
      .finally(() => inFlight.delete(controller))
  }

  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    const path = (req.url ?? '').split('?')[0]
    if (path !== MCP_PATH) {
      reject(req, res, 404)
      return
    }
    const hostHeader = (req.headers.host ?? '').toLowerCase()
    if (!allowedHosts().includes(hostHeader) || req.headers.origin !== undefined) {
      reject(req, res, 403)
      return
    }
    if (req.method !== 'POST') {
      reject(req, res, 405, { Allow: 'POST' })
      return
    }
    const auth = req.headers.authorization
    const m = typeof auth === 'string' ? /^Bearer\s+(\S{1,512})\s*$/i.exec(auth) : null
    let caller: McpCaller | null = null
    try {
      caller = m ? options.tokens.caller(m[1] as string) : null
    } catch {
      caller = null
    }
    if (!caller) {
      reject(req, res, 401)
      return
    }
    if (!takeCall(caller.agentId)) {
      reject(req, res, 429, { 'Retry-After': '60' })
      return
    }
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > maxBody) {
      reject(req, res, 413)
      return
    }

    const chunks: Buffer[] = []
    let size = 0
    let overflow = false
    req.on('data', (chunk: Buffer) => {
      if (overflow) return
      size += chunk.length
      if (size > maxBody) {
        overflow = true
        chunks.length = 0
        res.setHeader('Connection', 'close')
        res.statusCode = 413
        res.end()
      } else chunks.push(chunk)
    })
    req.on('error', () => res.destroy())
    req.on('end', () => {
      if (overflow) return
      const who = caller as McpCaller
      onMessage(who, Buffer.concat(chunks).toString('utf8'), res)
    })
  }

  const server: Server = createServer({ connectionsCheckingInterval: 30_000 }, onRequest)
  // Solo limitan la recepción de la petición: una llamada retenida (`agent_wait`, ≤ 50 s) no caduca por esto.
  server.requestTimeout = 10_000
  server.headersTimeout = 5_000
  server.keepAliveTimeout = 5_000
  server.on('clientError', (_err, socket) => socket.destroy())

  return new Promise((resolve, rejectStart) => {
    server.once('error', rejectStart)
    server.listen(options.port ?? 0, host, () => {
      server.off('error', rejectStart)
      server.on('error', (error) => console.error('[mcp] Error del servidor:', error.message))
      boundPort = (server.address() as AddressInfo).port
      resolve({
        port: boundPort,
        close: () =>
          new Promise<void>((done) => {
            for (const controller of inFlight) controller.abort()
            inFlight.clear()
            server.close(() => done())
            server.closeAllConnections()
          })
      })
    })
  })
}
