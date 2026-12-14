// Procesos auxiliares en PTY (servidores de desarrollo y tareas de la bienvenida): salida agrupada
// con `seq` creciente, buffer de repetición y escritura/redimensión desde su terminal.
// El buffer y el `seq` de un id se conservan entre arranques (el renderer descarta por `seq`).

import type { BufferDelta, ProcBufferSnapshot, ProcDataEvent, PtySize, TerminalSizeEvent } from '@shared/types'
import type { PtyFactory, PtyProcess } from '../pty/ptyFactory'
import { batchDelay, OUTPUT_BATCH_MS, OUTPUT_QUIET_BATCH_MS } from '../pty/outputBatch'
import { ReplayBuffer } from '../pty/replayBuffer'

export interface ProcRunnerOptions {
  /** Como en los agentes (`pty/outputBatch.ts`). */
  batchMs: number
  quietBatchMs: number
  /** Los registros de un servidor no se repintan: se guarda más historia que en un agente. */
  bufferMaxChars: number
}

export const DEFAULT_PROC_OPTIONS: ProcRunnerOptions = {
  batchMs: OUTPUT_BATCH_MS,
  quietBatchMs: OUTPUT_QUIET_BATCH_MS,
  bufferMaxChars: 2 * 1024 * 1024
}

export interface ProcRunnerDeps {
  ptyFactory: PtyFactory
  emitData(event: ProcDataEvent): void
  /** Como `AgentManagerDeps.emitSize`: al arrancar y en cada `resize` aplicado, tras emitir lo pendiente. */
  emitSize?(event: TerminalSizeEvent): void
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
  /** Tamaño del PTY: el del arranque y después el del último `resize` aplicado. */
  size: PtySize | null
  handlers: ProcHandlers | null
  /** Salida ya emitida (con su `seq`). */
  buffer: ReplayBuffer
  pending: string
  batchTimer: NodeJS.Timeout | null
  lastFlushAt: number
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
        size: null,
        handlers: null,
        buffer: new ReplayBuffer(this.opts.bufferMaxChars),
        pending: '',
        batchTimer: null,
        lastFlushAt: Number.NEGATIVE_INFINITY,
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
    entry.size = { cols: spawn.cols, rows: spawn.rows }
    entry.handlers = handlers
    this.deps.emitSize?.({ id, cols: spawn.cols, rows: spawn.rows })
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
    const e = this.procs.get(id)
    const pty = e?.pty
    if (!e || !pty) return
    // Lo pendiente se dibujó con el tamaño anterior: sale antes que el aviso del nuevo.
    this.flush(id, e)
    try {
      pty.resize(cols, rows)
    } catch (error) {
      console.warn(`[procs] resize falló para ${id}:`, error)
      return
    }
    e.size = { cols, rows }
    this.deps.emitSize?.({ id, cols, rows })
  }

  /** Tamaño del PTY de un proceso en marcha; null si no lo está. */
  size(id: string): PtySize | null {
    const e = this.procs.get(id)
    return e?.pty && e.size ? { ...e.size } : null
  }

  /**
   * Buffer de repetición (vacío si el id no ha arrancado nunca). Antes se emite lo pendiente.
   * Con la forma de un solo argumento, lo de siempre (`data` y `seq`, para el renderer). Con dos o tres, un
   * `BufferDelta` para las suscripciones: solo lo que va después de `afterSeq`, o el buffer entero con `reset` si
   * `afterSeq` es undefined, ya no está entero o el `epoch` (si llega) no es el de este buffer.
   */
  getBuffer(id: string): ProcBufferSnapshot
  getBuffer(id: string, afterSeq: number | undefined, epoch?: string): BufferDelta
  getBuffer(id: string, afterSeq?: number, epoch?: string): ProcBufferSnapshot | BufferDelta {
    const withDelta = arguments.length > 1
    const e = this.procs.get(id)
    if (!e) return withDelta ? { data: '', seq: 0, epoch: '', reset: afterSeq !== 0 } : { data: '', seq: 0 }
    this.flush(id, e)
    if (!withDelta) {
      const { data, seq } = e.buffer.snapshot()
      return { data, seq }
    }
    return afterSeq === undefined ? { ...e.buffer.snapshot(), reset: true } : e.buffer.since(afterSeq, epoch)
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
    if (!e.batchTimer) {
      const wait = batchDelay(e.lastFlushAt, Date.now(), this.opts.batchMs, this.opts.quietBatchMs)
      e.batchTimer = setTimeout(() => this.flush(id, e), wait)
    }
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
    e.lastFlushAt = Date.now()
    const seq = e.buffer.append(data)
    this.deps.emitData({ id, data, seq })
  }
}
