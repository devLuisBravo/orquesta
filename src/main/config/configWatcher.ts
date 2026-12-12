// Vigila los archivos de configuración de Claude Code y avisa en lotes: los de un repo (`config:watch`) o los de un
// nivel y los de encima (`config:level-watch`: el repo, su space y el equipo). Un solo objetivo a la vez, compartido
// por los dos canales (manda la última llamada), y un chokidar por raíz: al pasar de un repo a otro del mismo space,
// los del space y el equipo siguen en marcha. Si la carpeta del space es también un repo, la raíz es una y avisa en
// los dos niveles.

import { relative, sep } from 'node:path'
import { watch } from 'chokidar'
import type { FSWatcher } from 'chokidar'
import { CONFIG_LEVEL_KINDS, LEVEL_CLAUDE_MD_FILES, LEVEL_SETTINGS_SCOPES, sameLevel } from '@shared/cascade'
import type { ConfigLevel, ConfigLevelKind } from '@shared/cascade'
import type { ConfigChangedEvent } from '@shared/config'
import { normalizePath, samePath } from '../spaces/scanRepos'
import { AGENTS_DIR, configRelPath, repoConfigRoot, SKILLS_DIR } from './paths'
import type { ConfigRoot } from './paths'

export interface ConfigWatcherDeps {
  emit(event: ConfigChangedEvent): void
  /** Ventana para agrupar cambios (ms). */
  debounceMs?: number
}

/** Lo que se lee en un nivel: archivos de la raíz y entradas de `.claude/`, sacados de lo que el nivel tiene. */
function watchedNames(kind: ConfigLevelKind): { root: Set<string>; claudeDir: Set<string> } {
  const root = new Set(['.claude'])
  const claudeDir = new Set<string>()
  const relPaths = [
    ...LEVEL_CLAUDE_MD_FILES[kind].map((file) => configRelPath({ kind: 'claudeMd', file })),
    ...LEVEL_SETTINGS_SCOPES[kind].map((scope) => configRelPath({ kind: 'settings', scope })),
    configRelPath({ kind: 'mcp' }),
    AGENTS_DIR,
    SKILLS_DIR
  ]
  for (const rel of relPaths) {
    const [first, second] = rel.split('/') as [string, string | undefined]
    if (second === undefined) root.add(first)
    else claudeDir.add(second)
  }
  return { root, claudeDir }
}

const WATCHED = Object.fromEntries(CONFIG_LEVEL_KINDS.map((kind) => [kind, watchedNames(kind)])) as Record<
  ConfigLevelKind,
  ReturnType<typeof watchedNames>
>

/**
 * ¿Se vigila esta ruta relativa (con `/`) en ese nivel? Solo lo que lee la app: CLAUDE.md, settings, `.mcp.json`,
 * `.claude/agents/*.md` (sin recursión) y `.claude/skills/<dir>/*` (profundidad 1). En el space y el equipo, sin
 * `CLAUDE.local.md`, `.claude/CLAUDE.md` ni `settings.local.json`. Fuera los temporales de las escrituras atómicas y
 * todo lo demás (worktrees y, en un space, sus repos), para no recorrer la carpeta.
 */
export function isWatchedRelPath(rel: string, kind: ConfigLevelKind = 'repo'): boolean {
  if (rel === '') return true
  if (rel.includes('.tmp-')) return false
  const { root, claudeDir } = WATCHED[kind]
  const parts = rel.split('/')
  const [first, second, third] = parts
  if (parts.length === 1) return root.has(first as string)
  if (first !== '.claude') return false
  if (parts.length === 2) return claudeDir.has(second as string)
  if (second === 'agents') return parts.length === 3 && (third as string).toLowerCase().endsWith('.md')
  if (second === 'skills') return parts.length <= 4
  return false
}

/** El aviso de un nivel: en el space y el equipo, `projectPath: ''` (un visor anterior a los niveles lo ignora). */
function changedEvent(level: ConfigLevel, relPaths: string[]): ConfigChangedEvent {
  return { projectPath: level.kind === 'repo' ? level.projectPath : '', relPaths, level: structuredClone(level) }
}

/** Una raíz vigilada: su chokidar y los niveles que viven en ella (dos si la carpeta del space es un repo). */
interface WatchedRoot {
  key: string
  dir: string
  levels: ConfigLevel[]
  /** Los tipos de nivel con los que arrancó el filtro de chokidar: si cambian, se rearranca. */
  kinds: string
  watcher: FSWatcher
  ready: Promise<void>
  pending: Set<string>
  timer: NodeJS.Timeout | null
}

type RootList = readonly ConfigRoot[] | null

const kindsOf = (levels: readonly ConfigLevel[]): string => [...new Set(levels.map((l) => l.kind))].sort().join(',')

/** Agrupa por carpeta (sin mayúsculas en Windows), sin niveles repetidos. */
function groupByDir(roots: readonly ConfigRoot[]): Map<string, { dir: string; levels: ConfigLevel[] }> {
  const out = new Map<string, { dir: string; levels: ConfigLevel[] }>()
  for (const { dir, level } of roots) {
    const key = normalizePath(dir)
    const entry = out.get(key) ?? { dir, levels: [] }
    if (!entry.levels.some((l) => sameLevel(l, level, samePath))) entry.levels.push(structuredClone(level))
    out.set(key, entry)
  }
  return out
}

export class ConfigWatcher {
  private readonly roots = new Map<string, WatchedRoot>()
  private readonly debounceMs: number
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: ConfigWatcherDeps) {
    this.debounceMs = deps.debounceMs ?? 200
  }

  /** Lo vigilado ahora: una entrada por nivel. */
  get watched(): ConfigRoot[] {
    return [...this.roots.values()].flatMap((r) => r.levels.map((level) => ({ dir: r.dir, level: structuredClone(level) })))
  }

  /** Resuelve cuando chokidar ha terminado el recorrido inicial de todas las raíces (para los tests). */
  async ready(): Promise<void> {
    await Promise.all([...this.roots.values()].map((r) => r.ready))
  }

  /** Solo un repo (`config:watch`), sin los niveles de encima; null = nada. */
  watch(projectPath: string | null): Promise<void> {
    return this.watchRoots(projectPath === null ? null : [repoConfigRoot(projectPath)])
  }

  /**
   * Vigila estas raíces y deja las demás (`config:level-watch`: el nivel y los de encima); null o [] = nada. Las que
   * ya se vigilaban siguen con su chokidar. Las llamadas van en cola, en el orden en que llegan (también si la lista
   * aún se está resolviendo): un `watch(B)` que llega mientras `watch(A)` cierra lo anterior no arranca un chokidar
   * huérfano, y siempre manda la última. Si la lista falla, la llamada falla y queda lo de antes.
   */
  watchRoots(roots: RootList | Promise<RootList>): Promise<void> {
    const pending = Promise.resolve(roots)
    // Que un rechazo mientras espera su turno no salga como «sin capturar»: lo recibe quien llamó.
    pending.catch(() => undefined)
    return this.enqueue(async () => {
      const wanted = groupByDir((await pending) ?? [])
      for (const [key, current] of [...this.roots]) {
        const next = wanted.get(key)
        if (next && kindsOf(next.levels) === current.kinds) {
          current.levels = next.levels
          continue
        }
        this.roots.delete(key)
        await this.closeRoot(current)
      }
      for (const [key, next] of wanted) {
        if (!this.roots.has(key)) this.roots.set(key, this.start(key, next.dir, next.levels))
      }
    })
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.queue.then(fn)
    this.queue = run.catch((error) => console.warn('[config] Error cambiando la vigilancia:', error))
    return run
  }

  private start(key: string, dir: string, levels: ConfigLevel[]): WatchedRoot {
    const kinds = [...new Set(levels.map((l) => l.kind))]
    const watcher = watch(dir, {
      ignoreInitial: true,
      followSymlinks: false,
      depth: 3,
      ignored: (path: string) => {
        const rel = relative(dir, path)
        if (rel.startsWith('..')) return true
        const relPath = rel.split(sep).join('/')
        return !kinds.some((kind) => isWatchedRelPath(relPath, kind))
      }
    })
    const root: WatchedRoot = {
      key,
      dir,
      levels,
      kinds: kindsOf(levels),
      watcher,
      ready: new Promise<void>((resolve) => watcher.once('ready', () => resolve())),
      pending: new Set(),
      timer: null
    }
    watcher.on('all', (_event, path) => {
      const rel = relative(dir, path).split(sep).join('/')
      if (rel === '' || this.roots.get(key) !== root) return
      this.push(root, rel)
    })
    watcher.on('error', (error) => console.warn('[config] Error vigilando la configuración:', error))
    return root
  }

  private push(root: WatchedRoot, rel: string): void {
    root.pending.add(rel)
    if (root.timer) return
    root.timer = setTimeout(() => {
      root.timer = null
      const list = [...root.pending].sort()
      root.pending.clear()
      if (this.roots.get(root.key) !== root) return
      // Un aviso por nivel, con lo que ese nivel lee.
      for (const level of root.levels) {
        const relPaths = list.filter((rel) => isWatchedRelPath(rel, level.kind))
        if (relPaths.length > 0) this.deps.emit(changedEvent(level, relPaths))
      }
    }, this.debounceMs)
  }

  /** Deja de vigilar (al salir de la app). */
  close(): Promise<void> {
    return this.enqueue(async () => {
      const all = [...this.roots.values()]
      this.roots.clear()
      await Promise.all(all.map((root) => this.closeRoot(root)))
    })
  }

  private async closeRoot(root: WatchedRoot): Promise<void> {
    if (root.timer) clearTimeout(root.timer)
    root.timer = null
    root.pending.clear()
    await root.watcher.close()
  }
}
