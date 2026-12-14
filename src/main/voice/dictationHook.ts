// Servidor del hook del dictado local: solo para la sesión oculta de `dictation.ts`, aparte del de los agentes.
//
// Excepción aprobada a «los hooks solo informan», solo para esa sesión: su `UserPromptSubmit` recibe lo dictado y
// SIEMPRE lo bloquea (`decision: 'block'` sin el prompt en el mensaje), para que nunca llegue al modelo. Con un token
// que no vale, 403 sin cuerpo: con `onFailure: 'block'`, Claude Code también lo bloquea. Escucha en 127.0.0.1, exige
// POST, el `Host` exacto y el token (comparado en tiempo constante). Los hooks de los agentes no pasan por aquí.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { HOOK_HOST } from '../hooks/hookServer'
import { DICTATION_HOOK_PATH } from './dictationSettings'

export const DICTATION_MAX_BODY_BYTES = 256 * 1024
/** Motivo del bloqueo (lo enseña la sesión oculta, que nadie ve). */
export const DICTATION_BLOCK_REASON = 'Dictado recogido por Orquesta.'

/** Respuesta del hook: bloquea el prompt y lo deja fuera del mensaje del bloqueo. */
export function dictationHookReply(): Record<string, unknown> {
  return {
    decision: 'block',
    reason: DICTATION_BLOCK_REASON,
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true }
  }
}

/** El texto dictado del cuerpo del hook (`prompt`), recortado; null si no hay. */
export function promptOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const prompt = (body as Record<string, unknown>)['prompt']
  if (typeof prompt !== 'string') return null
  const text = prompt.trim()
  return text === '' ? null : text
}

const digest = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest()

export interface DictationHookServerOptions {
  /** Token fijo (tests). Por defecto, `randomBytes(32)` en hex. */
  token?: string
  maxBodyBytes?: number
}

export class DictationHookServer {
  readonly token: string
  private readonly tokenDigest: Buffer
  private readonly maxBody: number
  private server: Server | null = null
  private boundPort = 0

  /** `onPrompt`: lo dictado (ya bloqueado: la respuesta sale antes). */
  constructor(
    private readonly onPrompt: (text: string | null) => void,
    options: DictationHookServerOptions = {}
  ) {
    this.token = options.token ?? randomBytes(32).toString('hex')
    this.tokenDigest = digest(`Bearer ${this.token}`)
    this.maxBody = options.maxBodyBytes ?? DICTATION_MAX_BODY_BYTES
  }

  get port(): number {
    return this.boundPort
  }

  start(): Promise<number> {
    if (this.server) return Promise.resolve(this.boundPort)
    const server = createServer((req, res) => this.onRequest(req, res))
    server.requestTimeout = 10_000
    server.headersTimeout = 5_000
    server.on('clientError', (_err, socket) => socket.destroy())
    this.server = server
    return new Promise((resolve, reject) => {
      server.once('error', (error) => {
        this.server = null
        reject(error)
      })
      server.listen(0, HOOK_HOST, () => {
        server.removeAllListeners('error')
        server.on('error', (error) => console.error('[dictation] Error del servidor del hook:', error))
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
    if ((req.url ?? '').split('?')[0] !== DICTATION_HOOK_PATH) return false
    if (req.headers.host !== `${HOOK_HOST}:${this.boundPort}`) return false
    const auth = req.headers.authorization
    if (typeof auth !== 'string') return false
    return timingSafeEqual(digest(auth), this.tokenDigest)
  }

  private onRequest(req: IncomingMessage, res: ServerResponse): void {
    let authorized: boolean
    try {
      authorized = this.isAuthorized(req)
    } catch {
      authorized = false
    }
    if (!authorized) {
      // Sin cuerpo: para Claude Code es un fallo, y con `onFailure: 'block'` el prompt tampoco pasa.
      res.setHeader('Connection', 'close')
      req.resume()
      res.statusCode = 403
      res.end()
      return
    }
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
    req.on('error', () => res.destroy())
    req.on('end', () => {
      // Siempre se bloquea, entienda o no el cuerpo.
      const text = JSON.stringify(dictationHookReply())
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Content-Length', Buffer.byteLength(text))
      res.end(text)
      let body: unknown = null
      if (!overflow) {
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          body = null
        }
      }
      try {
        this.onPrompt(promptOf(body))
      } catch (error) {
        console.error('[dictation] Error al procesar lo dictado:', error)
      }
    })
  }
}
