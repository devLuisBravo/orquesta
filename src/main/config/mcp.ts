// Servidores de `.mcp.json`: resumen y alta, edición, renombrado o borrado (`mcpSet`).

import type { JsonValue, McpServerConfig, McpServerKind, McpServerSummary } from '@shared/config'
import type { JsonObject } from './jsonText'
import { renameKey } from './jsonText'
import { isPlainObject } from './validate'

const STDIO_KEYS = ['command', 'args', 'env', 'cwd']
const HTTP_KEYS = ['url', 'headers', 'headersHelper', 'oauth']
/** Campos del formulario: se sustituyen siempre (si faltan, se quitan). */
const FORM_KEYS = ['type', 'command', 'args', 'env', 'url', 'headers']

export function mcpKind(server: unknown): McpServerKind {
  if (!isPlainObject(server)) return 'unknown'
  const type = server['type']
  if (type === undefined) return 'url' in server ? 'unknown' : 'stdio'
  if (type === 'stdio') return 'stdio'
  if (type === 'http' || type === 'streamable-http') return 'http'
  if (type === 'sse') return 'sse'
  return 'unknown'
}

export function mcpSummary(server: unknown): string {
  if (!isPlainObject(server)) return ''
  const kind = mcpKind(server)
  const command = typeof server['command'] === 'string' ? server['command'] : null
  const url = typeof server['url'] === 'string' ? server['url'] : null
  if (kind === 'stdio' && command !== null) {
    const args = Array.isArray(server['args']) ? server['args'].filter((a): a is string => typeof a === 'string') : []
    return [command, ...args].join(' ')
  }
  return url ?? command ?? ''
}

export function listMcpServers(root: unknown): McpServerSummary[] {
  if (!isPlainObject(root) || !isPlainObject(root['mcpServers'])) return []
  return Object.entries(root['mcpServers']).map(([name, server]) => ({
    name,
    kind: mcpKind(server),
    summary: mcpSummary(server),
    config: (isPlainObject(server) ? structuredClone(server) : {}) as { [k: string]: JsonValue }
  }))
}

function isHttpLike(kind: McpServerKind): boolean {
  return kind === 'http' || kind === 'sse'
}

/** Campos del servidor del formulario, sin `undefined`. */
function formFields(server: McpServerConfig): JsonObject {
  const out: JsonObject = {}
  for (const [k, v] of Object.entries(server)) if (v !== undefined) out[k] = structuredClone(v)
  return out
}

/**
 * Edición en su sitio: conserva las claves desconocidas (y su posición), salvo las del otro tipo si
 * cambia de stdio a http o al revés.
 */
export function mergeMcpServer(existing: unknown, next: McpServerConfig): JsonObject {
  if (!isPlainObject(existing)) return formFields(next)
  const fields = formFields(next)
  const merged: JsonObject = { ...existing }
  const wasHttp = isHttpLike(mcpKind(existing))
  const nowHttp = next.type === 'http'
  // Un `"type": "stdio"` explícito se conserva aunque el formulario lo omita.
  if (!nowHttp && fields['type'] === undefined && existing['type'] === 'stdio') fields['type'] = 'stdio'
  for (const key of FORM_KEYS) if (!(key in fields)) delete merged[key]
  if (wasHttp !== nowHttp) for (const key of wasHttp ? HTTP_KEYS : STDIO_KEYS) delete merged[key]
  Object.assign(merged, fields)
  return merged
}

/** Aplica un `mcpSet` sobre el objeto raíz de `.mcp.json` (lo modifica). */
export function applyMcpSet(root: JsonObject, name: string, previousName: string | undefined, server: McpServerConfig | null): void {
  let servers = root['mcpServers']
  if (servers === undefined) {
    servers = {}
    root['mcpServers'] = servers
  }
  if (!isPlainObject(servers)) throw new Error('«mcpServers» no es un objeto. Arréglalo en la vista cruda.')
  const source = previousName ?? name

  if (server === null) {
    if (!Object.hasOwn(servers, source)) throw new Error(`El servidor «${source}» ya no está en .mcp.json: recarga.`)
    delete servers[source]
    return
  }

  if (previousName !== undefined && previousName !== name) {
    if (!Object.hasOwn(servers, previousName)) throw new Error(`El servidor «${previousName}» ya no está en .mcp.json: recarga.`)
    if (Object.hasOwn(servers, name)) throw new Error(`Ya hay un servidor llamado «${name}».`)
    root['mcpServers'] = renameKey(servers, previousName, name, mergeMcpServer(servers[previousName], server))
    return
  }

  servers[name] = Object.hasOwn(servers, name) ? mergeMcpServer(servers[name], server) : formFields(server)
}
