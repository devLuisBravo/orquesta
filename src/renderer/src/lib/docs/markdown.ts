// Markdown de una nota a HTML (sin sanear: lo sanea `DocReader` con DOMPurify). Lógica pura, sin DOM:
// - Cada bloque de primer nivel va en `<div data-line="N">` (doble clic → editar en esa línea).
// - Las tareas, `<span class="doc-task" role="checkbox" data-task="i">` (la i-ésima de `taskLines`).
// - `[[Nota]]`, `[[Nota|alias]]`, `[[Nota#Encabezado]]` y los `.md` relativos: enlaces dentro de la raíz
//   (`data-doc-target`), atenuados si no existen (`data-doc-missing`, «Crear nota» al pulsarlo).
// - `![[img.png]]` y `![](img.png)`: `<img data-doc-asset>` sin `src` (lo pone la vista como `data:` tras pedirlo a
//   main). Las imágenes externas no se cargan: se ve «Imagen externa» y su enlace.
// - El frontmatter no se pinta: se devuelve aparte (`properties`) para la fila plegada «Propiedades».

import { Marked } from 'marked'
import type { Token, Tokens } from 'marked'
import {
  docHrefKind,
  frontmatterLineCount,
  isAssetRel,
  parseWikilink,
  resolveDocLink,
  taskLines
} from '@shared/docs'
import type { DocTask } from '@shared/docs'

export interface DocRenderContext {
  /** Ruta de la nota dentro de su raíz. */
  rel: string
  /** Archivos de la raíz (`.md` e imágenes), para resolver los enlaces. */
  files: readonly string[]
}

export interface DocProperty {
  key: string
  value: string
}

export interface RenderedDoc {
  html: string
  /** Tareas en orden (la i-ésima casilla pintada es `tasks[i]`). */
  tasks: DocTask[]
  /** Casillas pintadas: si no coinciden con `tasks`, las casillas no se activan (no se sabría qué línea tocar). */
  renderedTasks: number
  properties: DocProperty[] | null
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
}

/** Id de un encabezado (para `#ancla` y `[[Nota#Encabezado]]`), con prefijo para no pisar nada del DOM. */
export function headingId(text: string): string {
  const slug = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `h-${slug || 'x'}`
}

/** Pares `clave: valor` del frontmatter tal cual (sin interpretar el YAML). */
export function frontmatterProperties(text: string): DocProperty[] | null {
  const count = frontmatterLineCount(text)
  if (count === 0) return null
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).slice(1, count - 1)
  const out: DocProperty[] = []
  for (const line of lines) {
    const m = /^([^\s#:][^:]*):\s*(.*)$/.exec(line)
    if (m) out.push({ key: m[1].trim(), value: m[2].trim() })
    else if (out.length > 0 && /^\s+\S/.test(line)) {
      const last = out[out.length - 1]
      last.value = last.value ? `${last.value} ${line.trim()}` : line.trim()
    }
  }
  return out
}

function linkHtml(target: string | null, label: string, heading: string | null): string {
  if (target === null) {
    return `<a href="#" class="doc-link doc-link--missing" data-doc-missing="${escapeHtml(label)}">${escapeHtml(label)}</a>`
  }
  const anchor = heading ? ` data-doc-heading="${escapeHtml(headingId(heading))}"` : ''
  return `<a href="#" class="doc-link" data-doc-target="${escapeHtml(target)}"${anchor}>${escapeHtml(label)}</a>`
}

function assetHtml(rel: string, alt: string): string {
  return `<img data-doc-asset="${escapeHtml(rel)}" alt="${escapeHtml(alt)}">`
}

function externalImageHtml(href: string, alt: string): string {
  return `<span class="doc-external-img">Imagen externa: <a href="${escapeHtml(href)}">${escapeHtml(alt || href)}</a></span>`
}

/** Pinta una nota. `ctx.files` puede ir vacío (sin árbol): los enlaces salen como sin destino. */
export function renderDocMarkdown(text: string, ctx: DocRenderContext): RenderedDoc {
  const fmLines = frontmatterLineCount(text)
  const lines = text.split('\n')
  const body = lines.slice(fmLines).join('\n')
  const tasks = taskLines(text)
  let taskIndex = 0

  const marked = new Marked({ gfm: true, async: false })
  marked.use({
    extensions: [
      {
        name: 'wikilink',
        level: 'inline',
        start: (src: string) => {
          const i = src.indexOf('[[')
          if (i <= 0) return i
          return src[i - 1] === '!' ? i - 1 : i
        },
        tokenizer(src: string) {
          const m = /^(!?)\[\[([^\]\n]{1,300})\]\]/.exec(src)
          if (!m) return undefined
          return { type: 'wikilink', raw: m[0], embed: m[1] === '!', inner: m[2] }
        },
        renderer(token: Tokens.Generic) {
          const link = parseWikilink(String(token['inner']))
          const label = link.alias ?? (link.heading ? `${link.target} › ${link.heading}` : link.target)
          if (token['embed'] && isAssetRel(link.target)) {
            const rel = resolveDocLink(ctx.files, ctx.rel, link.target)
            return rel ? assetHtml(rel, link.alias ?? link.target) : `<span class="doc-link--missing">${escapeHtml(link.target)}</span>`
          }
          if (link.target === '' && link.heading) {
            return `<a href="#${escapeHtml(headingId(link.heading))}" class="doc-link">${escapeHtml(link.alias ?? link.heading)}</a>`
          }
          return linkHtml(resolveDocLink(ctx.files, ctx.rel, link.target), label, link.heading)
        }
      }
    ],
    renderer: {
      checkbox({ checked }: Tokens.Checkbox) {
        const i = taskIndex++
        const label = checked ? 'Hecha' : 'Pendiente'
        return `<span class="doc-task" role="checkbox" aria-checked="${checked ? 'true' : 'false'}" aria-label="${label}" tabindex="0" data-task="${i}"></span> `
      },
      heading({ tokens, depth, text: raw }: Tokens.Heading) {
        return `<h${depth} id="${headingId(raw)}">${this.parser.parseInline(tokens)}</h${depth}>\n`
      },
      link({ href, tokens }: Tokens.Link) {
        const inner = this.parser.parseInline(tokens)
        const kind = docHrefKind(href)
        if (kind === 'external' || kind === 'anchor') return `<a href="${escapeHtml(href)}">${inner}</a>`
        if (kind === 'ignored') return `<span>${inner}</span>`
        const path = href.split('#')[0]
        const heading = href.includes('#') ? href.slice(href.indexOf('#') + 1) : null
        const target = resolveDocLink(ctx.files, ctx.rel, path, true)
        if (target === null) return `<a href="#" class="doc-link doc-link--missing" data-doc-missing="${escapeHtml(path)}">${inner}</a>`
        const anchor = heading ? ` data-doc-heading="${escapeHtml(headingId(decodeURIComponentSafe(heading)))}"` : ''
        return `<a href="#" class="doc-link" data-doc-target="${escapeHtml(target)}"${anchor}>${inner}</a>`
      },
      image({ href, text: alt }: Tokens.Image) {
        const kind = docHrefKind(href)
        if (kind === 'external') return externalImageHtml(href, alt)
        if (kind !== 'doc') return escapeHtml(alt)
        const rel = resolveDocLink(ctx.files, ctx.rel, href, true)
        return rel && isAssetRel(rel) ? assetHtml(rel, alt) : `<span class="doc-link--missing">${escapeHtml(alt || href)}</span>`
      }
    }
  })

  const tokens = marked.lexer(body)
  const parts: string[] = []
  let line = fmLines
  for (const token of tokens as Token[]) {
    const start = line
    line += (token.raw.match(/\n/g) ?? []).length
    if (token.type === 'space') continue
    const one = Object.assign([token], { links: tokens.links }) as unknown as Parameters<typeof marked.parser>[0]
    parts.push(`<div class="doc-block" data-line="${start}">${marked.parser(one)}</div>`)
  }
  return { html: parts.join('\n'), tasks, renderedTasks: taskIndex, properties: frontmatterProperties(text) }
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** Línea (desde 0) del bloque más cercano a un elemento con `data-line`; null si no hay. */
export function blockLine(dataLine: string | null | undefined): number | null {
  if (dataLine === null || dataLine === undefined) return null
  const n = Number(dataLine)
  return Number.isInteger(n) && n >= 0 ? n : null
}

/** Posición (índice de carácter) del principio de la línea `line` en `text`, para poner ahí el cursor. */
export function offsetOfLine(text: string, line: number): number {
  let offset = 0
  for (let i = 0; i < line; i++) {
    const next = text.indexOf('\n', offset)
    if (next === -1) return text.length
    offset = next + 1
  }
  return offset
}
