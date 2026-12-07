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
    expect(buffer.snapshot()).toEqual({ data: '', seq: 0 })
    expect(buffer.append('ab')).toBe(1)
    expect(buffer.append('cd')).toBe(2)
    expect(buffer.seq).toBe(2)
    expect(buffer.snapshot()).toEqual({ data: 'abcd', seq: 2 })
  })

  it('since: solo lo que va después de afterSeq, sin huecos ni duplicados', () => {
    const buffer = filled(100, ['a', 'b', 'c', 'd'])
    expect(buffer.since(0)).toEqual({ data: 'abcd', seq: 4, reset: false })
    expect(buffer.since(2)).toEqual({ data: 'cd', seq: 4, reset: false })
    expect(buffer.since(3)).toEqual({ data: 'd', seq: 4, reset: false })
    expect(buffer.since(4)).toEqual({ data: '', seq: 4, reset: false })
    expect(new ReplayBuffer(10).since(0)).toEqual({ data: '', seq: 0, reset: false })
  })

  it('since: si lo que falta ya salió del buffer, el buffer entero con reset', () => {
    // Tope 6: tras 'aaa','bbb','ccc' quedan 'bbb','ccc' (seq 2 y 3) enteros.
    const buffer = filled(6, ['aaa', 'bbb', 'ccc'])
    expect(buffer.snapshot()).toEqual({ data: 'bbbccc', seq: 3 })
    expect(buffer.since(1)).toEqual({ data: 'bbbccc', seq: 3, reset: false })
    expect(buffer.since(0)).toEqual({ data: 'bbbccc', seq: 3, reset: true })
  })

  it('since: un primer trozo recortado ya no cuenta como entero', () => {
    // Tope 5: 'aaa','bbb' → 'aabbb' (el trozo 1 recortado).
    const buffer = filled(5, ['aaa', 'bbb'])
    expect(buffer.snapshot()).toEqual({ data: 'aabbb', seq: 2 })
    expect(buffer.since(0)).toEqual({ data: 'aabbb', seq: 2, reset: true })
    expect(buffer.since(1)).toEqual({ data: 'bbb', seq: 2, reset: false })
    // Una salida más grande que el tope se queda con su final.
    buffer.append('0123456789')
    expect(buffer.snapshot()).toEqual({ data: '56789', seq: 3 })
    expect(buffer.since(2)).toEqual({ data: '56789', seq: 3, reset: true })
    // Una salida justo del tamaño del tope está entera.
    const exact = filled(5, ['xx', '01234'])
    expect(exact.since(1)).toEqual({ data: '01234', seq: 2, reset: false })
  })

  it('since: un afterSeq mayor que el actual (el seq volvió atrás) o no válido da el buffer entero', () => {
    const buffer = filled(100, ['a', 'b'])
    expect(buffer.since(7)).toEqual({ data: 'ab', seq: 2, reset: true })
    expect(buffer.since(-1)).toEqual({ data: 'ab', seq: 2, reset: true })
    expect(buffer.since(1.5)).toEqual({ data: 'ab', seq: 2, reset: true })
  })
})
