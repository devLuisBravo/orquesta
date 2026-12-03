// Formulario de un servidor MCP de `.mcp.json` (stdio o http).
import type { JsonValue, McpServerConfig } from '@shared/config'

export interface McpFormValues {
  name: string
  type: 'stdio' | 'http'
  command: string
  /** Un argumento por línea. */
  args: string
  /** `CLAVE=valor`, una por línea. */
  env: string
  url: string
  /** `Nombre: valor`, una por línea. */
  headers: string
}

export function emptyMcpForm(): McpFormValues {
  return { name: '', type: 'stdio', command: '', args: '', env: '', url: '', headers: '' }
}

function stringRecord(value: JsonValue | undefined): [string, string][] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
  return Object.entries(value).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])
}

/** null si el servidor no es stdio ni http (se edita solo en la vista cruda). */
export function mcpFormFromConfig(name: string, config: Record<string, JsonValue>): McpFormValues | null {
  const type = config.type
  if (type === 'http') {
    return {
      ...emptyMcpForm(),
      name,
      type: 'http',
      url: typeof config.url === 'string' ? config.url : '',
      headers: stringRecord(config.headers)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n')
    }
  }
  if ((type === undefined || type === 'stdio') && typeof config.command === 'string') {
    const args = Array.isArray(config.args) ? config.args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))) : []
    return {
      ...emptyMcpForm(),
      name,
      type: 'stdio',
      command: config.command,
      args: args.join('\n'),
      env: stringRecord(config.env)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n')
    }
  }
  return null
}

export type KeyValueResult = { ok: true; value: Record<string, string> } | { ok: false; error: string }

/** Líneas `clave<sep>valor`; las vacías se ignoran. */
export function parseKeyValueLines(text: string, sep: '=' | ':'): KeyValueResult {
  const value: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const at = line.indexOf(sep)
    if (at <= 0) return { ok: false, error: `Falta «${sep}» en «${line}».` }
    const key = line.slice(0, at).trim()
    if (!key) return { ok: false, error: `Falta el nombre en «${line}».` }
    value[key] = line.slice(at + 1).trim()
  }
  return { ok: true, value }
}

export function argLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((a) => a.trim())
    .filter((a) => a !== '')
}

const NAME_RE = /^[A-Za-z0-9_.-]+$/
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export function validateMcpForm(values: McpFormValues, takenNames: string[], previousName: string | null): string[] {
  const errors: string[] = []
  const name = values.name.trim()
  if (!name) errors.push('El nombre es obligatorio.')
  else if (!NAME_RE.test(name)) errors.push('El nombre solo admite letras, números, «-», «_» y «.».')
  else if (name !== previousName && takenNames.includes(name)) errors.push(`Ya existe el servidor ${name}.`)

  if (values.type === 'stdio') {
    if (!values.command.trim()) errors.push('El comando es obligatorio.')
    const env = parseKeyValueLines(values.env, '=')
    if (!env.ok) errors.push(`Variables: ${env.error}`)
    else {
      const bad = Object.keys(env.value).find((k) => !ENV_KEY_RE.test(k))
      if (bad) errors.push(`Variable no válida: «${bad}».`)
    }
  } else {
    const url = values.url.trim()
    if (!url) errors.push('La URL es obligatoria.')
    else if (!/^https?:\/\/\S+$/i.test(url)) errors.push('La URL debe empezar por http:// o https://.')
    const headers = parseKeyValueLines(values.headers, ':')
    if (!headers.ok) errors.push(`Cabeceras: ${headers.error}`)
  }
  return errors
}

/** Servidor para `mcpSet` (validar antes). Si el original decía `type: "stdio"`, se mantiene. */
export function buildMcpServer(values: McpFormValues, original?: Record<string, JsonValue>): McpServerConfig {
  if (values.type === 'http') {
    const headers = parseKeyValueLines(values.headers, ':')
    const server: McpServerConfig = { type: 'http', url: values.url.trim() }
    if (headers.ok && Object.keys(headers.value).length > 0) server.headers = headers.value
    return server
  }
  const server: McpServerConfig = { command: values.command.trim() }
  if (original?.type === 'stdio') server.type = 'stdio'
  const args = argLines(values.args)
  if (args.length > 0) server.args = args
  const env = parseKeyValueLines(values.env, '=')
  if (env.ok && Object.keys(env.value).length > 0) server.env = env.value
  return server
}
