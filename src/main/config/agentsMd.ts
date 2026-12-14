// «Pasar a AGENTS.md» y «Copiar a Grok»: el texto resultante, sin disco (lo escribe `ConfigService`, con su diff y su
// escritura atómica). `AGENTS.md` es el archivo común a las IAs; `CLAUDE.md` queda como puente (`@AGENTS.md`) para que
// `claude` lanzado a mano siga leyendo lo mismo.

import { AGENTS_MD_BRIDGE, isAgentsMdBridge, isAgentsMdImportLine } from '@shared/config'
import type { JsonValue } from '@shared/config'
import { splitFrontmatter } from '@shared/frontmatter'
import { applyFrontmatterEdit } from './markdownEdit'
import { parseFrontmatterData } from './validate'
import type { ParseResult } from './validate'

export const ALREADY_MIGRATED_MESSAGE = 'CLAUDE.md ya solo importa AGENTS.md: no hay nada que pasar.'
export const NO_CLAUDE_MD_MESSAGE = 'No hay CLAUDE.md que pasar.'
export const EMPTY_CLAUDE_MD_MESSAGE = 'CLAUDE.md está vacío y no hay AGENTS.md: no hay nada que pasar.'
export const SYMLINK_MESSAGE = 'CLAUDE.md o AGENTS.md es un enlace simbólico: Orquesta no lo convierte. Cámbialo a mano.'

export type MigrateResult =
  | { kind: 'done'; agentsMd: string; claudeMd: string }
  | { kind: 'nothing' }
  | { kind: 'error'; message: string }

function eolOf(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

/** Quita las líneas en blanco del principio y del final (conserva lo de dentro tal cual). */
function trimBlankLines(lines: string[]): string[] {
  let start = 0
  let end = lines.length
  while (start < end && (lines[start] ?? '').trim() === '') start++
  while (end > start && (lines[end - 1] ?? '').trim() === '') end--
  return lines.slice(start, end)
}

/**
 * El resultado de «Pasar a AGENTS.md» a partir de los dos textos (null = no existe):
 * - sin `CLAUDE.md`, error; si ya es el puente, nada;
 * - lo propio de `CLAUDE.md` (sin sus líneas `@AGENTS.md`, que en `AGENTS.md` serían importarse a sí mismo) pasa a
 *   `AGENTS.md`: entero si no existe o está vacío; si no, al final, tras una línea en blanco;
 * - `CLAUDE.md` queda con una sola línea, `@AGENTS.md`.
 * Conserva el fin de línea de cada archivo (el de `CLAUDE.md` para un `AGENTS.md` nuevo).
 */
export function migrateToAgentsMd(claudeMd: string | null, agentsMd: string | null): MigrateResult {
  if (claudeMd === null) return { kind: 'error', message: NO_CLAUDE_MD_MESSAGE }
  if (isAgentsMdBridge(claudeMd)) return { kind: 'nothing' }
  const claudeEol = eolOf(claudeMd)
  const claudeBom = claudeMd.startsWith('\uFEFF') ? '\uFEFF' : ''
  const moved = trimBlankLines(
    claudeMd
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .filter((line) => !isAgentsMdImportLine(line))
  )
  const hasAgents = agentsMd !== null && agentsMd.replace(/^\uFEFF/, '').trim() !== ''
  if (moved.length === 0 && agentsMd === null) return { kind: 'error', message: EMPTY_CLAUDE_MD_MESSAGE }

  let nextAgents: string
  if (moved.length === 0) nextAgents = agentsMd ?? ''
  else if (!hasAgents) nextAgents = claudeBom + moved.join(claudeEol) + claudeEol
  else {
    const current = agentsMd as string
    const eol = eolOf(current)
    nextAgents = `${current.replace(/\s+$/, '')}${eol}${eol}${moved.join(eol)}${eol}`
  }
  return { kind: 'done', agentsMd: nextAgents, claudeMd: `${claudeBom}${AGENTS_MD_BRIDGE}${claudeEol}` }
}

/** Lo que entiende Grok del frontmatter de un subagente; el resto (`tools`, `color`, modelo de Claude…) se quita. */
export const GROK_AGENT_FRONTMATTER_KEYS = ['name', 'description'] as const

/**
 * Un subagente de Claude (`.claude/agents/x.md`) como subagente de Grok: el mismo cuerpo y solo `name` y
 * `description`. Error si el frontmatter no se puede leer.
 */
export function claudeAgentToGrok(content: string): ParseResult<string> {
  const parsed = parseFrontmatterData(content)
  if (!parsed.ok) return parsed
  const data = parsed.value.data ?? {}
  const frontmatter: Record<string, JsonValue> = {}
  for (const key of GROK_AGENT_FRONTMATTER_KEYS) {
    const value = data[key]
    if (typeof value === 'string' && value.trim() !== '') frontmatter[key] = value
  }
  return applyFrontmatterEdit(null, frontmatter, splitFrontmatter(content).body)
}
