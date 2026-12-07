// Esc en la terminal sin petición retenida: Claude Code para el turno sin mandar ningún hook (`Stop` no corre si
// se para por una interrupción del usuario, https://code.claude.com/docs/en/hooks.md#stop). Lo único que queda es
// la entrada que escribe en el transcript: un mensaje de usuario «[Request interrupted by user]» (o «… for tool
// use»). Mientras el agente principal trabaja se lee cada pocos segundos solo lo nuevo de su transcript.

import { promises as fs } from 'node:fs'
import { readNewLines } from '../stats/transcriptUsage'

export const INTERRUPT_POLL_MS = 2000

/** Filtro barato antes de parsear la línea. */
const INTERRUPT_BYTES = Buffer.from('[Request interrupted by user')
/** Texto de la entrada (formato interno de Claude Code, sin documentar), con o sin « for tool use». */
const INTERRUPT_TEXT_RE = /^\[Request interrupted by user[^\]\n]*\]$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isInterruptText = (value: unknown): boolean => typeof value === 'string' && INTERRUPT_TEXT_RE.test(value.trim())

/**
 * Interrupción del usuario en el hilo principal: `type: 'user'`, `message.role: 'user'` y `message.content` con el
 * texto, como string o como bloque `{ type: 'text', text }` (lo que escribe hoy). Devuelve su `timestamp` en ms
 * (null si no vino o no se entiende), o null si la línea no es eso. No cuentan las de subagentes (`isSidechain`)
 * ni las de un mensaje enviado al momento (`interruptedBySendNow`): el trabajo sigue con ese mensaje.
 */
export function parseInterruptLine(line: string): { at: number | null } | null {
  let obj: unknown
  try {
    obj = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(obj) || obj['type'] !== 'user' || obj['isSidechain'] === true || obj['interruptedBySendNow'] === true) {
    return null
  }
  const message = obj['message']
  if (!isRecord(message) || message['role'] !== 'user') return null
  const content = message['content']
  const matches =
    typeof content === 'string'
      ? isInterruptText(content)
      : Array.isArray(content) && content.some((b) => isRecord(b) && b['type'] === 'text' && isInterruptText(b['text']))
  if (!matches) return null
  const at = typeof obj['timestamp'] === 'string' ? Date.parse(obj['timestamp']) : Number.NaN
  return { at: Number.isFinite(at) ? at : null }
}

export interface InterruptWatcherTimers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface InterruptWatcherIo {
  /** Tamaño actual del archivo. */
  size(file: string): Promise<number>
  /** Como `readNewLines`. */
  readLines: typeof readNewLines
}

export interface InterruptWatcherDeps {
  /** Ruta real del transcript si existe y está dentro de los `projects` de la cuenta del agente; si no, null. */
  resolve(path: string): Promise<string | null>
  /** Hay una interrupción del usuario posterior al inicio de la vigilancia y al último trabajo del principal. */
  onInterrupt(): void
  intervalMs?: number
  now?: () => number
  /** Omitido: `setTimeout` con `unref` (no retiene el proceso). */
  timers?: InterruptWatcherTimers
  /** Omitido: el disco. */
  io?: InterruptWatcherIo
}

const REAL_TIMERS: InterruptWatcherTimers = {
  setTimeout(fn, ms) {
    const timer = setTimeout(fn, ms)
    timer.unref()
    return timer
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  }
}

const REAL_IO: InterruptWatcherIo = {
  size: async (file) => (await fs.stat(file)).size,
  readLines: readNewLines
}

/**
 * Vigilancia del transcript principal de un agente. `start`/`stop` la encienden y apagan (idempotentes); sin
 * vigilancia no hay timers. Al encender, la primera lectura solo fija el desplazamiento (la historia de una sesión
 * reanudada no cuenta) y desde ahí se lee solo lo nuevo cada `intervalMs`, sin solapar lecturas.
 */
export class InterruptWatcher {
  private readonly intervalMs: number
  private readonly now: () => number
  private readonly timers: InterruptWatcherTimers
  private readonly io: InterruptWatcherIo
  private active = false
  /** Sube en cada `start`/`stop`: una lectura en curso de otra vigilancia se descarta. */
  private generation = 0
  private timer: unknown = null
  /** Ruta del transcript según los hooks del principal (sin resolver). */
  private transcript: string | null = null
  /** Ruta real ya comprobada de `transcript`. */
  private file: string | null = null
  /** null = sin fijar: la próxima lectura solo lo fija. */
  private offset: number | null = null
  /** Solo cuentan las interrupciones posteriores (inicio de la vigilancia o último trabajo del principal). */
  private notBefore = Number.NEGATIVE_INFINITY
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: InterruptWatcherDeps) {
    this.intervalMs = deps.intervalMs ?? INTERRUPT_POLL_MS
    this.now = deps.now ?? Date.now
    this.timers = deps.timers ?? REAL_TIMERS
    this.io = deps.io ?? REAL_IO
  }

  get isActive(): boolean {
    return this.active
  }

  /** `transcript_path` de un hook del principal. Si cambia (p. ej. tras `/clear`), se vuelve a fijar. */
  setTranscript(path: string): void {
    if (path === this.transcript) return
    this.transcript = path
    this.file = null
    this.offset = null
  }

  /** El principal trabaja (hook): las interrupciones escritas antes ya no cuentan. */
  noteWork(): void {
    this.notBefore = Math.max(this.notBefore, this.now())
  }

  start(): void {
    if (this.active) return
    this.active = true
    this.generation++
    this.offset = null
    this.noteWork()
    this.tick()
  }

  stop(): void {
    if (!this.active) return
    this.active = false
    this.generation++
    this.offset = null
    if (this.timer !== null) this.timers.clearTimeout(this.timer)
    this.timer = null
  }

  /** Una lectura ya, después de las que estén en curso (tests y depuración). No programa la siguiente. */
  poll(): Promise<void> {
    const run = this.queue.then(() => this.readOnce())
    this.queue = run.catch(() => undefined)
    return run
  }

  private tick(): void {
    this.timer = null
    const generation = this.generation
    void this.poll().finally(() => {
      if (!this.active || this.generation !== generation || this.timer !== null) return
      this.timer = this.timers.setTimeout(() => this.tick(), this.intervalMs)
    })
  }

  private async readOnce(): Promise<void> {
    const transcript = this.transcript
    if (!this.active || transcript === null) return
    const generation = this.generation
    const current = (): boolean => this.active && this.generation === generation && this.transcript === transcript
    let found: boolean
    try {
      found = await this.readNew(transcript, current)
    } catch {
      // Borrado, movido o sin permiso: se vuelve a resolver en la siguiente lectura.
      if (current()) this.file = null
      return
    }
    if (!found || !current()) return
    try {
      this.deps.onInterrupt()
    } catch (error) {
      console.error('[interrupts] Error al aplicar una interrupción:', error)
    }
  }

  /** Lee lo nuevo de `transcript`. true si trae una interrupción que cuenta. */
  private async readNew(transcript: string, current: () => boolean): Promise<boolean> {
    const file = this.file ?? (await this.deps.resolve(transcript))
    if (!current()) return false
    if (file === null) {
      // Aún no existe (o no es legible): todo lo que aparezca a partir de ahora es de esta vigilancia.
      this.offset ??= 0
      return false
    }
    this.file = file
    if (this.offset === null) {
      const size = await this.io.size(file)
      if (current()) this.offset = size
      return false
    }
    let found = false
    const next = await this.io.readLines(
      file,
      this.offset,
      (line) => {
        if (!found && line.includes(INTERRUPT_BYTES) && this.isFresh(line)) found = true
      },
      // Si encoge, es otro archivo: se fija al final, sin mirar lo que ya trae.
      (size) => size
    )
    if (!current()) return false
    this.offset = next
    return found
  }

  private isFresh(line: Buffer): boolean {
    const entry = parseInterruptLine(line.toString('utf8'))
    return entry !== null && (entry.at === null || entry.at > this.notBefore)
  }
}
