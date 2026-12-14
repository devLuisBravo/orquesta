// Archivos de docs confinados a su raíz (`docs/rediseno/05-documentacion.md` §D5, §D7, §D9): árbol con topes, leer
// con huella, guardar con huella y escritura atómica, crear nota o carpeta, marcar una tarea cambiando solo su línea
// y servir imágenes. El renderer manda nivel + ruta relativa; aquí se une con `joinInside` y se comprueba la ruta
// real dentro de la raíz (ni `..`, ni enlaces simbólicos ni junctions que salgan).

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { Dirent } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import {
  DOC_ASSET_MAX_BYTES,
  DOC_ASSET_TYPES,
  DOC_EXISTS_MESSAGE,
  DOC_MAX_BYTES,
  DOC_NOT_TEXT_MESSAGE,
  DOC_TASK_CHANGED_MESSAGE,
  DOCS_TREE_DEPTH,
  DOCS_TREE_MAX,
  docExtension,
  isAssetRel,
  isHiddenDocSegment,
  isMarkdownRel,
  joinDocRel,
  toggleTaskLine,
  validDocName,
  validDocRel
} from '@shared/docs'
import type { DocAsset, DocFile, DocsEntry, DocsLevel, DocsTree, DocWriteResult } from '@shared/docs'
import { assertInsideRoot, isInside, joinInside, OUTSIDE_ROOT_MESSAGE } from '../config/paths'
import { writeTarget } from '../config/configService'
import { writeFileAtomic } from '../store/appStore'
import type { DocsRoots, ResolvedDocsRoot } from './roots'

export function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** Resultado de marcar una tarea: guardada, o la tarea ya no estaba (con el archivo de ahora para recargar). */
export type DocToggleResult = { kind: 'saved'; file: DocFile } | { kind: 'changed'; file: DocFile; message: string }

export interface DocsServiceDeps {
  roots: DocsRoots
  /** Carpetas reales que nunca se tocan aunque caigan dentro de una raíz (`~/.claude`, `~/.grok`, `userData`…). */
  forbidden(): readonly string[]
}

export class DocsService {
  constructor(private readonly deps: DocsServiceDeps) {}

  /** Ruta absoluta comprobada dentro de la raíz (exista o no). */
  private async inside(root: ResolvedDocsRoot & { dir: string }, rel: string): Promise<string> {
    if (!validDocRel(rel)) throw new Error(OUTSIDE_ROOT_MESSAGE)
    const abs = joinInside(root.dir, rel)
    if (root.skip.some((s) => isInside(s, abs))) throw new Error(OUTSIDE_ROOT_MESSAGE)
    await assertInsideRoot(root.dir, abs, this.deps.forbidden())
    return abs
  }

  /** La ruta absoluta de un archivo o carpeta (para «Mostrar en la carpeta», arrastrar o la Papelera, en local). */
  async absolutePath(level: DocsLevel, rel: string | null): Promise<string> {
    const root = await this.deps.roots.require(level)
    return rel === null ? root.dir : this.inside(root, rel)
  }

  /** Crea la carpeta de docs del nivel (vacía). Solo repo y space: la del equipo se elige ya existente. */
  async createRoot(level: DocsLevel): Promise<void> {
    const root = await this.deps.roots.require(level)
    if (root.owner === null) throw new Error('Esa carpeta no se crea desde aquí.')
    await assertInsideRoot(root.owner, root.dir, this.deps.forbidden())
    await fs.mkdir(root.dir, { recursive: true })
  }

  /**
   * Carpetas y archivos (`.md` e imágenes) de la raíz, sin ocultos ni `node_modules`, hasta `DOCS_TREE_DEPTH` niveles
   * y `DOCS_TREE_MAX` entradas. Los enlaces simbólicos no se siguen ni se listan.
   */
  async tree(level: DocsLevel): Promise<DocsTree> {
    const root = await this.deps.roots.resolve(level)
    const entries: DocsEntry[] = []
    if (root.dir === null) return { entries, truncated: false }
    const rootDir = root.dir
    const st = await fs.stat(rootDir).catch(() => null)
    if (!st?.isDirectory()) return { entries, truncated: false }
    const forbidden = this.deps.forbidden()
    const queue: { abs: string; rel: string; depth: number }[] = [{ abs: rootDir, rel: '', depth: 0 }]
    let truncated = false
    while (queue.length > 0) {
      const { abs, rel, depth } = queue.shift() as { abs: string; rel: string; depth: number }
      let dirents: Dirent[]
      try {
        dirents = await fs.readdir(abs, { withFileTypes: true })
      } catch {
        continue
      }
      dirents.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base', numeric: true }))
      for (const d of dirents) {
        if (isHiddenDocSegment(d.name) || d.isSymbolicLink()) continue
        const childRel = joinDocRel(rel, d.name)
        const childAbs = join(abs, d.name)
        if (d.isDirectory()) {
          if (root.skip.some((s) => isInside(s, childAbs)) || forbidden.some((f) => isInside(f, childAbs))) continue
          if (!validDocRel(childRel)) continue
          if (entries.length >= DOCS_TREE_MAX) {
            truncated = true
            break
          }
          entries.push({ rel: childRel, kind: 'dir' })
          if (depth + 1 < DOCS_TREE_DEPTH) queue.push({ abs: childAbs, rel: childRel, depth: depth + 1 })
        } else if (d.isFile() && (isMarkdownRel(d.name) || isAssetRel(d.name)) && validDocRel(childRel)) {
          if (entries.length >= DOCS_TREE_MAX) {
            truncated = true
            break
          }
          entries.push({ rel: childRel, kind: 'file' })
        }
      }
      if (truncated) break
    }
    return { entries, truncated }
  }

  private async readAt(abs: string, rel: string): Promise<DocFile> {
    let buf: Buffer
    let mtimeMs: number
    try {
      const st = await fs.stat(abs)
      if (!st.isFile() || st.size > DOC_MAX_BYTES) throw new Error(DOC_NOT_TEXT_MESSAGE)
      buf = await fs.readFile(abs)
      mtimeMs = st.mtimeMs
    } catch (error) {
      if (isMissing(error)) return { rel, exists: false, content: '', hash: null, mtimeMs: null }
      throw error
    }
    if (buf.length > DOC_MAX_BYTES || buf.includes(0)) throw new Error(DOC_NOT_TEXT_MESSAGE)
    return { rel, exists: true, content: buf.toString('utf8'), hash: sha256(buf), mtimeMs }
  }

  /** Lee un `.md` con su huella. No existe = `exists: false`. */
  async read(level: DocsLevel, rel: string): Promise<DocFile> {
    if (!isMarkdownRel(rel)) throw new Error('Solo se abren archivos .md.')
    const root = await this.deps.roots.require(level)
    return this.readAt(await this.inside(root, rel), rel)
  }

  /**
   * Guarda un `.md` si el disco sigue como se leyó (`baseHash`; null = no existía). Si cambió, no escribe y devuelve
   * lo de ahora. Escritura atómica; un enlace simbólico se escribe en su destino (ya comprobado dentro).
   */
  async write(level: DocsLevel, rel: string, content: string, baseHash: string | null): Promise<DocWriteResult> {
    if (!isMarkdownRel(rel)) throw new Error('Solo se guardan archivos .md.')
    if (Buffer.byteLength(content, 'utf8') > DOC_MAX_BYTES) throw new Error(DOC_NOT_TEXT_MESSAGE)
    const root = await this.deps.roots.require(level)
    const abs = await this.inside(root, rel)
    const current = await this.readAt(abs, rel)
    if (current.hash !== baseHash) return { kind: 'conflict', disk: current }
    if (!current.exists) {
      const parent = dirname(abs)
      await assertInsideRoot(root.dir, parent, this.deps.forbidden())
      await fs.mkdir(parent, { recursive: true })
    }
    await writeFileAtomic(await writeTarget(abs), content)
    return { kind: 'saved', file: await this.readAt(abs, rel) }
  }

  /** Crea una nota (`.md` vacía; se añade la extensión si falta) o una carpeta. Nunca pisa nada. Devuelve su ruta. */
  async create(level: DocsLevel, dirRel: string, name: string, kind: 'note' | 'dir'): Promise<string> {
    if (!validDocName(name)) throw new Error('Nombre no válido.')
    const fileName = kind === 'note' && docExtension(name) !== 'md' ? `${name}.md` : name
    const rel = joinDocRel(dirRel, fileName)
    const root = await this.deps.roots.require(level)
    const st = await fs.stat(root.dir).catch(() => null)
    if (!st?.isDirectory()) throw new Error('La carpeta de docs no existe.')
    const abs = await this.inside(root, rel)
    if (dirRel !== '') {
      const parent = await this.inside(root, dirRel)
      const pst = await fs.stat(parent).catch(() => null)
      if (!pst?.isDirectory()) throw new Error('Esa carpeta ya no existe.')
    }
    try {
      if (kind === 'dir') await fs.mkdir(abs)
      else await fs.writeFile(abs, '', { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(DOC_EXISTS_MESSAGE, { cause: error })
      throw error
    }
    return rel
  }

  /**
   * Marca o desmarca una tarea cambiando solo su línea (`toggleTaskLine`): relee el archivo, comprueba el texto de esa
   * línea (o lo busca si se movió) y escribe de forma atómica. Sin huella del archivo entero: un agente puede estar
   * escribiendo en otra parte y la tarea se marca igual.
   */
  async toggleTask(level: DocsLevel, rel: string, line: number, expected: string): Promise<DocToggleResult> {
    if (!isMarkdownRel(rel)) throw new Error('Solo hay tareas en archivos .md.')
    const root = await this.deps.roots.require(level)
    const abs = await this.inside(root, rel)
    const current = await this.readAt(abs, rel)
    if (!current.exists) return { kind: 'changed', file: current, message: DOC_TASK_CHANGED_MESSAGE }
    const result = toggleTaskLine(current.content, line, expected)
    if (!result.ok) return { kind: 'changed', file: current, message: DOC_TASK_CHANGED_MESSAGE }
    await writeFileAtomic(await writeTarget(abs), result.text)
    return { kind: 'saved', file: await this.readAt(abs, rel) }
  }

  /** Una imagen de la lista cerrada, como base64 (el renderer la pinta como `data:`). */
  async readAsset(level: DocsLevel, rel: string): Promise<DocAsset> {
    const ext = docExtension(rel)
    const mime = Object.hasOwn(DOC_ASSET_TYPES, ext) ? DOC_ASSET_TYPES[ext] : undefined
    if (!mime) throw new Error('Ese tipo de archivo no se muestra.')
    const root = await this.deps.roots.require(level)
    const abs = await this.inside(root, rel)
    const st = await fs.stat(abs)
    if (!st.isFile() || st.size > DOC_ASSET_MAX_BYTES) throw new Error('Imagen demasiado grande.')
    const buf = await fs.readFile(abs)
    return { mime, base64: buf.toString('base64') }
  }
}

/** Ruta relativa (con `/`) de `abs` dentro de `dir`; null si cae fuera. */
export function relInside(dir: string, abs: string): string | null {
  const rel = relative(dir, abs)
  if (rel === '' || rel.startsWith('..')) return null
  return rel.split(sep).join('/')
}
