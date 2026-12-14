import { describe, expect, it } from 'vitest'
import { ReplayBuffer } from './replayBuffer'

function filled(max: number, parts: string[]): ReplayBuffer {
  const buffer = new ReplayBuffer(max)
  for (const p of parts) buffer.append(p)
  return buffer
}

describe('ReplayBuffer', () => {
  it('numera cada salida de uno en uno y la foto es todo lo que queda', () => {
    const buffer = new ReplayBuffer(100)
    expect(buffer.snapshot()).toEqual({ data: '', seq: 0, epoch: buffer.epoch })
    expect(buffer.append('ab')).toBe(1)
    expect(buffer.append('cd')).toBe(2)
    expect(buffer.seq).toBe(2)
    expect(buffer.snapshot()).toEqual({ data: 'abcd', seq: 2, epoch: buffer.epoch })
  })

  it('since: solo lo que va después de afterSeq, sin huecos ni duplicados', () => {
    const buffer = filled(100, ['a', 'b', 'c', 'd'])
    expect(buffer.since(0)).toEqual({ data: 'abcd', seq: 4, epoch: expect.any(String), reset: false })
    expect(buffer.since(2)).toEqual({ data: 'cd', seq: 4, epoch: expect.any(String), reset: false })
    expect(buffer.since(3)).toEqual({ data: 'd', seq: 4, epoch: expect.any(String), reset: false })
    expect(buffer.since(4)).toEqual({ data: '', seq: 4, epoch: expect.any(String), reset: false })
    expect(new ReplayBuffer(10).since(0)).toEqual({ data: '', seq: 0, epoch: expect.any(String), reset: false })
  })

  it('since: si lo que falta ya salió del buffer, el buffer entero con reset', () => {
    // Tope 6: tras 'aaa','bbb','ccc' quedan 'bbb','ccc' (seq 2 y 3) enteros.
    const buffer = filled(6, ['aaa', 'bbb', 'ccc'])
    expect(buffer.snapshot()).toEqual({ data: 'bbbccc', seq: 3, epoch: buffer.epoch })
    expect(buffer.since(1)).toEqual({ data: 'bbbccc', seq: 3, epoch: expect.any(String), reset: false })
    expect(buffer.since(0)).toEqual({ data: 'bbbccc', seq: 3, epoch: expect.any(String), reset: true })
  })

  it('since: un primer trozo recortado ya no cuenta como entero', () => {
    // Tope 5: 'aaa','bbb' → 'aabbb' (el trozo 1 recortado).
    const buffer = filled(5, ['aaa', 'bbb'])
    expect(buffer.snapshot()).toEqual({ data: 'aabbb', seq: 2, epoch: buffer.epoch })
    expect(buffer.since(0)).toEqual({ data: 'aabbb', seq: 2, epoch: expect.any(String), reset: true })
    expect(buffer.since(1)).toEqual({ data: 'bbb', seq: 2, epoch: expect.any(String), reset: false })
    // Una salida más grande que el tope se queda con su final.
    buffer.append('0123456789')
    expect(buffer.snapshot()).toEqual({ data: '56789', seq: 3, epoch: buffer.epoch })
    expect(buffer.since(2)).toEqual({ data: '56789', seq: 3, epoch: expect.any(String), reset: true })
    // Una salida justo del tamaño del tope está entera.
    const exact = filled(5, ['xx', '01234'])
    expect(exact.since(1)).toEqual({ data: '01234', seq: 2, epoch: expect.any(String), reset: false })
  })

  it('since: un afterSeq mayor que el actual (el seq volvió atrás) o no válido da el buffer entero', () => {
    const buffer = filled(100, ['a', 'b'])
    expect(buffer.since(7)).toEqual({ data: 'ab', seq: 2, epoch: expect.any(String), reset: true })
    expect(buffer.since(-1)).toEqual({ data: 'ab', seq: 2, epoch: expect.any(String), reset: true })
    expect(buffer.since(1.5)).toEqual({ data: 'ab', seq: 2, epoch: expect.any(String), reset: true })
  })

  it('cada buffer nace con un epoch distinto, o el que se le da', () => {
    expect(new ReplayBuffer(10).epoch).not.toBe(new ReplayBuffer(10).epoch)
    expect(new ReplayBuffer(10, 'fijo').epoch).toBe('fijo')
  })

  it('since con un epoch que no es el suyo: el buffer entero con reset; con el mismo, el delta', () => {
    const buffer = new ReplayBuffer(100, 'actual')
    buffer.append('ab')
    buffer.append('cd')
    expect(buffer.since(1, 'actual')).toEqual({ data: 'cd', seq: 2, epoch: 'actual', reset: false })
    expect(buffer.since(2, 'actual')).toEqual({ data: '', seq: 2, epoch: 'actual', reset: false })
    expect(buffer.since(1, 'otro')).toEqual({ data: 'abcd', seq: 2, epoch: 'actual', reset: true })
    expect(buffer.since(2, 'otro')).toEqual({ data: 'abcd', seq: 2, epoch: 'actual', reset: true })
    // Sin epoch, como antes.
    expect(buffer.since(1)).toEqual({ data: 'cd', seq: 2, epoch: 'actual', reset: false })
  })
})

describe('ReplayBuffer con salidas juntas en trozos', () => {
  /** Lo que debe salir, calculado a lo bruto con todas las salidas. */
  function model(max: number, parts: string[]) {
    const all = parts.join('')
    const data = all.slice(Math.max(0, all.length - max))
    const cut = all.length - data.length
    let start = 0
    /** Primera salida entera que queda (1-based) o, si ninguna, la siguiente a la última. */
    let firstWhole = parts.length + 1
    for (let i = 0; i < parts.length; i++) {
      if (start >= cut) {
        firstWhole = i + 1
        break
      }
      start += (parts[i] as string).length
    }
    const since = (after: number): { data: string; reset: boolean } => {
      if (after === parts.length) return { data: '', reset: false }
      if (after + 1 < firstWhole) return { data, reset: true }
      return { data: parts.slice(after).join(''), reset: false }
    }
    return { data, since }
  }

  it('snapshot y since como sin juntar, con trozos pequeños, recortes en medio y salidas grandes', () => {
    let state = 12345
    const random = (n: number): number => {
      state = (state * 1103515245 + 12345) % 2147483648
      return state % n
    }
    for (const [max, merge] of [
      [50, 8],
      [100, 30],
      [64, 64],
      [200, 1000]
    ] as const) {
      const buffer = new ReplayBuffer(max, 'e', merge)
      const parts: string[] = []
      for (let step = 0; step < 400; step++) {
        const len = random(10) === 0 ? random(3 * max) + 1 : random(12) + 1
        const part = String.fromCharCode(97 + (step % 26)).repeat(len)
        parts.push(part)
        expect(buffer.append(part)).toBe(parts.length)
        const m = model(max, parts)
        expect(buffer.snapshot().data).toBe(m.data)
        for (const after of [0, parts.length - 1, parts.length - 2, parts.length - 5, random(parts.length + 1)]) {
          if (after < 0) continue
          const expected = m.since(after)
          expect(buffer.since(after, 'e')).toEqual({ ...expected, seq: parts.length, epoch: 'e' })
        }
      }
    }
  })
})
