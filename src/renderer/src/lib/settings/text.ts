// Texto de los archivos de configuración en los editores: el <textarea> trabaja con `\n` y sin BOM,
// y al guardar se devuelven el fin de línea y el BOM del archivo.

/** Marca de orden de bytes (U+FEFF), escrita como código para que no quede invisible en el fuente. */
export const BOM = String.fromCharCode(0xfeff)

export interface EditorTextMeta {
  eol: '\n' | '\r\n'
  bom: boolean
}

export function toEditorText(content: string): { text: string; meta: EditorTextMeta } {
  const bom = content.startsWith(BOM)
  const raw = bom ? content.slice(1) : content
  const eol: EditorTextMeta['eol'] = raw.includes('\r\n') ? '\r\n' : '\n'
  return { text: raw.replace(/\r\n/g, '\n'), meta: { eol, bom } }
}

export function fromEditorText(text: string, meta: EditorTextMeta): string {
  const normalized = text.replace(/\r\n/g, '\n')
  const body = meta.eol === '\r\n' ? normalized.replace(/\n/g, '\r\n') : normalized
  return meta.bom ? BOM + body : body
}

export type JsonObjectResult = { ok: true; value: Record<string, unknown> } | { ok: false; error: string }

/** Objeto JSON de un settings o de `.mcp.json`. Vacío (archivo inexistente) = `{}`. */
export function parseJsonObject(content: string): JsonObjectResult {
  const text = content.startsWith(BOM) ? content.slice(1) : content
  if (text.trim() === '') return { ok: true, value: {} }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (err) {
    return { ok: false, error: `JSON no válido: ${err instanceof Error ? err.message : String(err)}` }
  }
  if (!isPlainObject(value)) return { ok: false, error: 'El archivo no contiene un objeto JSON.' }
  return { ok: true, value }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Inserta `insert` en lugar de la selección; devuelve el texto y la posición del cursor. */
export function insertAtSelection(
  text: string,
  start: number,
  end: number,
  insert: string
): { text: string; cursor: number } {
  return { text: text.slice(0, start) + insert + text.slice(end), cursor: start + insert.length }
}
