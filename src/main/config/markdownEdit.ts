// Edición del frontmatter de agentes y skills: conserva el orden y los comentarios del YAML que no se toca.

import { Document, isMap, parseDocument } from 'yaml'
import type { ToStringOptions } from 'yaml'
import type { JsonValue } from '@shared/config'
import { joinFrontmatter, splitFrontmatter } from '@shared/frontmatter'
import { assertSafeKey } from './jsonText'
import { parseFrontmatterData } from './validate'
import type { ParseResult } from './validate'

// Sin plegar líneas largas: una descripción larga se queda en una línea.
const YAML_OPTIONS: ToStringOptions = { lineWidth: 0, minContentWidth: 0 }

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function newYaml(frontmatter: Record<string, JsonValue>): string | null {
  const entries = Object.entries(frontmatter).filter(([, v]) => v !== null)
  if (entries.length === 0) return null
  return new Document(Object.fromEntries(entries)).toString(YAML_OPTIONS)
}

/**
 * Aplica los cambios al frontmatter de `current` (null = archivo nuevo) y sustituye el cuerpo por `body`.
 * Por cada clave: `set`, o `delete` si el valor es null. Sin cambios en el frontmatter, la cabecera
 * se conserva byte a byte. Conserva el fin de línea y el BOM del archivo.
 */
export function applyFrontmatterEdit(
  current: string | null,
  frontmatter: Record<string, JsonValue>,
  body: string
): ParseResult<string> {
  try {
    Object.keys(frontmatter).forEach(assertSafeKey)
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }

  if (current === null) {
    const yaml = newYaml(frontmatter)
    const text = body.replace(/\r?\n/g, '\n')
    return { ok: true, value: yaml === null ? text : joinFrontmatter(yaml, text, '\n') }
  }

  const bom = current.startsWith('\uFEFF') ? '\uFEFF' : ''
  const split = splitFrontmatter(current)
  const eol = split.eol
  const newBody = body.replace(/\r?\n/g, eol)

  if (split.yaml === null) {
    const yaml = newYaml(frontmatter)
    return { ok: true, value: bom + (yaml === null ? newBody : joinFrontmatter(yaml, newBody, eol)) }
  }

  const doc = parseDocument(split.yaml)
  const first = doc.errors[0]
  if (first) {
    return { ok: false, error: `El frontmatter no es YAML válido (${first.message.split('\n')[0]}). Arréglalo en la vista cruda.` }
  }
  if (doc.contents !== null && !isMap(doc.contents)) {
    return { ok: false, error: 'El frontmatter no es una lista de «clave: valor». Arréglalo en la vista cruda.' }
  }
  // Los datos actuales, por `parseFrontmatterData`: traduce y rechaza lo que no es JSON (alias circulares, !!binary…).
  const parsed = parseFrontmatterData(current)
  if (!parsed.ok) return { ok: false, error: `${parsed.error} Arréglalo en la vista cruda.` }
  const currentData = parsed.value.data ?? {}

  let changed = false
  for (const [key, value] of Object.entries(frontmatter)) {
    if (value === null) {
      if (doc.has(key)) {
        doc.delete(key)
        changed = true
      }
    } else if (!(key in currentData) || !sameValue(currentData[key], value)) {
      doc.set(key, value)
      changed = true
    }
  }

  const src = current.slice(bom.length)
  // Sin cambios: la cabecera tal cual (incluidos espacios y saltos raros alrededor de los `---`).
  const header = src.slice(0, src.length - split.body.length)
  const out = changed ? joinFrontmatter(doc.toString(YAML_OPTIONS), newBody, eol) : header + newBody
  return { ok: true, value: bom + out }
}
