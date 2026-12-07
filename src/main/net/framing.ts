// Marcos del protocolo de máquinas sobre un flujo de bytes (`node:net`: pipe, socket unix o TCP).
//
// Cada marco: 4 bytes big-endian + el mensaje en JSON UTF-8. El bit alto de la cabecera dice si el JSON va
// comprimido con zlib; los otros 31 son la longitud de lo que sigue. Solo se comprime en TCP y a partir de 16 KB
// (en local no compensa). El límite de tamaño se aplica al JSON sin comprimir y al marco tal como llega: uno más
// grande, un JSON roto o una compresión rota son un error, y quien lee cierra la conexión.

import { deflateSync, inflateSync } from 'node:zlib'

export const FRAME_HEADER_BYTES = 4
const COMPRESSED_FLAG = 0x80000000
const LENGTH_MASK = 0x7fffffff

/** Visor → anfitrión: peticiones y lo que se escribe en las terminales. */
export const CLIENT_FRAME_MAX_BYTES = 1024 * 1024
/** Anfitrión → visor: cabe la foto de una terminal (2 M caracteres, con los escapes de JSON). */
export const HOST_FRAME_MAX_BYTES = 16 * 1024 * 1024
/** A partir de aquí se comprime (si la conexión comprime). */
export const COMPRESS_THRESHOLD_BYTES = 16 * 1024

export type FrameErrorCode = 'too-large' | 'bad-json' | 'bad-compression'

export class FrameError extends Error {
  constructor(
    readonly code: FrameErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'FrameError'
  }
}

export interface FrameEncodeOptions {
  /** Tamaño máximo del JSON (sin comprimir) en bytes. */
  maxBytes: number
  /** Comprimir los marcos grandes (solo TCP). */
  compress?: boolean
  compressThreshold?: number
}

/** Un mensaje → un marco listo para `socket.write`. Lanza `FrameError('too-large')` si no cabe. */
export function encodeFrame(message: unknown, options: FrameEncodeOptions): Buffer {
  const text = JSON.stringify(message)
  if (typeof text !== 'string') throw new TypeError('El mensaje no se puede pasar a JSON')
  const json = Buffer.from(text, 'utf8')
  if (json.length > options.maxBytes) {
    throw new FrameError('too-large', `Mensaje demasiado grande (${json.length} bytes; máximo ${options.maxBytes})`)
  }
  const threshold = options.compressThreshold ?? COMPRESS_THRESHOLD_BYTES
  const deflated = options.compress && json.length > threshold ? deflateSync(json) : null
  // Si comprimido no gana, va tal cual.
  const compressed = deflated !== null && deflated.length < json.length
  const payload = compressed ? deflated : json
  const frame = Buffer.allocUnsafe(FRAME_HEADER_BYTES + payload.length)
  frame.writeUInt32BE((compressed ? COMPRESSED_FLAG : 0) + payload.length, 0)
  payload.copy(frame, FRAME_HEADER_BYTES)
  return frame
}

export interface FrameDecoderOptions {
  /** Tamaño máximo de un marco y de su JSON descomprimido, en bytes. */
  maxBytes: number
}

/**
 * Decodificador en streaming: los datos llegan en trozos de cualquier tamaño (un marco partido en varios o varios
 * marcos en uno). Tras un error, cualquier `push` vuelve a lanzar: la conexión ya no tiene arreglo.
 */
export class FrameDecoder {
  private chunks: Buffer[] = []
  private buffered = 0
  private next: { length: number; compressed: boolean } | null = null
  private failed: FrameError | null = null

  constructor(private readonly options: FrameDecoderOptions) {}

  /** Bytes recibidos que aún no forman un marco completo. */
  get pendingBytes(): number {
    return this.buffered
  }

  /**
   * Añade lo recibido y entrega cada mensaje completo, en orden. Los anteriores a un error ya se entregaron.
   * Lanza `FrameError` si un marco no vale.
   */
  push(chunk: Buffer, onMessage: (message: unknown) => void): void {
    if (this.failed) throw this.failed
    if (chunk.length > 0) {
      this.chunks.push(chunk)
      this.buffered += chunk.length
    }
    try {
      for (;;) {
        if (!this.next) {
          if (this.buffered < FRAME_HEADER_BYTES) return
          const raw = this.take(FRAME_HEADER_BYTES).readUInt32BE(0)
          const length = raw & LENGTH_MASK
          // Se comprueba con la cabecera, sin esperar a que llegue el resto.
          if (length > this.options.maxBytes) {
            throw new FrameError('too-large', `Marco demasiado grande (${length} bytes; máximo ${this.options.maxBytes})`)
          }
          this.next = { length, compressed: (raw & COMPRESSED_FLAG) !== 0 }
        }
        if (this.buffered < this.next.length) return
        const { length, compressed } = this.next
        this.next = null
        onMessage(this.parse(this.take(length), compressed))
      }
    } catch (error) {
      if (error instanceof FrameError) this.fail(error)
      throw error
    }
  }

  private fail(error: FrameError): void {
    this.failed = error
    this.chunks = []
    this.buffered = 0
    this.next = null
  }

  private parse(payload: Buffer, compressed: boolean): unknown {
    let json = payload
    if (compressed) {
      try {
        // `maxOutputLength`: un marco pequeño no puede convertirse en uno enorme al descomprimir.
        json = inflateSync(payload, { maxOutputLength: this.options.maxBytes })
      } catch (error) {
        const tooLarge = (error as NodeJS.ErrnoException | null)?.code === 'ERR_BUFFER_TOO_LARGE'
        throw tooLarge
          ? new FrameError('too-large', `Marco demasiado grande al descomprimir (máximo ${this.options.maxBytes} bytes)`)
          : new FrameError('bad-compression', 'Marco comprimido no válido')
      }
    }
    try {
      return JSON.parse(json.toString('utf8')) as unknown
    } catch {
      throw new FrameError('bad-json', 'Marco con JSON no válido')
    }
  }

  /** Saca los primeros `n` bytes de lo recibido (n ≤ `buffered`). */
  private take(n: number): Buffer {
    if (n === 0) return Buffer.alloc(0)
    const first = this.chunks[0] as Buffer
    if (first.length >= n) {
      if (first.length === n) this.chunks.shift()
      else this.chunks[0] = first.subarray(n)
      this.buffered -= n
      return first.subarray(0, n)
    }
    const out = Buffer.allocUnsafe(n)
    let offset = 0
    while (offset < n) {
      const chunk = this.chunks[0] as Buffer
      const need = n - offset
      if (chunk.length <= need) {
        chunk.copy(out, offset)
        offset += chunk.length
        this.chunks.shift()
      } else {
        chunk.copy(out, offset, 0, need)
        this.chunks[0] = chunk.subarray(need)
        offset += need
      }
    }
    this.buffered -= n
    return out
  }
}
