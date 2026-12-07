// Buffer de repetición de una terminal (agente o proceso auxiliar): los últimos `maxChars` caracteres de la salida,
// en trozos con su `seq`. Cada trozo es una salida agrupada (un evento `*Data`), así que los `seq` de los trozos son
// consecutivos y el último es el `seq` actual. Sirve para pintar la terminal al abrirla (`snapshot`) y para que un
// visor que se reconecta reciba solo lo que le falta (`since`).

import type { AgentBufferSnapshot, BufferDelta } from '@shared/types'

interface Chunk {
  seq: number
  data: string
}

export class ReplayBuffer {
  private chunks: Chunk[] = []
  private chars = 0
  /** ¿Se recortó el principio del primer trozo para respetar el tope? Entonces ese trozo ya no está entero. */
  private headTrimmed = false
  private lastSeq = 0

  constructor(private readonly maxChars: number) {}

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
      this.chunks = [{ seq, data: data.slice(data.length - max) }]
      this.chars = max
      this.headTrimmed = data.length > max
      return seq
    }
    this.chunks.push({ seq, data })
    this.chars += data.length
    while (this.chars > max && this.chunks.length > 0) {
      const first = this.chunks[0] as Chunk
      const excess = this.chars - max
      if (first.data.length <= excess) {
        this.chunks.shift()
        this.chars -= first.data.length
        this.headTrimmed = false
      } else {
        this.chunks[0] = { seq: first.seq, data: first.data.slice(excess) }
        this.chars -= excess
        this.headTrimmed = true
      }
    }
    return seq
  }

  /** Todo el buffer. */
  snapshot(): AgentBufferSnapshot {
    return { data: this.chunks.map((c) => c.data).join(''), seq: this.lastSeq }
  }

  /**
   * Lo que va después de `afterSeq`. Si ya no está entero en el buffer (es más viejo que lo que queda) o
   * `afterSeq` no cuadra (mayor que el `seq` actual: el `seq` volvió atrás), el buffer entero con `reset`.
   */
  since(afterSeq: number): BufferDelta {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || afterSeq > this.lastSeq) return this.full()
    if (afterSeq === this.lastSeq) return { data: '', seq: this.lastSeq, reset: false }
    const first = this.chunks[0]
    if (!first) return this.full()
    const next = afterSeq + 1
    const complete = next > first.seq || (next === first.seq && !this.headTrimmed)
    if (!complete) return this.full()
    const data = this.chunks
      .slice(next - first.seq)
      .map((c) => c.data)
      .join('')
    return { data, seq: this.lastSeq, reset: false }
  }

  private full(): BufferDelta {
    return { ...this.snapshot(), reset: true }
  }
}
