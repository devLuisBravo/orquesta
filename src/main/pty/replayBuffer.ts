// Buffer de repetición de una terminal (agente o proceso auxiliar): los últimos `maxChars` caracteres de la salida,
// en trozos con su `seq`. Cada trozo es una salida agrupada (un evento `*Data`), así que los `seq` de los trozos son
// consecutivos y el último es el `seq` actual. Sirve para pintar la terminal al abrirla (`snapshot`) y para que un
// visor que se reconecta reciba solo lo que le falta (`since`).
//
// Cada buffer tiene un `epoch` aleatorio: el mismo id de agente o proceso puede tener después un buffer nuevo (se
// quitó y se reanudó, o el anfitrión se reinició) con el `seq` otra vez desde 1. Sin el `epoch`, un `afterSeq` viejo
// podría caer dentro del `seq` del buffer nuevo y pasar por continuación lo que no lo es.

import { randomUUID } from 'node:crypto'
import type { AgentBufferSnapshot, BufferDelta } from '@shared/types'

/**
 * Varias salidas seguidas en un solo string (hasta `MERGE_MAX_CHARS`): la salida de `seq0 + i` termina en `ends[i]`.
 * Así no hay un objeto por salida (con lotes de ~30 ms, miles en un buffer lleno) y recortar el principio no mueve el
 * array entero.
 */
interface Chunk {
  seq0: number
  ends: number[]
  data: string
}

/** Tamaño hasta el que se juntan salidas en un mismo trozo. */
export const MERGE_MAX_CHARS = 16 * 1024

/** Un string hecho a base de `+=` es un árbol de trozos: lo aplana (V8 lo hace en su sitio) al cerrar el trozo. */
function flatten(data: string): string {
  // eslint-disable-next-line @typescript-eslint/no-unused-expressions
  ;(data as unknown as number) | 0
  return data
}

export class ReplayBuffer {
  private chunks: Chunk[] = []
  /** Índice del primer trozo vivo (los de antes ya salieron del buffer; se compactan de vez en cuando). */
  private head = 0
  /** Caracteres ya recortados del principio del primer trozo vivo. */
  private headOffset = 0
  private chars = 0
  /** ¿Se recortó el principio de la primera salida que queda? Entonces esa salida ya no está entera. */
  private headTrimmed = false
  private lastSeq = 0

  /** Identifica este buffer (no su contenido): cambia si el id se vuelve a crear. Inyectable para los tests. */
  readonly epoch: string

  constructor(
    private readonly maxChars: number,
    epoch: string = randomUUID(),
    /** Solo tests: hasta cuánto se juntan salidas en un trozo. */
    private readonly mergeMaxChars: number = MERGE_MAX_CHARS
  ) {
    this.epoch = epoch
  }

  /** `seq` del último trozo (0 si no hay salida). */
  get seq(): number {
    return this.lastSeq
  }

  /** Añade una salida agrupada y devuelve su `seq` (el anterior más uno). */
  append(data: string): number {
    this.lastSeq += 1
    const seq = this.lastSeq
    const max = this.maxChars
    if (data.length >= max) {
      const kept = data.slice(data.length - max)
      this.chunks = [{ seq0: seq, ends: [kept.length], data: kept }]
      this.head = 0
      this.headOffset = 0
      this.chars = max
      this.headTrimmed = data.length > max
      return seq
    }
    const last = this.chunks.length > this.head ? (this.chunks[this.chunks.length - 1] as Chunk) : null
    if (last && last.data.length + data.length <= this.mergeMaxChars) {
      last.data += data
      last.ends.push(last.data.length)
    } else {
      if (last) last.data = flatten(last.data)
      this.chunks.push({ seq0: seq, ends: [data.length], data })
    }
    this.chars += data.length
    this.trim()
    return seq
  }

  /** Quita del principio lo que pase del tope. */
  private trim(): void {
    const max = this.maxChars
    while (this.chars > max && this.head < this.chunks.length) {
      const first = this.chunks[this.head] as Chunk
      const live = first.data.length - this.headOffset
      const excess = this.chars - max
      if (live <= excess) {
        this.chunks[this.head] = undefined as unknown as Chunk
        this.head += 1
        this.headOffset = 0
        this.chars -= live
        this.headTrimmed = false
      } else {
        this.headOffset += excess
        this.chars -= excess
        // Recortado si el corte no cae justo al final de una salida.
        this.headTrimmed = !first.ends.includes(this.headOffset)
      }
    }
    if (this.head > 32 && this.head * 2 > this.chunks.length) {
      this.chunks = this.chunks.slice(this.head)
      this.head = 0
    }
  }

  /** Primera salida que queda (entera o recortada); null sin salida. */
  private firstLiveSeq(): number | null {
    const first = this.chunks[this.head]
    if (!first) return null
    const i = first.ends.findIndex((end) => end > this.headOffset)
    return i === -1 ? null : first.seq0 + i
  }

  /** Todo el buffer. */
  snapshot(): AgentBufferSnapshot & { epoch: string } {
    return { data: this.dataFrom(this.head, this.headOffset), seq: this.lastSeq, epoch: this.epoch }
  }

  /** Lo que hay desde el trozo `index` (desde `offset` en ese trozo) hasta el final. */
  private dataFrom(index: number, offset: number): string {
    const parts: string[] = []
    for (let i = index; i < this.chunks.length; i++) {
      const chunk = this.chunks[i] as Chunk
      parts.push(i === index && offset > 0 ? chunk.data.slice(offset) : chunk.data)
    }
    return parts.join('')
  }

  /**
   * Lo que va después de `afterSeq`. Si ya no está entero en el buffer (es más viejo que lo que queda) o
   * `afterSeq` no cuadra (mayor que el `seq` actual: el `seq` volvió atrás), el buffer entero con `reset`.
   * Si llega un `epoch` y no es el de este buffer, el `afterSeq` es de otro buffer: también el entero con `reset`.
   * Sin `epoch` no se puede comprobar y se confía en el `seq`.
   */
  since(afterSeq: number, epoch?: string): BufferDelta {
    if (epoch !== undefined && epoch !== this.epoch) return this.full()
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || afterSeq > this.lastSeq) return this.full()
    if (afterSeq === this.lastSeq) return { data: '', seq: this.lastSeq, epoch: this.epoch, reset: false }
    const firstSeq = this.firstLiveSeq()
    if (firstSeq === null) return this.full()
    const next = afterSeq + 1
    const complete = next > firstSeq || (next === firstSeq && !this.headTrimmed)
    if (!complete) return this.full()
    // El trozo que contiene `next`, buscando desde el final (lo normal es que falte poco).
    let index = this.chunks.length - 1
    while (index > this.head && (this.chunks[index] as Chunk).seq0 > next) index -= 1
    const chunk = this.chunks[index] as Chunk
    const i = next - chunk.seq0
    const start = i === 0 ? 0 : (chunk.ends[i - 1] as number)
    const offset = index === this.head ? Math.max(start, this.headOffset) : start
    return { data: this.dataFrom(index, offset), seq: this.lastSeq, epoch: this.epoch, reset: false }
  }

  private full(): BufferDelta {
    return { ...this.snapshot(), reset: true }
  }
}
