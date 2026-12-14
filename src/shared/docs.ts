// Documentación por nivel (tipo Obsidian, `docs/rediseno/05-documentacion.md`): tipos del contrato y funciones puras
// que usan main y el renderer. Archivos `.md` normales en carpetas normales; Orquesta no añade formato propio.
// Sin Node ni DOM.

import type { ConfigLevel } from './cascade'

/** Un nivel de docs: los de los ajustes (equipo, space, repo) y las notas de Assist, si existen. */
export type DocsLevel = ConfigLevel | { kind: 'assist' }

/** Carpeta por defecto del repo y del space (relativa a su dueño). La del equipo no tiene: se elige. */
export const DOCS_DEFAULT_DIR = 'docs'
/** `.md` más grande que se abre. */
export const DOC_MAX_BYTES = 2 * 1024 * 1024
/** Adjunto (imagen) más grande que se sirve. */
export const DOC_ASSET_MAX_BYTES = 8 * 1024 * 1024
/** Entradas del árbol como mucho (con `truncated`). */
export const DOCS_TREE_MAX = 2000
/** Profundidad del árbol y de la vigilancia. */
export const DOCS_TREE_DEPTH = 8
/** Nombre de un archivo o carpeta nuevos. */
export const DOC_NAME_MAX = 120
/** Ruta relativa dentro de una raíz. */
export const DOC_REL_MAX = 1000

/** Imágenes que se sirven (lista cerrada). El svg solo se pinta dentro de `<img>`, donde no ejecuta. */
export const DOC_ASSET_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml'
}

export const DOC_TASK_CHANGED_MESSAGE = 'Esa tarea cambió. Vuelve a mirarla.'
export const DOC_NOT_TEXT_MESSAGE = 'Archivo demasiado grande o no es texto.'
export const DOC_MISSING_MESSAGE = 'Este archivo ya no está.'
export const DOC_NO_FOLDER_MESSAGE = 'Este nivel aún no tiene carpeta de docs.'
export const DOC_EXISTS_MESSAGE = 'Ya existe un archivo o carpeta con ese nombre.'

/** Ajustes de docs de un nivel (`orquesta.json` del anfitrión, nunca en el repo). */
export interface DocsLevelSettings {
  /**
   * Carpeta: relativa al repo o al space (null = `docs/`; `.` = la carpeta entera del space); absoluta en el equipo
   * (null = ninguna). En Assist no se usa.
   */
  dir: string | null
  /** «Decir a los agentes dónde están los docs»: una línea fija en su prompt de sistema. */
  tellAgents: boolean
  /** «Y darles acceso»: la carpeta va con `--add-dir` (solo space y equipo: la del repo ya es suya). */
  grantAccess: boolean
}

export const DEFAULT_DOCS_LEVEL_SETTINGS: DocsLevelSettings = { dir: null, tellAgents: false, grantAccess: false }

/** Una raíz de docs de una máquina, como la ve el renderer. */
export interface DocsRootInfo {
  level: DocsLevel
  /** `docsLevelKey(level)`, con la ruta canónica del repo. */
  key: string
  /** Nombre del dueño: el repo, el space, «Este equipo» o «Assist». */
  name: string
  /** Space al que pertenece un repo (null en el resto). */
  spaceId: string | null
  /** Carpeta para mostrar: relativa en repo y space (`docs/`), absoluta en el equipo; null = sin elegir. */
  dirLabel: string | null
  /** La carpeta existe. */
  exists: boolean
  /** Hay `.obsidian/` en la carpeta (se ofrece «Abrir en Obsidian»). */
  hasObsidian: boolean
  settings: DocsLevelSettings
}

export interface DocsRoots {
  roots: DocsRootInfo[]
}

export interface DocsEntry {
  /** Relativa a la raíz, con `/`. */
  rel: string
  kind: 'dir' | 'file'
}

export interface DocsTree {
  entries: DocsEntry[]
  truncated: boolean
}

/** Un `.md` leído, con su huella (`sha256` de los bytes). */
export interface DocFile {
  rel: string
  exists: boolean
  content: string
  /** null = no existe. */
  hash: string | null
  mtimeMs: number | null
}

/** Guardar con huella: guardado, o conflicto con lo que hay ahora en disco. */
export type DocWriteResult = { kind: 'saved'; file: DocFile } | { kind: 'conflict'; disk: DocFile }

/** Resultado de marcar una tarea: guardada, o la tarea ya no estaba (con el archivo de ahora para recargar). */
export type DocToggleResult = { kind: 'saved'; file: DocFile } | { kind: 'changed'; file: DocFile; message: string }

/** Lo que manda el renderer para exportar a PDF: el HTML ya saneado, con las imágenes como `data:`. */
export interface DocPdfRequest {
  title: string
  html: string
  font: DocsFont
}

export interface DocAsset {
  mime: string
  base64: string
}

/** Cambios en una raíz vigilada (lotes de 300 ms). */
export interface DocsChangedEvent {
  key: string
  rels: string[]
}

/** Clave estable de un nivel de docs (`levelKey` de la cascada, más `assist`). */
export function docsLevelKey(level: DocsLevel): string {
  switch (level.kind) {
    case 'assist':
      return 'assist'
    case 'machine':
      return 'machine'
    case 'space':
      return `space:${level.spaceId}`
    case 'repo':
      return `repo:${level.projectPath}`
  }
}

// ── Rutas y nombres ──

/** Caracteres que no valen en un nombre de archivo de Windows (y los de control). */
// eslint-disable-next-line no-control-regex
const BAD_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/

/**
 * Nombre de una nota o carpeta nueva: un solo segmento, sin `..` ni separadores, que no empiece por `.` (las
 * carpetas con punto no se listan) ni acabe en punto o espacio. Admite espacios y acentos.
 */
export function validDocName(name: string): boolean {
  if (name.length === 0 || name.length > DOC_NAME_MAX) return false
  if (name !== name.trim() || name.startsWith('.') || name.endsWith('.')) return false
  if (BAD_NAME_CHARS.test(name)) return false
  return !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)
}

/** Segmento que no se lista ni se toca: ocultos (`.git`, `.obsidian`…), `node_modules` y temporales. */
export function isHiddenDocSegment(segment: string): boolean {
  return segment.startsWith('.') || segment === 'node_modules' || segment.includes('.tmp-')
}

/**
 * Ruta relativa válida dentro de una raíz: con `/`, sin absoluta, sin `..`, `.` ni segmentos vacíos u ocultos.
 * La comprobación en disco (enlaces y junctions) la hace main.
 */
export function validDocRel(rel: string): boolean {
  if (rel.length === 0 || rel.length > DOC_REL_MAX || rel.includes('\\') || rel.includes('\0')) return false
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return false
  const parts = rel.split('/')
  return parts.every((p) => p !== '' && p !== '.' && p !== '..' && !isHiddenDocSegment(p))
}

/** Extensión en minúsculas, sin punto ('' si no tiene). */
export function docExtension(rel: string): string {
  const name = rel.slice(rel.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

export function isMarkdownRel(rel: string): boolean {
  return docExtension(rel) === 'md'
}

export function isAssetRel(rel: string): boolean {
  return Object.hasOwn(DOC_ASSET_TYPES, docExtension(rel))
}

/** Carpeta de una ruta relativa ('' = la raíz). */
export function docDirOf(rel: string): string {
  const i = rel.lastIndexOf('/')
  return i === -1 ? '' : rel.slice(0, i)
}

/** Nombre del archivo, sin carpeta. */
export function docBaseName(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1)
}

/** Une carpeta y nombre (carpeta '' = la raíz). */
export function joinDocRel(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`
}

/** Normaliza `a/./b/../c` dentro de la raíz; null si sale de ella. */
export function normalizeDocRel(rel: string): string | null {
  const out: string[] = []
  for (const part of rel.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.length === 0 ? null : out.join('/')
}

// ── Tareas ──

export interface DocTask {
  /** Línea del archivo (desde 0), contando el frontmatter. */
  line: number
  checked: boolean
  /** El texto de esa línea tal cual (sin el fin de línea), para `expected`. */
  text: string
}

const TASK_RE = /^(\uFEFF?[ \t]*(?:>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\](?=[ \t]|$)/
const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/

/** Líneas sin su fin de línea (`\r` incluido). */
function rawLines(text: string): string[] {
  return text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l))
}

/** Número de líneas del frontmatter (con sus `---`), 0 si no hay. Cuenta igual que `splitFrontmatter`. */
export function frontmatterLineCount(text: string): number {
  const lines = rawLines(text.replace(/^\uFEFF/, ''))
  if (!/^---[ \t]*$/.test(lines[0] ?? '')) return 0
  for (let i = 1; i < lines.length; i++) if (/^---[ \t]*$/.test(lines[i])) return i + 1
  return 0
}

/**
 * Las tareas (`- [ ]`, `- [x]`, también en listas anidadas, numeradas y citas) en orden, fuera del frontmatter y de
 * los bloques de código con vallas. Es el orden en que las pinta `marked`.
 */
export function taskLines(text: string): DocTask[] {
  const lines = rawLines(text)
  const tasks: DocTask[] = []
  let fence: string | null = null
  for (let i = frontmatterLineCount(text); i < lines.length; i++) {
    const line = lines[i]
    const unquoted = line.replace(/^\uFEFF?[ \t]*(?:>[ \t]?)*/, '')
    const f = FENCE_RE.exec(unquoted)
    if (f) {
      const mark = f[1]
      if (fence === null) fence = mark
      else if (mark[0] === fence[0] && mark.length >= fence.length && unquoted.trim() === mark) fence = null
      continue
    }
    if (fence !== null) continue
    const m = TASK_RE.exec(line)
    if (m) tasks.push({ line: i, checked: m[2] !== ' ', text: line })
  }
  return tasks
}

/** Tareas abiertas (`- [ ]`). */
export function openTaskCount(text: string): number {
  return taskLines(text).filter((t) => !t.checked).length
}

export type ToggleTaskResult = { ok: true; text: string; line: number; checked: boolean } | { ok: false }

/**
 * Marca o desmarca una tarea cambiando solo su línea. Si la línea `line` ya no es `expected`, busca `expected` en
 * todo el archivo: con una sola coincidencia (entre las tareas), la cambia ahí; con cero o varias, falla.
 * Conserva el BOM y el fin de línea de cada línea.
 */
export function toggleTaskLine(text: string, line: number, expected: string): ToggleTaskResult {
  const tasks = taskLines(text)
  let task = tasks.find((t) => t.line === line && t.text === expected)
  if (!task) {
    const same = tasks.filter((t) => t.text === expected)
    if (same.length !== 1) return { ok: false }
    task = same[0]
  }
  const m = TASK_RE.exec(task.text)
  if (!m) return { ok: false }
  const checked = !task.checked
  const next = `${m[1]}[${checked ? 'x' : ' '}]${task.text.slice(m[0].length)}`
  const parts = text.split('\n')
  const old = parts[task.line]
  parts[task.line] = old.endsWith('\r') ? `${next}\r` : next
  return { ok: true, text: parts.join('\n'), line: task.line, checked }
}

// ── Enlaces ──

export interface Wikilink {
  target: string
  heading: string | null
  alias: string | null
}

/** Lo de dentro de `[[…]]`: `Nota`, `Nota|alias`, `Nota#Encabezado`, `carpeta/Nota`. */
export function parseWikilink(inner: string): Wikilink {
  const bar = inner.indexOf('|')
  const alias = bar === -1 ? null : inner.slice(bar + 1).trim() || null
  const ref = bar === -1 ? inner : inner.slice(0, bar)
  const hash = ref.indexOf('#')
  const target = (hash === -1 ? ref : ref.slice(0, hash)).trim()
  const heading = hash === -1 ? null : ref.slice(hash + 1).trim() || null
  return { target, heading, alias }
}

function byShortest(a: string, b: string): number {
  return a.split('/').length - b.split('/').length || a.length - b.length || a.localeCompare(b)
}

/**
 * Resuelve un enlace (`[[…]]` o relativo `(otra.md)`) como Obsidian: ruta exacta si la hay; si no, por nombre de
 * archivo, primero en la misma carpeta y luego el de ruta más corta. Sin extensión, se prueba `.md`. Sin mayúsculas
 * si no hay coincidencia exacta. null = sin destino (o fuera de la raíz).
 */
export function resolveDocLink(files: readonly string[], from: string, target: string, relative = false): string | null {
  let t = target.trim().replace(/\\/g, '/')
  try {
    t = decodeURIComponent(t)
  } catch {
    // Un `%` suelto: se usa tal cual.
  }
  t = t.replace(/^\.\//, '')
  if (t === '' || t.startsWith('/')) return null
  const withExt = docExtension(t) === '' || (!isMarkdownRel(t) && !isAssetRel(t)) ? [t, `${t}.md`] : [t]
  const lower = new Map(files.map((f) => [f.toLowerCase(), f]))
  const pick = (rel: string | null): string | null => {
    if (rel === null) return null
    if (files.includes(rel)) return rel
    return lower.get(rel.toLowerCase()) ?? null
  }
  const fromDir = docDirOf(from)
  for (const cand of withExt) {
    // Relativo a la nota (los enlaces Markdown y los `[[./…]]`) y, si no, desde la raíz (los de Obsidian).
    const fromHere = pick(normalizeDocRel(joinDocRel(fromDir, cand)))
    if (fromHere) return fromHere
    if (relative) continue
    const fromRoot = pick(normalizeDocRel(cand))
    if (fromRoot) return fromRoot
  }
  if (relative) return null
  if (t.includes('/')) {
    // `carpeta/Nota` sin ruta exacta: la que acabe así, la más corta.
    for (const cand of withExt) {
      const suffix = `/${cand.toLowerCase()}`
      const found = files.filter((f) => f.toLowerCase().endsWith(suffix)).sort(byShortest)[0]
      if (found) return found
    }
    return null
  }
  for (const cand of withExt) {
    const name = cand.toLowerCase()
    const matches = files.filter((f) => docBaseName(f).toLowerCase() === name)
    if (matches.length === 0) continue
    const sameDir = matches.find((f) => docDirOf(f) === fromDir)
    return sameDir ?? [...matches].sort(byShortest)[0]
  }
  return null
}

/** Tipo de un `href` de una nota: qué hace la vista con él. */
export type DocHrefKind = 'external' | 'doc' | 'anchor' | 'ignored'

/** `http(s)` y `mailto` fuera; los relativos, dentro de la raíz; `#…`, en la nota; el resto (`file:`, `javascript:`…), nada. */
export function docHrefKind(href: string): DocHrefKind {
  const h = href.trim()
  if (h === '') return 'ignored'
  if (/^(https?:|mailto:)/i.test(h)) return 'external'
  if (h.startsWith('#')) return 'anchor'
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//') || h.startsWith('\\')) return 'ignored'
  return 'doc'
}

// ── Lo que se dice a los agentes ──

export interface DocsAgentEntry {
  kind: 'repo' | 'space' | 'machine'
  /** Relativa en el repo; absoluta en space y equipo. */
  path: string
}

const AGENT_LABEL: Record<DocsAgentEntry['kind'], string> = { repo: 'repo', space: 'space', machine: 'equipo' }

/**
 * La línea fija para el prompt de sistema («Decir a los agentes dónde están los docs»): solo rutas, sin fechas ni
 * recuentos (no rompe la caché del prompt). null = ningún nivel marcado.
 */
export function docsAgentLine(entries: readonly DocsAgentEntry[]): string | null {
  if (entries.length === 0) return null
  const order: DocsAgentEntry['kind'][] = ['repo', 'space', 'machine']
  const sorted = [...entries].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
  const shown = sorted.map((e) => `${AGENT_LABEL[e.kind]} ${e.kind === 'repo' ? `${e.path.replace(/\/+$/, '')}/` : e.path}`)
  return `Docs: ${shown.join(' · ')}`
}

/**
 * Archivo de un turno (relativo al cwd del agente, con `/`) dentro de la carpeta de docs del repo (relativa, p. ej.
 * `docs`): su ruta dentro de esa raíz si es un `.md`; null si cae fuera.
 */
export function docRelInRepoDocs(filePath: string, repoDocsDir: string): string | null {
  const dir = repoDocsDir.replace(/\\/g, '/').replace(/^\.\/?/, '').replace(/\/+$/, '')
  const file = filePath.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!isMarkdownRel(file)) return null
  const rel = dir === '' ? file : file.toLowerCase().startsWith(`${dir.toLowerCase()}/`) ? file.slice(dir.length + 1) : null
  return rel !== null && validDocRel(rel) ? rel : null
}

// ── Tipo de letra (ajustes de la app; vale para leer, editar y el PDF) ──

export const DOCS_FONT_FAMILIES = ['sans', 'serif', 'mono'] as const
export type DocsFontFamily = (typeof DOCS_FONT_FAMILIES)[number]
export const DOCS_FONT_WIDTHS = ['narrow', 'medium', 'full'] as const
export type DocsFontWidth = (typeof DOCS_FONT_WIDTHS)[number]
export const DOCS_FONT_SIZE_MIN = 13
export const DOCS_FONT_SIZE_MAX = 18

export interface DocsFont {
  family: DocsFontFamily
  /** px, de 13 a 18. */
  size: number
  width: DocsFontWidth
}

export const DEFAULT_DOCS_FONT: DocsFont = { family: 'sans', size: 15, width: 'medium' }

/** Pila de fuentes del sistema de cada familia (sin dependencias). */
export const DOCS_FONT_STACKS: Readonly<Record<DocsFontFamily, string>> = {
  sans: "'Segoe UI Variable Text', 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif",
  serif: "Cambria, Georgia, 'Times New Roman', serif",
  mono: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace"
}

/** Ancho máximo de la columna de lectura, en caracteres (null = completo). */
export const DOCS_WIDTH_CH: Readonly<Record<DocsFontWidth, number | null>> = { narrow: 56, medium: 68, full: null }
