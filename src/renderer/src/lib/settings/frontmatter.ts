// Frontmatter de agentes y skills para rellenar formularios. Si el YAML no es válido, el formulario
// no se usa y queda solo la vista cruda.
import { parse } from 'yaml'
import { splitFrontmatter } from '@shared/frontmatter'
import { BOM, isPlainObject, type EditorTextMeta } from './text'

export type MarkdownDoc =
  | { ok: true; data: Record<string, unknown>; body: string; meta: EditorTextMeta }
  | { ok: false; error: string }

/** Separa y parsea el frontmatter. El cuerpo sale con `\n`; `meta` guarda el fin de línea del archivo. */
export function parseMarkdownDoc(content: string): MarkdownDoc {
  const bom = content.startsWith(BOM)
  const split = splitFrontmatter(content)
  const meta: EditorTextMeta = { eol: split.eol, bom }
  const body = split.body.replace(/\r\n/g, '\n')
  if (split.yaml === null) return { ok: true, data: {}, body, meta }
  let data: unknown
  try {
    data = parse(split.yaml)
  } catch (err) {
    return { ok: false, error: `El frontmatter no es YAML válido: ${firstLine(err)}` }
  }
  if (data === null || data === undefined) return { ok: true, data: {}, body, meta }
  if (!isPlainObject(data)) return { ok: false, error: 'El frontmatter no es una lista de claves y valores.' }
  return { ok: true, data, body, meta }
}

/** Cuerpo del formulario (con `\n`) con el fin de línea del archivo. */
export function bodyForFile(body: string, meta: EditorTextMeta): string {
  const normalized = body.replace(/\r\n/g, '\n')
  return meta.eol === '\r\n' ? normalized.replace(/\n/g, '\r\n') : normalized
}

function firstLine(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.split('\n')[0] ?? message
}

/** Texto de un valor del frontmatter ('' si no es texto ni número). */
export function stringField(data: Record<string, unknown>, key: string): string {
  const value = data[key]
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return ''
}
