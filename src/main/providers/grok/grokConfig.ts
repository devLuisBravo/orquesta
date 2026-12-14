// `[ui.status_line]` en el `config.toml` de una cuenta de Grok (`<GROK_HOME>/config.toml`). Grok también edita ese
// archivo (guarda `-m` como modelo por defecto, añade `[marketplace]`…), así que se relee justo antes de escribir y se
// cambian solo las líneas de esa sección, sin reserializar nunca el TOML. Sin dependencias.

import { promises as fs } from 'node:fs'
import { MCP_PATH, MCP_PORT_ENV, MCP_SERVER_NAME, MCP_TOKEN_ENV } from '@shared/agentLinks'
import { writeFileAtomic } from '../../store/appStore'

export const GROK_CONFIG_FILE = 'config.toml'
const SECTION = 'ui.status_line'

/** Cabecera de tabla (`[a.b]`, no `[[a]]`), con un comentario detrás si lo hay. */
const TABLE_HEADER = /^\s*\[(?!\[)([^\]]*)\]\s*(?:#.*)?$/
/** Cualquier cabecera, también de un array de tablas. */
const ANY_HEADER = /^\s*\[/

/** `[ "ui" . status_line ]` → `ui.status_line` (sin espacios ni comillas en cada parte). */
function tableName(raw: string): string {
  return raw
    .split('.')
    .map((part) => part.trim().replace(/^(["'])(.*)\1$/, '$2'))
    .join('.')
}

/** Clave de una línea `clave = valor` (sin comillas); null si la línea no es una asignación. */
function keyOf(line: string): string | null {
  const m = /^\s*("[^"]*"|'[^']*'|[A-Za-z0-9_.\-\s]+?)\s*=/.exec(line)
  if (!m) return null
  return tableName(m[1] as string)
}

/** Cadena TOML: literal (`'…'`) si se puede; si no, básica con escapes. */
export function tomlString(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (!value.includes("'") && !/[\u0000-\u001f\u007f]/.test(value)) return `'${value}'`
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  return `"${escaped}"`
}

/**
 * El texto de `config.toml` con `[ui.status_line]` apuntando a `command` (`type = "command"`). Solo cambia (o añade)
 * esas dos líneas; el resto del archivo, sus comentarios, su orden, el BOM y los saltos de línea quedan igual. Si la
 * sección no existe, se añade al final. null si no se puede tocar sin riesgo: la status line está escrita de otra forma
 * (`ui.status_line.type = …` sin sección, `status_line = { … }` dentro de `[ui]`, `ui = { … }`).
 */
export function withStatusLine(text: string, command: string): string | null {
  const bom = text.startsWith('﻿') ? '﻿' : ''
  const body = bom ? text.slice(1) : text
  const eol = body.includes('\r\n') ? '\r\n' : '\n'
  const endsWithNewline = body === '' || /\r?\n$/.test(body)
  const lines = body === '' ? [] : body.replace(/\r?\n$/, '').split(/\r?\n/)
  const wanted: Record<string, string> = { type: 'type = "command"', command: `command = ${tomlString(command)}` }

  // Dónde empieza cada tabla, y lo que se escribiría de otra forma (no se toca).
  let current = ''
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    const header = TABLE_HEADER.exec(line)
    if (header) {
      current = tableName(header[1] as string)
      if (current === SECTION && start === -1) start = i
      continue
    }
    if (ANY_HEADER.test(line)) {
      current = '\u0000array'
      continue
    }
    const key = keyOf(line)
    if (key === null) continue
    const full = current ? `${current}.${key}` : key
    if (full === 'ui' || full === SECTION || (full.startsWith(`${SECTION}.`) && current !== SECTION)) return null
  }

  if (start === -1) {
    const out = [...lines]
    if (out.length > 0 && (out[out.length - 1] as string).trim() !== '') out.push('')
    out.push(`[${SECTION}]`, wanted['type'] as string, wanted['command'] as string)
    return `${bom}${out.join(eol)}${eol}`
  }

  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (ANY_HEADER.test(lines[i] as string)) {
      end = i
      break
    }
  }
  const out = [...lines]
  const missing = new Set(Object.keys(wanted))
  let lastKey = start
  for (let i = start + 1; i < end; i++) {
    const key = keyOf(out[i] as string)
    if (key === null) continue
    lastKey = i
    if (missing.has(key)) {
      out[i] = wanted[key] as string
      missing.delete(key)
    }
  }
  // Lo que falta, justo después de la última clave de la sección (antes de las líneas en blanco del final).
  out.splice(lastKey + 1, 0, ...[...missing].map((key) => wanted[key] as string))
  const joined = out.join(eol)
  return `${bom}${joined}${endsWithNewline ? eol : ''}`
}

/**
 * Deja `[ui.status_line]` en `<GROK_HOME>/config.toml` (se relee justo antes). No escribe si ya estaba igual. false si
 * no se pudo tocar sin riesgo (ver `withStatusLine`).
 */
export async function ensureStatusLine(configPath: string, command: string): Promise<boolean> {
  let text = ''
  try {
    text = await fs.readFile(configPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const next = withStatusLine(text, command)
  if (next === null) return false
  if (next !== text) await writeFileAtomic(configPath, next)
  return true
}

// ── `[mcp_servers.orquesta]`: el MCP de Orquesta en la cuenta ──

const MCP_SECTION = `mcp_servers.${MCP_SERVER_NAME}`

/**
 * Las dos líneas de la entrada (paso 0: Grok expande `${VAR}` en `url` y lee el token de `bearer_token_env_var`). Sin
 * secretos: el puerto y el token van en el entorno de cada agente.
 */
export const ORQUESTA_MCP_LINES = [
  `url = "http://127.0.0.1:\${${MCP_PORT_ENV}}${MCP_PATH}"`,
  `bearer_token_env_var = "${MCP_TOKEN_ENV}"`
] as const

/**
 * El texto de `config.toml` con (`on`) o sin la sección `[mcp_servers.orquesta]`. Como `withStatusLine`: solo esas
 * líneas, el resto del archivo igual (comentarios, orden, BOM y saltos). Al quitarla se va la sección entera (el nombre
 * es reservado). null si está escrita de otra forma (`mcp_servers.orquesta.url = …`, `orquesta = { … }` dentro de
 * `[mcp_servers]`, `mcp_servers = { … }`): no se toca.
 */
export function withOrquestaMcp(text: string, on: boolean): string | null {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const body = bom ? text.slice(1) : text
  const eol = body.includes('\r\n') ? '\r\n' : '\n'
  const endsWithNewline = body === '' || /\r?\n$/.test(body)
  const lines = body === '' ? [] : body.replace(/\r?\n$/, '').split(/\r?\n/)

  let current = ''
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    const header = TABLE_HEADER.exec(line)
    if (header) {
      current = tableName(header[1] as string)
      if (current === MCP_SECTION && start === -1) start = i
      else if (current.startsWith(`${MCP_SECTION}.`)) return null
      continue
    }
    if (ANY_HEADER.test(line)) {
      current = '\u0000array'
      continue
    }
    const key = keyOf(line)
    if (key === null) continue
    const full = current ? `${current}.${key}` : key
    if (full === 'mcp_servers' || full === MCP_SECTION || (full.startsWith(`${MCP_SECTION}.`) && current !== MCP_SECTION)) {
      return null
    }
  }

  if (start === -1) {
    if (!on) return text
    const out = [...lines]
    if (out.length > 0 && (out[out.length - 1] as string).trim() !== '') out.push('')
    out.push(`[${MCP_SECTION}]`, ...ORQUESTA_MCP_LINES)
    return `${bom}${out.join(eol)}${eol}`
  }

  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (ANY_HEADER.test(lines[i] as string)) {
      end = i
      break
    }
  }
  const out = [...lines]
  const blank = (i: number): boolean => (out[i] as string).trim() === ''
  // Fin del contenido de la sección, sin las líneas en blanco que la separan de la siguiente.
  let last = end
  while (last > start + 1 && blank(last - 1)) last--
  if (!on) {
    // Fuera la sección y la línea en blanco que la separaba de lo anterior; la de después se queda si sigue algo.
    let from = start
    if (from > 0 && blank(from - 1)) from--
    out.splice(from, (end < lines.length ? last : end) - from)
    if (from === 0) while (out.length > 0 && blank(0)) out.shift()
    while (out.length > 0 && blank(out.length - 1)) out.pop()
    if (out.length === 0) return bom
    return `${bom}${out.join(eol)}${endsWithNewline ? eol : ''}`
  }
  // Encendido: la sección con exactamente nuestras dos claves (lo demás que hubiera dentro se quita: es nuestra).
  out.splice(start + 1, last - start - 1, ...ORQUESTA_MCP_LINES)
  return `${bom}${out.join(eol)}${endsWithNewline ? eol : ''}`
}

/**
 * Pone o quita `[mcp_servers.orquesta]` en `<GROK_HOME>/config.toml` (se relee justo antes; no escribe si no cambia).
 * false si no se pudo tocar sin riesgo (ver `withOrquestaMcp`).
 */
export async function ensureOrquestaMcp(configPath: string, on: boolean): Promise<boolean> {
  let text = ''
  try {
    text = await fs.readFile(configPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    if (!on) return true
  }
  const next = withOrquestaMcp(text, on)
  if (next === null) return false
  if (next !== text) await writeFileAtomic(configPath, next)
  return true
}
