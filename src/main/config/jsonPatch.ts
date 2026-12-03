// Reescribe un JSON con ediciones mínimas: solo cambia el tramo de texto afectado y el resto queda
// byte a byte (arrays compactos, orden de claves, sangría, fin de línea, BOM, salto final, comentarios).
// Se usa `parseTree` de jsonc-parser para los offsets; las ediciones se generan aquí porque el
// `modify` con formato de jsonc-parser reformatea líneas vecinas y, al quitar el último elemento de
// un array, corrompe el texto.

import { findNodeAtLocation, parseTree } from 'jsonc-parser'
import type { JSONPath, Node } from 'jsonc-parser'

interface Layout {
  unit: string
  eol: string
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Igualdad profunda (sin importar el orden de las claves). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((v, i) => deepEqual(v, b[i]))
  }
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a)
    if (ka.length !== Object.keys(b).length) return false
    return ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]))
  }
  return false
}

/** Sangría del archivo: la de la primera línea sangrada (tabulador o N espacios); por defecto, 2 espacios. */
export function detectIndent(text: string): string {
  const m = /\n([ \t]+)\S/.exec(text)
  if (!m) return '  '
  const ws = m[1] as string
  return ws.includes('\t') ? '\t' : ws
}

class JsonTextEditor {
  constructor(
    public text: string,
    private readonly layout: Layout
  ) {}

  private tree(): Node {
    const root = parseTree(this.text)
    if (!root) throw new Error('JSON no válido')
    return root
  }

  private node(path: JSONPath): Node {
    const n = findNodeAtLocation(this.tree(), path)
    if (!n) throw new Error(`No se encuentra ${path.join('.')}`)
    return n
  }

  private splice(offset: number, length: number, content: string): void {
    this.text = this.text.slice(0, offset) + content + this.text.slice(offset + length)
  }

  /** Espacios al principio de la línea en la que está `offset`. */
  private lineIndent(offset: number): string {
    const start = this.text.lastIndexOf('\n', offset - 1) + 1
    return /^[ \t]*/.exec(this.text.slice(start))?.[0] ?? ''
  }

  private pretty(value: unknown, indent: string): string {
    return JSON.stringify(value, null, this.layout.unit).split('\n').join(this.layout.eol + indent)
  }

  /** El nodo de un elemento del contenedor: la propiedad entera en objetos, el valor en arrays. */
  private item(n: Node): Node {
    return n.parent?.type === 'property' ? n.parent : n
  }

  replace(path: JSONPath, value: unknown): void {
    const n = this.node(path)
    this.splice(n.offset, n.length, this.pretty(value, this.lineIndent(this.item(n).offset)))
  }

  remove(path: JSONPath): void {
    const target = this.item(this.node(path))
    const container = target.parent as Node
    const children = container.children ?? []
    const i = children.indexOf(target)
    if (children.length === 1) {
      this.splice(container.offset + 1, container.length - 2, '')
    } else if (i > 0) {
      const prev = children[i - 1] as Node
      // `,<espacio>elemento`: lo que sigue (otra coma o el cierre) se queda igual.
      this.splice(prev.offset + prev.length, target.offset + target.length - (prev.offset + prev.length), '')
    } else {
      const next = children[1] as Node
      this.splice(target.offset, next.offset - target.offset, '')
    }
  }

  /** Inserta en un objeto (`key`) o en un array (`key` = null) en la posición `index` de sus elementos. */
  insert(containerPath: JSONPath, index: number, key: string | null, value: unknown): void {
    const container = this.node(containerPath)
    const children = container.children ?? []
    const at = Math.max(0, Math.min(index, children.length))
    const render = (indent: string, compact: boolean) => {
      // En una línea con el estilo habitual: `{ "a": 1, "b": [ 2 ] }` (los saltos dentro de textos van escapados).
      const v = compact ? JSON.stringify(value, null, 1).replace(/\n\s*/g, ' ') : this.pretty(value, indent)
      return key === null ? v : `${JSON.stringify(key)}: ${v}`
    }
    const { eol, unit } = this.layout
    if (children.length === 0) {
      const outer = this.lineIndent(container.offset)
      const inner = outer + unit
      this.splice(container.offset + 1, container.length - 2, `${eol}${inner}${render(inner, false)}${eol}${outer}`)
      return
    }
    const first = children[0] as Node
    const multiline = this.text.slice(container.offset, first.offset).includes('\n')
    const indent = multiline ? this.lineIndent(first.offset) : ''
    const sep = multiline ? `,${eol}${indent}` : ', '
    const content = render(indent, !multiline)
    if (at === 0) {
      this.splice(first.offset, 0, content + sep)
    } else {
      const prev = children[at - 1] as Node
      this.splice(prev.offset + prev.length, 0, sep + content)
    }
  }

  /** Cambia solo el texto de la clave `from` del objeto en `path`. */
  renameKey(path: JSONPath, from: string, to: string): void {
    const key = this.item(this.node([...path, from])).children?.[0]
    if (!key) throw new Error(`No se encuentra ${from}`)
    this.splice(key.offset, key.length, JSON.stringify(to))
  }

  /** Lleva el valor de `path` de `before` a `after` con el mínimo de ediciones. */
  diff(path: JSONPath, before: unknown, after: unknown): void {
    if (deepEqual(before, after)) return
    if (isObject(before) && isObject(after)) return this.diffObject(path, before, after)
    if (Array.isArray(before) && Array.isArray(after)) return this.diffArray(path, before, after)
    this.replace(path, after)
  }

  private diffObject(path: JSONPath, before: Record<string, unknown>, after: Record<string, unknown>): void {
    for (const k of Object.keys(before)) if (!Object.hasOwn(after, k)) this.remove([...path, k])
    for (const k of Object.keys(before)) if (Object.hasOwn(after, k)) this.diff([...path, k], before[k], after[k])
    const order = Object.keys(after)
    order.forEach((k, pos) => {
      if (Object.hasOwn(before, k)) return
      // Detrás de la clave anterior (en el orden nuevo) que ya esté en el archivo; si no hay, al principio.
      const present = (this.node(path).children ?? []).map((p) => p.children?.[0]?.value as string)
      let index = 0
      for (let j = pos - 1; j >= 0; j--) {
        const at = present.indexOf(order[j] as string)
        if (at !== -1) {
          index = at + 1
          break
        }
      }
      this.insert(path, index, k, after[k])
    })
  }

  /** Alineación por igualdad (LCS); los huecos se emparejan y se editan en su sitio. */
  private diffArray(path: JSONPath, before: unknown[], after: unknown[]): void {
    if (before.length === after.length) {
      before.forEach((v, i) => this.diff([...path, i], v, after[i]))
      return
    }
    const n = before.length
    const m = after.length
    const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        const row = lcs[i] as number[]
        row[j] = deepEqual(before[i], after[j])
          ? ((lcs[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((lcs[i + 1] as number[])[j] as number, row[j + 1] as number)
      }
    }
    // Anclas: pares (i, j) iguales del LCS.
    const anchors: [number, number][] = []
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (deepEqual(before[i], after[j])) {
        anchors.push([i, j])
        i++
        j++
      } else if (((lcs[i + 1] as number[])[j] as number) >= ((lcs[i] as number[])[j + 1] as number)) i++
      else j++
    }
    anchors.push([n, m])
    let cur = 0
    let i = 0
    let j = 0
    for (const [ai, aj] of anchors) {
      const olds = before.slice(i, ai)
      const news = after.slice(j, aj)
      const paired = Math.min(olds.length, news.length)
      for (let k = 0; k < paired; k++) this.diff([...path, cur++], olds[k], news[k])
      for (let k = paired; k < olds.length; k++) this.remove([...path, cur])
      for (let k = paired; k < news.length; k++) this.insert(path, cur++, null, news[k])
      if (ai < n) cur++
      i = ai + 1
      j = aj + 1
    }
  }
}

/**
 * Texto de `original` llevado de `before` (su contenido parseado) a `after`, tocando solo lo que cambia.
 * Conserva el BOM, el fin de línea, la sangría y el salto final. Si el resultado no parsea a `after`,
 * devuelve null (quien llama decide; nunca se escribe algo distinto de lo pedido).
 */
export interface JsonRename {
  /** Objeto que contiene la clave (p. ej. `['mcpServers']`). */
  path: string[]
  from: string
  to: string
}

/** `before` con la clave renombrada en su sitio (para diferenciar después solo el valor). */
function renamedValue(before: unknown, r: JsonRename): unknown {
  const holder: Record<string, unknown> = { root: structuredClone(before) }
  let parent = holder
  let key = 'root'
  for (const k of r.path) {
    parent = parent[key] as Record<string, unknown>
    key = k
  }
  const obj = parent[key] as Record<string, unknown>
  parent[key] = Object.fromEntries(Object.entries(obj).map(([k, v]) => (k === r.from ? [r.to, v] : [k, v])))
  return holder['root']
}

export function rewriteJson(original: string, before: unknown, after: unknown, rename?: JsonRename): string | null {
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : ''
  const body = original.slice(bom.length)
  const editor = new JsonTextEditor(body, { unit: detectIndent(body), eol: body.includes('\r\n') ? '\r\n' : '\n' })
  try {
    let base = before
    if (rename) {
      editor.renameKey(rename.path, rename.from, rename.to)
      base = renamedValue(before, rename)
    }
    editor.diff([], base, after)
  } catch (error) {
    console.warn('[config] No se pudo editar el JSON en su sitio:', error)
    return null
  }
  try {
    if (!deepEqual(JSON.parse(editor.text), after)) return null
  } catch {
    return null
  }
  return bom + editor.text
}
