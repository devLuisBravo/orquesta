import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  CLIENT_FRAME_MAX_BYTES,
  COMPRESS_THRESHOLD_BYTES,
  encodeFrame,
  FRAME_HEADER_BYTES,
  FrameDecoder,
  FrameError,
  HOST_FRAME_MAX_BYTES
} from './framing'

const MAX = 1024

function decodeAll(decoder: FrameDecoder, chunks: Buffer[]): unknown[] {
  const out: unknown[] = []
  for (const c of chunks) decoder.push(c, (m) => out.push(m))
  return out
}

function rawFrame(payload: Buffer, compressed = false): Buffer {
  const header = Buffer.alloc(FRAME_HEADER_BYTES)
  header.writeUInt32BE((compressed ? 0x80000000 : 0) + payload.length, 0)
  return Buffer.concat([header, payload])
}

describe('framing', () => {
  it('ida y vuelta de varios mensajes con texto no ASCII y escapes de terminal', () => {
    const messages = [{ t: 'ping' }, { t: 'ev', ch: 'agent:data', p: { data: 'ñandú \x1b[31m→ 🎻', seq: 1 } }, [1, 2, 3]]
    const bytes = Buffer.concat(messages.map((m) => encodeFrame(m, { maxBytes: MAX })))
    expect(decodeAll(new FrameDecoder({ maxBytes: MAX }), [bytes])).toEqual(messages)
  })

  it('tolera marcos partidos en trozos de cualquier tamaño, incluida la cabecera', () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({ t: 'inv', id: i, ch: 'spaces:list', args: ['x'.repeat(i * 7)] }))
    const bytes = Buffer.concat(messages.map((m) => encodeFrame(m, { maxBytes: MAX })))
    for (const size of [1, 2, 3, 5, 13, 64, bytes.length]) {
      const chunks: Buffer[] = []
      for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.subarray(i, i + size))
      const decoder = new FrameDecoder({ maxBytes: MAX })
      expect(decodeAll(decoder, chunks)).toEqual(messages)
      expect(decoder.pendingBytes).toBe(0)
    }
  })

  it('un mensaje que no cabe no se codifica', () => {
    expect(() => encodeFrame({ data: 'x'.repeat(MAX) }, { maxBytes: MAX })).toThrow(FrameError)
    expect(() => encodeFrame(undefined, { maxBytes: MAX })).toThrow(TypeError)
    expect(CLIENT_FRAME_MAX_BYTES).toBe(1024 * 1024)
    expect(HOST_FRAME_MAX_BYTES).toBe(16 * 1024 * 1024)
  })

  it('un marco demasiado grande falla con la cabecera, sin esperar al resto, y el decodificador queda roto', () => {
    const decoder = new FrameDecoder({ maxBytes: MAX })
    const header = Buffer.alloc(FRAME_HEADER_BYTES)
    header.writeUInt32BE(MAX + 1, 0)
    const ok = encodeFrame({ t: 'ping' }, { maxBytes: MAX })
    const out: unknown[] = []
    // El mensaje bueno de antes se entrega; luego, el error.
    expect(() => decoder.push(Buffer.concat([ok, header]), (m) => out.push(m))).toThrow(
      expect.objectContaining({ code: 'too-large' })
    )
    expect(out).toEqual([{ t: 'ping' }])
    expect(() => decoder.push(ok, (m) => out.push(m))).toThrow(FrameError)
    expect(out).toHaveLength(1)
  })

  it('JSON roto o vacío cierra', () => {
    const broken = new FrameDecoder({ maxBytes: MAX })
    expect(() => decodeAll(broken, [rawFrame(Buffer.from('{"t":"pi', 'utf8'))])).toThrow(
      expect.objectContaining({ code: 'bad-json' })
    )
    const empty = new FrameDecoder({ maxBytes: MAX })
    expect(() => decodeAll(empty, [rawFrame(Buffer.alloc(0))])).toThrow(expect.objectContaining({ code: 'bad-json' }))
  })

  it('compresión: solo si se pide y a partir del umbral; se descomprime al leer', () => {
    const big = { t: 'ev', ch: 'agent:data', p: { data: 'abc'.repeat(COMPRESS_THRESHOLD_BYTES) } }
    const max = HOST_FRAME_MAX_BYTES
    const plain = encodeFrame(big, { maxBytes: max })
    const compressed = encodeFrame(big, { maxBytes: max, compress: true })
    expect(plain.readUInt32BE(0) & 0x80000000).toBe(0)
    expect(compressed.readUInt32BE(0) & 0x80000000).not.toBe(0)
    expect(compressed.length).toBeLessThan(plain.length / 10)
    // Pequeño: va sin comprimir aunque la conexión comprima.
    const small = encodeFrame({ t: 'ping' }, { maxBytes: max, compress: true })
    expect(small.readUInt32BE(0) & 0x80000000).toBe(0)
    expect(decodeAll(new FrameDecoder({ maxBytes: max }), [compressed, small])).toEqual([big, { t: 'ping' }])
  })

  it('un marco comprimido que al descomprimirse pasa del límite, o que no es zlib, cierra', () => {
    const bomb = deflateSync(Buffer.from(JSON.stringify({ data: 'a'.repeat(MAX * 10) }), 'utf8'))
    expect(bomb.length).toBeLessThan(MAX)
    expect(() => decodeAll(new FrameDecoder({ maxBytes: MAX }), [rawFrame(bomb, true)])).toThrow(
      expect.objectContaining({ code: 'too-large' })
    )
    expect(() => decodeAll(new FrameDecoder({ maxBytes: MAX }), [rawFrame(Buffer.from('no es zlib'), true)])).toThrow(
      expect.objectContaining({ code: 'bad-compression' })
    )
  })
})
