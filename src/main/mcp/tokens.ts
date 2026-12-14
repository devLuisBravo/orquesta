// Tokens del servidor MCP de Orquesta (`docs/rediseno/04-agentes-y-assist.md`, D2): uno por agente, nuevo al lanzar
// o reanudar y olvidado al salir su proceso. En memoria solo se guarda `sha256(token) → agente`; el token en claro
// solo vive en el entorno del PTY. Nunca se registra.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** Quién llama: siempre sale del token, nunca de un parámetro. `global` = Assist (sin límites de repo). */
export interface McpCaller {
  agentId: string
  global?: boolean
}

interface Entry {
  digest: Buffer
  caller: McpCaller
}

const digestOf = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest()

export class McpTokens {
  /** Por agente: como mucho un token vivo. */
  private readonly entries = new Map<string, Entry>()

  /** Token nuevo para ese agente (revoca el anterior). `randomBytes(32)` en base64url. */
  issue(agentId: string, options: { global?: boolean } = {}): string {
    const token = randomBytes(32).toString('base64url')
    const caller: McpCaller = options.global ? { agentId, global: true } : { agentId }
    this.entries.set(agentId, { digest: digestOf(token), caller })
    return token
  }

  revoke(agentId: string): void {
    this.entries.delete(agentId)
  }

  /** Agente del token; null si no es de nadie. */
  resolve(token: string): string | null {
    return this.caller(token)?.agentId ?? null
  }

  /** Quién llama con ese token; null si no es de nadie. Compara con todos, en tiempo constante. */
  caller(token: string): McpCaller | null {
    if (!token) return null
    const digest = digestOf(token)
    let found: McpCaller | null = null
    for (const entry of this.entries.values()) {
      // Sin salir antes: el tiempo no depende de cuál coincide.
      if (timingSafeEqual(entry.digest, digest) && !found) found = entry.caller
    }
    return found
  }

  get size(): number {
    return this.entries.size
  }
}
