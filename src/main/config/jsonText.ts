// Edición de JSON conservando lo que no se toca: orden de claves, fin de línea, BOM y salto final.

import type { JsonValue } from '@shared/config'
import { rewriteJson } from './jsonPatch'
import type { JsonRename } from './jsonPatch'
import { isPlainObject, parseJson } from './validate'

export interface JsonFormat {
  eol: '\n' | '\r\n'
  bom: boolean
  trailingNewline: boolean
}

/** Formato de un archivo nuevo. */
export const NEW_JSON_FORMAT: JsonFormat = { eol: '\n', bom: false, trailingNewline: true }

export function detectJsonFormat(text: string): JsonFormat {
  return {
    eol: text.includes('\r\n') ? '\r\n' : '\n',
    bom: text.startsWith('\uFEFF'),
    trailingNewline: /\n$/.test(text)
  }
}

/** 2 espacios, con el fin de línea, el BOM y el salto final del original. */
export function serializeJson(value: unknown, format: JsonFormat): string {
  let out = JSON.stringify(value, null, 2)
  if (format.eol === '\r\n') out = out.replace(/\n/g, '\r\n')
  if (format.trailingNewline) out += format.eol
  return format.bom ? `\uFEFF${out}` : out
}

export type JsonObject = Record<string, unknown>

/**
 * Objeto raíz del archivo para una edición estructurada. Sin archivo: `{}`.
 * Si no es JSON válido (o no es un objeto), error: se arregla en la vista cruda.
 */
export function loadJsonObject(
  content: string | null,
  relPath: string
): { ok: true; value: JsonObject; render: (rename?: JsonRename) => string } | { ok: false; error: string } {
  if (content === null) {
    const value: JsonObject = {}
    return { ok: true, value, render: () => serializeJson(value, NEW_JSON_FORMAT) }
  }
  const parsed = parseJson(content)
  if (!parsed.ok || !isPlainObject(parsed.value)) {
    return {
      ok: false,
      error: `${relPath} no es un JSON válido. Arréglalo en la vista cruda antes de editarlo con el formulario.`
    }
  }
  const value = parsed.value
  const original = structuredClone(value)
  return {
    ok: true,
    value,
    // Solo cambia el tramo afectado; si no se pudiera, el archivo entero reserializado (mismo contenido).
    render: (rename?: JsonRename) => {
      const text = rewriteJson(content, original, value, rename)
      if (text !== null) return text
      console.warn(`[config] ${relPath}: no se pudo editar en su sitio; se reescribe entero.`)
      return serializeJson(value, detectJsonFormat(content))
    }
  }
}

const FORBIDDEN_KEYS = new Set(['__proto__'])

export function assertSafeKey(key: string): void {
  if (FORBIDDEN_KEYS.has(key)) throw new Error(`Clave no permitida: ${key}`)
}

/**
 * Cambia `path` dentro de `root` (lo modifica). Las claves existentes conservan su posición; las nuevas
 * van al final. `null` borra la clave y, si quedan vacíos, los objetos padre (nunca la raíz).
 */
export function setAtPath(root: JsonObject, path: readonly string[], value: JsonValue): void {
  if (path.length === 0) throw new Error('Ruta vacía.')
  path.forEach(assertSafeKey)
  const parents: JsonObject[] = [root]
  let obj = root
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i] as string
    const next = obj[key]
    if (next === undefined) {
      if (value === null) return // nada que borrar
      const created: JsonObject = {}
      obj[key] = created
      obj = created
    } else if (isPlainObject(next)) {
      obj = next
    } else {
      throw new Error(`«${path.slice(0, i + 1).join('.')}» no es un objeto.`)
    }
    parents.push(obj)
  }
  const last = path[path.length - 1] as string
  if (value !== null) {
    obj[last] = structuredClone(value)
    return
  }
  if (!(last in obj)) return
  delete obj[last]
  // Quita los objetos padre que se queden vacíos (sin tocar la raíz).
  for (let i = parents.length - 1; i >= 1; i--) {
    const parent = parents[i - 1] as JsonObject
    const child = parents[i] as JsonObject
    if (Object.keys(child).length > 0) break
    delete parent[path[i - 1] as string]
  }
}

/** Renombra una clave conservando su posición. */
export function renameKey(obj: JsonObject, from: string, to: string, value: unknown): JsonObject {
  assertSafeKey(to)
  // fromEntries crea propiedades propias (una clave `__proto__` leída del archivo no toca el prototipo).
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => (k === from ? [to, value] : [k, v])))
}
