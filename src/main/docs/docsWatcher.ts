// Vigilancia de las raíces de docs abiertas (`docs/rediseno/05-documentacion.md` §D5): un chokidar por raíz, solo
// `.md` e imágenes, sin carpetas con punto ni `node_modules`, profundidad ≤ 8 y avisos en lotes de 300 ms. Solo
// mientras la vista Docs está abierta: cada `docs:watch` es una concesión de `DOCS_WATCH_LEASE_MS` que el renderer
// renueva cada 5 s; si caduca, se cierra todo. Sin la vista, cero vigilancia.

import { relative, sep } from 'node:path'
import { watch } from 'chokidar'
import type { FSWatcher } from 'chokidar'
import { DOCS_TREE_DEPTH, isAssetRel, isHiddenDocSegment, isMarkdownRel } from '@shared/docs'
import type { DocsChangedEvent } from '@shared/docs'
import { isInside } from '../config/paths'
import { normalizePath } from '../spaces/scanRepos'

/** Lo que dura una concesión sin renovar. */
export const DOCS_WATCH_LEASE_MS = 10_000
export const DOCS_WATCH_DEBOUNCE_MS = 300

export interface DocsWatchTarget {
  key: string
  dir: string
  /** Carpetas dentro que no se vigilan (los repos de un space con `.`). */
  skip: string[]
}

export interface DocsWatcherDeps {
  emit(event: DocsChangedEvent): void
  debounceMs?: number
  leaseMs?: number
  now?(): number
}

interface WatchedRoot {
  target: DocsWatchTarget
  watcher: FSWatcher
  ready: Promise<void>
  pending: Set<string>
  timer: NodeJS.Timeout | null
}

/** ¿Se vigila esta ruta relativa (con `/`)? Las carpetas sí (para bajar); de los archivos, solo `.md` e imágenes. */
export function isDocsWatchedRel(rel: string, isFile: boolean | null): boolean {
  if (rel === '') return true
  const parts = rel.split('/')
  if (parts.some(isHiddenDocSegment)) return false
  if (isFile === false) return true
  if (isFile === true) return isMarkdownRel(rel) || isAssetRel(rel)
  // Sin saber si es archivo: lo que no tenga extensión puede ser una carpeta.
  return isMarkdownRel(rel) || isAssetRel(rel) || !parts[parts.length - 1].includes('.')
}

export class DocsWatcher {
  private readonly roots = new Map<string, WatchedRoot>()
  private readonly debounceMs: number
  private readonly leaseMs: number
  private readonly now: () => number
  private expiresAt = 0
  private leaseTimer: NodeJS.Timeout | null = null

  constructor(private readonly deps: DocsWatcherDeps) {
    this.debounceMs = deps.debounceMs ?? DOCS_WATCH_DEBOUNCE_MS
    this.leaseMs = deps.leaseMs ?? DOCS_WATCH_LEASE_MS
    this.now = deps.now ?? Date.now
  }

  /** Las claves vigiladas ahora. */
  get watchedKeys(): string[] {
    return [...this.roots.keys()]
  }

  /** Resuelve cuando chokidar ha terminado el recorrido inicial (para los tests). */
  async ready(): Promise<void> {
    await Promise.all([...this.roots.values()].map((r) => r.ready))
  }

  /**
   * Vigila estas raíces durante la concesión y deja las demás ([] = nada). Las que ya se vigilaban siguen con su
   * chokidar.
   */
  async watch(targets: readonly DocsWatchTarget[]): Promise<void> {
    const wanted = new Map(targets.map((t) => [`${t.key}\n${normalizePath(t.dir)}`, t]))
    for (const [id, root] of [...this.roots]) {
      if (wanted.has(id)) continue
      this.roots.delete(id)
      await this.closeRoot(root)
    }
    for (const [id, target] of wanted) if (!this.roots.has(id)) this.roots.set(id, this.start(id, target))
    if (this.roots.size === 0) {
      this.clearLease()
      return
    }
    this.expiresAt = this.now() + this.leaseMs
    if (!this.leaseTimer) this.armLease(this.leaseMs)
  }

  private armLease(ms: number): void {
    this.leaseTimer = setTimeout(() => {
      this.leaseTimer = null
      const left = this.expiresAt - this.now()
      if (left > 0) {
        this.armLease(left)
        return
      }
      void this.close()
    }, ms)
    this.leaseTimer.unref?.()
  }

  private clearLease(): void {
    if (this.leaseTimer) clearTimeout(this.leaseTimer)
    this.leaseTimer = null
  }

  private start(id: string, target: DocsWatchTarget): WatchedRoot {
    const { dir } = target
    const watcher = watch(dir, {
      ignoreInitial: true,
      followSymlinks: false,
      depth: DOCS_TREE_DEPTH,
      ignored: (path: string, stats?: { isFile(): boolean }) => {
        const rel = relative(dir, path)
        if (rel.startsWith('..')) return true
        if (target.skip.some((s) => isInside(s, path))) return true
        return !isDocsWatchedRel(rel.split(sep).join('/'), stats ? stats.isFile() : null)
      }
    })
    const root: WatchedRoot = {
      target,
      watcher,
      ready: new Promise<void>((resolve) => watcher.once('ready', () => resolve())),
      pending: new Set(),
      timer: null
    }
    watcher.on('all', (_event, path) => {
      const rel = relative(dir, path).split(sep).join('/')
      if (rel === '' || this.roots.get(id) !== root) return
      this.push(id, root, rel)
    })
    watcher.on('error', (error) => console.warn('[docs] Error vigilando los docs:', error))
    return root
  }

  private push(id: string, root: WatchedRoot, rel: string): void {
    root.pending.add(rel)
    if (root.timer) return
    root.timer = setTimeout(() => {
      root.timer = null
      const rels = [...root.pending].sort()
      root.pending.clear()
      if (this.roots.get(id) !== root || rels.length === 0) return
      this.deps.emit({ key: root.target.key, rels })
    }, this.debounceMs)
  }

  /** Deja de vigilar todo (concesión caducada o al salir). */
  async close(): Promise<void> {
    this.clearLease()
    const all = [...this.roots.values()]
    this.roots.clear()
    await Promise.all(all.map((root) => this.closeRoot(root)))
  }

  private async closeRoot(root: WatchedRoot): Promise<void> {
    if (root.timer) clearTimeout(root.timer)
    root.timer = null
    root.pending.clear()
    await root.watcher.close()
  }
}
