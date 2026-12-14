// Plantilla del PDF de una nota (`docs/rediseno/05-documentacion.md` §D6): HTML ya saneado en el renderer, con las
// imágenes como `data:`, en tema claro y A4. Sin Electron: se prueba aparte. La CSP no deja cargar nada de fuera
// (solo estilos en línea e imágenes `data:`); además la ventana va sin JS y su sesión cancela toda petición de red.

import { DOCS_FONT_STACKS } from '@shared/docs'
import type { DocPdfRequest } from '@shared/docs'

export const PDF_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'"

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
}

/** Quita de lo que llega del renderer cualquier cosa que pudiera cargar o ejecutar algo (segunda barrera). */
export function stripActive(html: string): string {
  return html
    .replace(/<(script|style|iframe|object|form|video|audio|picture|template)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(script|style|iframe|object|embed|link|meta|base|form|input|button|video|audio|source|picture|template)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:src|href|srcset|style)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (attr, value: string) => {
      const v = value.replace(/^["']|["']$/g, '').trim()
      if (/^\s*src/i.test(attr.trim()) && /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,/i.test(v)) return attr
      if (/^\s*href/i.test(attr.trim()) && /^(https?:|mailto:|#)/i.test(v)) return attr
      return ''
    })
}

/** Documento completo para imprimir: claro, A4 (márgenes en `printToPDF`), el tipo de letra elegido. */
export function pdfHtml(request: DocPdfRequest): string {
  const { font } = request
  const stack = DOCS_FONT_STACKS[font.family]
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PDF_CSP}">
<title>${escapeHtml(request.title)}</title>
<style>
  html { background: #fff; color: #18181b; }
  body { margin: 0; font-family: ${stack}; font-size: ${font.size}px; line-height: 1.6; }
  h1, h2, h3, h4 { line-height: 1.3; margin: 1.2em 0 0.5em; break-after: avoid; }
  h1 { font-size: 1.7em; } h2 { font-size: 1.35em; } h3 { font-size: 1.15em; }
  p, ul, ol, blockquote, pre, table { margin: 0.6em 0; }
  a { color: #1d4ed8; text-decoration: underline; }
  code { font-family: 'Cascadia Code', Consolas, monospace; font-size: 0.9em; background: #f4f4f5; padding: 0 0.25em; border-radius: 4px; }
  pre { background: #f4f4f5; padding: 0.8em; border-radius: 6px; white-space: pre-wrap; break-inside: avoid; }
  pre code { background: none; padding: 0; }
  blockquote { border-left: 3px solid #d4d4d8; padding-left: 0.8em; color: #52525b; }
  table { border-collapse: collapse; } td, th { border: 1px solid #d4d4d8; padding: 0.3em 0.6em; }
  img { max-width: 100%; }
  hr { border: 0; border-top: 1px solid #d4d4d8; }
  ul.contains-task-list, li.task { list-style: none; }
  .doc-task { display: inline-block; width: 0.85em; height: 0.85em; border: 1.5px solid #52525b; border-radius: 3px; margin-right: 0.45em; vertical-align: -0.1em; }
  .doc-task[aria-checked="true"] { background: #52525b; }
  .doc-props, .doc-external-img { color: #71717a; font-size: 0.9em; }
</style></head>
<body>${stripActive(request.html)}</body></html>`
}

/** Pie de página: título y fecha (`displayHeaderFooter`). */
export function pdfFooter(title: string, date: string): string {
  return `<div style="font-size:8px;width:100%;padding:0 18mm;color:#71717a;display:flex;justify-content:space-between;font-family:'Segoe UI',sans-serif"><span>${escapeHtml(title)}</span><span>${escapeHtml(date)} · <span class="pageNumber"></span>/<span class="totalPages"></span></span></div>`
}

/** Nombre de archivo a partir del título (sin caracteres que Windows no admite). */
export function safeFileName(title: string, ext: string): string {
  // eslint-disable-next-line no-control-regex
  const base = title.replace(/\.md$/i, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 120) || 'nota'
  return `${base}.${ext}`
}

/** Solo la plantilla (el mismo `file:`, comparado sin mayúsculas ni codificación) y las imágenes `data:`. */
export function isAllowedPdfRequest(url: string, template: string | null): boolean {
  if (url.startsWith('data:')) return true
  if (template === null || !url.startsWith('file:')) return false
  const path = (u: string): string => {
    try {
      return decodeURIComponent(new URL(u).pathname).toLowerCase()
    } catch {
      return ''
    }
  }
  return path(url) !== '' && path(url) === path(template)
}
