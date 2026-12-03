// Vigila los archivos de configuración de Claude Code de un proyecto (uno a la vez) y avisa en lotes.

import { relative, sep } from 'node:path'
import { watch } from 'chokidar'
import type { FSWatcher } from 'chokidar'
import type { ConfigChangedEvent } from '@shared/config'

export interface ConfigWatcherDeps {
  emit(event: ConfigChangedEvent): void
  /** Ventana para agrupar cambios (ms). */
  debounceMs?: number
}

const ROOT_FILES = new Set(['CLAUDE.md', 'CLAUDE.local.md', '.mcp.json', '.claude'])
const CLAUDE_DIR_ENTRIES = new Set(['CLAUDE.md', 'settings.json', 'settings.local.json', 'agents', 'skills'])

/**
 * ¿Se vigila esta ruta relativa (con `/`)? Solo lo que lee la app: CLAUDE.md, settings, `.mcp.json`,
 * `.claude/agents/*.md` (sin recursión) y `.claude/skills/<dir>/*` (profundidad 1). Fuera los temporales
 * de las escrituras atómicas y todo lo demás (worktrees incluidos), para no recorrer el repo.
 */
export function isWatchedRelPath(rel: string): boolean {
  if (rel === '') return true
  if (rel.includes('.tmp-')) return false
  const parts = rel.split('/')
  const [first, second, third] = parts
  if (parts.length === 1) return ROOT_FILES.has(first as string)
  if (first !== '.claude') return false
  if (parts.length === 2) return CLAUDE_DIR_ENTRIES.has(second as string)
  if (second === 'agents') return parts.length === 3 && (third as string).toLowerCase().endsWith('.md')
  if (second === 'skills') return parts.length <= 4
  return false
}

export class ConfigWatcher {
  private watcher: FSWatcher | null = null
  private projectPath: string | null = null
  private pending = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private readyPromise: Promise<void> = Promise.resolve()
  private readonly debounceMs: number

  constructor(private readonly deps: ConfigWatcherDeps) {
    this.debounceMs = deps.debounceMs ?? 200
  }

  get current(): string | null {
    return this.projectPath
  }

  /** Resuelve cuando chokidar ha terminado el recorrido inicial (para los tests). */
  ready(): Promise<void> {
    return this.readyPromise
  }

  /**
   * Cambia de proyecto (null = ninguno). Las llamadas van en cola: un `watch(B)` que llega mientras
   * `watch(A)` aún espera a cerrar el anterior no arranca un segundo chokidar huérfano.
   */
  watch(projectPath: string | null): Promise<void> {
    return this.enqueue(async () => {
      if (projectPath !== null && projectPath === this.projectPath && this.watcher) return
      await this.closeNow()
      if (projectPath === null) return
      this.projectPath = projectPath
      this.start(projectPath)
    })
  }

  private queue: Promise<void> = Promise.resolve()

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.queue.then(fn)
    this.queue = run.catch((error) => console.warn('[config] Error cambiando la vigilancia:', error))
    return run
  }

  private start(root: string): void {
    const watcher = watch(root, {
      ignoreInitial: true,
      followSymlinks: false,
      depth: 3,
      ignored: (path: string) => {
        const rel = relative(root, path)
        if (rel.startsWith('..')) return true
        return !isWatchedRelPath(rel.split(sep).join('/'))
      }
    })
    this.watcher = watcher
    this.readyPromise = new Promise<void>((resolve) => watcher.once('ready', () => resolve()))
    watcher.on('all', (_event, path) => {
      const rel = relative(root, path).split(sep).join('/')
      if (rel === '' || this.watcher !== watcher) return
      this.push(root, [rel])
    })
    watcher.on('error', (error) => console.warn('[config] Error vigilando la configuración:', error))
  }

  private push(projectPath: string, relPaths: string[]): void {
    if (projectPath !== this.projectPath) return
    for (const r of relPaths) this.pending.add(r)
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      const list = [...this.pending].sort()
      this.pending.clear()
      if (list.length > 0 && this.projectPath === projectPath) this.deps.emit({ projectPath, relPaths: list })
    }, this.debounceMs)
  }

  /** Deja de vigilar (al salir de la app). */
  close(): Promise<void> {
    return this.enqueue(() => this.closeNow())
  }

  private async closeNow(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.pending.clear()
    const w = this.watcher
    this.watcher = null
    this.projectPath = null
    if (w) await w.close()
  }
}
