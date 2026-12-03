// Separa el frontmatter YAML del cuerpo de un markdown (agentes y skills de Claude Code).
// Puro: lo usan main (para editar) y el renderer (para rellenar formularios).

export interface FrontmatterSplit {
  /** Texto YAML entre los dos `---` (sin ellos); null si el archivo no empieza con un bloque de frontmatter. */
  yaml: string | null
  /** Todo lo que va después del `---` de cierre (o el archivo entero si no hay frontmatter). */
  body: string
  /** Fin de línea del archivo, para conservarlo al reescribir. */
  eol: '\n' | '\r\n'
}

const FRONTMATTER_RE = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/

export function splitFrontmatter(text: string): FrontmatterSplit {
  const src = text.replace(/^\uFEFF/, '')
  const eol: FrontmatterSplit['eol'] = src.includes('\r\n') ? '\r\n' : '\n'
  const match = FRONTMATTER_RE.exec(src)
  if (!match) return { yaml: null, body: src, eol }
  return { yaml: match[1] ?? '', body: src.slice(match[0].length), eol }
}

/** Une frontmatter (YAML ya serializado, terminado o no en salto de línea) y cuerpo. */
export function joinFrontmatter(yaml: string, body: string, eol: FrontmatterSplit['eol'] = '\n'): string {
  const head = yaml.replace(/\r?\n$/, '').replace(/\r?\n/g, eol)
  return `---${eol}${head}${eol}---${eol}${body}`
}
