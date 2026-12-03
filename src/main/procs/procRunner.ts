// Procesos auxiliares en PTY (servidores de desarrollo y tareas de la bienvenida): salida agrupada
// con `seq` creciente, buffer de repetición y escritura/redimensión desde su terminal.
// El buffer y el `seq` de un id se conservan entre arranques (el renderer descarta por `seq`).

import type { ProcBufferSnapshot, ProcDataEvent } from '@shared/types'
import type { PtyFactory, PtyProcess } from '../pty/ptyFactory'

export interface ProcRunnerOptions {
  batchMs: number
  bufferMaxChars: number
}

export const DEFAULT_PROC_OPTIONS: ProcRunnerOptions = { batchMs: 10, bufferMaxChars: 2 * 1024 * 1024 }

export interface ProcRunnerDeps {
  ptyFactory: PtyFactory
  emitData(event: ProcDataEvent): void
  options?: Partial<ProcRunnerOptions>
}

export interface ProcSpawn {
  file: string
  /** En Windows, una línea ya entrecomillada (string) para que node-pty no la toque. */
  args: string[] | string
  cwd: string
  env: Record<string, string>
  cols: number
  rows: number
}

export interface ProcHandlers {
  /** Salida en bruto, tal como llega (antes de agrupar). */
  onData?(data: string): void
  onExit(exitCode: number | null): void
}

interface ProcEntry {
  pty: PtyProcess | null
  handlers: ProcHandlers | null
  chunks: string[]
  bufferChars: number
  seq: number
  pending: string
  batchTimer: NodeJS.Timeout | null
  exited: Promise<void>
  resolveExited: () => void
}

export class ProcRunner {
  private readonly procs = new Map<string, ProcEntry>()
  private readonly opts: ProcRunnerOptions

  constructor(private readonly deps: ProcRunnerDeps) {
    this.opts = { ...DEFAULT_PROC_OPTIONS, ...deps.options }
  }

  /** Lanza el proceso `id`. Lanza si ya está en marcha o si el PTY no arranca. */
  start(id: string, spawn: ProcSpawn, handlers: ProcHandlers): PtyProcess {
    let e = this.procs.get(id)
    if (e?.pty) throw new Error('Ese proceso ya está en marcha.')
    if (!e) {
      e = {
        pty: null,
        handlers: null,
        chunks: [],
        bufferChars: 0,
        seq: 0,
        pending: '',
        batchTimer: null,
        exited: Promise.resolve(),
        resolveExited: () => undefined
      }
      this.procs.set(id, e)
    }
    const pty = this.deps.ptyFactory(spawn)
    const entry = e
    let resolveExited: () => void = () => undefined
    entry.exited = new Promise<void>((r) => (resolveExited = r))
    entry.resolveExited = resolveExited
    entry.pty = pty
    entry.handlers = handlers
    pty.onData((data) => this.onData(id, entry, pty, data))
    pty.onExit(({ exitCode }) => this.onExit(id, entry, pty, exitCode))
    return pty
  }

  isRunning(id: string): boolean {
    return !!this.procs.get(id)?.pty
  }

  pid(id: string): number | null {
    return this.procs.get(id)?.pty?.pid ?? null
  }

  write(id: string, data: string): void {
    this.procs.get(id)?.pty?.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const pty = this.procs.get(id)?.pty
    if (!pty) return
    try {
      pty.resize(cols, rows)
    } catch (error) {
      console.warn(`[procs] resize falló para ${id}:`, error)
    }
  }

  /** Buffer de repetición (vacío si el id no ha arrancado nunca). Antes se emite lo pendiente. */
  getBuffer(id: string): ProcBufferSnapshot {
    const e = this.procs.get(id)
    if (!e) return { data: '', seq: 0 }
    this.flush(id, e)
    return { data: e.chunks.join(''), seq: e.seq }
  }

  /** `pty.kill()` si sigue vivo. */
  kill(id: string): void {
    const pty = this.procs.get(id)?.pty
    if (!pty) return
    try {
      pty.kill()
    } catch (error) {
      console.warn(`[procs] pty.kill() falló para ${id}:`, error)
    }
  }

  /** true si el proceso ha terminado (o no estaba en marcha) antes de `ms`. */
  async waitExit(id: string, ms: number): Promise<boolean> {
    const e = this.procs.get(id)
    if (!e?.pty) return true
    let timer: NodeJS.Timeout | null = null
    const timeout = new Promise<false>((r) => {
      timer = setTimeout(() => r(false), ms)
    })
    const result = await Promise.race([e.exited.then(() => true as const), timeout])
    if (timer) clearTimeout(timer)
    return result
  }

  /**
   * Da por terminado un proceso que no emitió `exit` (tras `pty.kill()`): se deja de escuchar
   * y se avisa a su dueño con código desconocido.
   */
  abandon(id: string): void {
    const e = this.procs.get(id)
    if (e?.pty) this.onExit(id, e, e.pty, null)
  }

  /** Suelta el buffer de un proceso que ya no está en marcha. */
  forget(id: string): void {
    const e = this.procs.get(id)
    if (!e || e.pty) return
    if (e.batchTimer) clearTimeout(e.batchTimer)
    this.procs.delete(id)
  }

  private onData(id: string, e: ProcEntry, pty: PtyProcess, data: string): void {
    if (e.pty !== pty) return
    try {
      e.handlers?.onData?.(data)
    } catch (error) {
      console.error('[procs] Error al procesar la salida:', error)
    }
    e.pending += data
    if (!e.batchTimer) e.batchTimer = setTimeout(() => this.flush(id, e), this.opts.batchMs)
  }

  private onExit(id: string, e: ProcEntry, pty: PtyProcess, exitCode: number | null): void {
    if (e.pty !== pty) return
    this.flush(id, e)
    e.pty = null
    const handlers = e.handlers
    e.handlers = null
    try {
      handlers?.onExit(exitCode)
    } catch (error) {
      console.error('[procs] Error al procesar la salida del proceso:', error)
    }
    e.resolveExited()
  }

  private flush(id: string, e: ProcEntry): void {
    if (e.batchTimer) {
      clearTimeout(e.batchTimer)
      e.batchTimer = null
    }
    if (e.pending === '') return
    const data = e.pending
    e.pending = ''
    e.seq += 1
    this.appendBuffer(e, data)
    this.deps.emitData({ id, data, seq: e.seq })
  }

  private appendBuffer(e: ProcEntry, data: string): void {
    const max = this.opts.bufferMaxChars
    if (data.length >= max) {
      e.chunks = [data.slice(data.length - max)]
      e.bufferChars = max
      return
    }
    e.chunks.push(data)
    e.bufferChars += data.length
    while (e.bufferChars > max && e.chunks.length > 0) {
      const first = e.chunks[0] as string
      const excess = e.bufferChars - max
      if (first.length <= excess) {
        e.chunks.shift()
        e.bufferChars -= first.length
      } else {
        e.chunks[0] = first.slice(excess)
        e.bufferChars -= excess
      }
    }
  }
}
