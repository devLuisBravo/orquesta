import { describe, expect, it } from 'vitest'
import { LimitShare } from './limitShare'

const R1 = 1_800_000_000
const R2 = R1 + 5 * 3600
const w = (usedPercentage: number, resetsAt = R1) => ({ usedPercentage, resetsAt })

describe('LimitShare', () => {
  it('primera lectura: solo fija la base, sin atribuir nada (ni el coste previo)', () => {
    const s = new LimitShare()
    s.observeCost('a', 1)
    expect(s.observeFiveHour(w(30))).toEqual([])
    expect(s.share('a')).toBeNull()
    // La siguiente subida no arrastra el coste anterior a la base.
    s.observeCost('b', 0.5)
    expect(s.observeFiveHour(w(32))).toEqual(['b'])
    expect(s.share('a')).toBeNull()
    expect(s.share('b')).toBe(2)
  })

  it('reparto proporcional al coste pendiente y redondeo a 0,1', () => {
    const s = new LimitShare()
    s.observeFiveHour(w(10))
    s.observeCost('a', 0.3)
    s.observeCost('b', 0.1)
    expect(s.observeFiveHour(w(14)).sort()).toEqual(['a', 'b'])
    expect(s.share('a')).toBe(3)
    expect(s.share('b')).toBe(1)
    // Los pending se vaciaron: solo cuenta lo nuevo.
    s.observeCost('a', 0.3)
    s.observeCost('b', 0.2)
    expect(s.observeFiveHour(w(15))).toEqual(['b'])
    expect(s.share('b')).toBe(2)
    s.observeCost('a', 0.4)
    s.observeCost('b', 0.3)
    s.observeFiveHour(w(15.35))
    expect(s.share('a')).toBe(3.2) // 3 + 0,175 → 3,2
  })

  it('Δ ≤ 0: los pending siguen acumulando hasta la próxima subida', () => {
    const s = new LimitShare()
    s.observeFiveHour(w(10))
    s.observeCost('a', 0.1)
    expect(s.observeFiveHour(w(10))).toEqual([])
    expect(s.observeFiveHour(w(9))).toEqual([]) // bajada (lectura de otro agente)
    s.observeCost('b', 0.3)
    s.observeFiveHour(w(12))
    expect(s.share('a')).toBe(0.5)
    expect(s.share('b')).toBe(1.5)
  })

  it('subida sin pending: es uso de fuera y no se atribuye, ni después', () => {
    const s = new LimitShare()
    s.observeFiveHour(w(10))
    expect(s.observeFiveHour(w(20))).toEqual([])
    s.observeCost('a', 0.1)
    s.observeFiveHour(w(21))
    expect(s.share('a')).toBe(1) // solo la subida de 20 → 21
  })

  it('ventana nueva: todo a 0 y se reparte lo usado en ella', () => {
    const s = new LimitShare()
    s.observeFiveHour(w(10))
    s.observeCost('a', 1)
    s.observeFiveHour(w(30))
    expect(s.share('a')).toBe(20)
    s.observeCost('b', 0.2)
    expect(s.observeFiveHour(w(4, R2)).sort()).toEqual(['a', 'b'])
    expect(s.share('a')).toBe(0)
    expect(s.share('b')).toBe(4)
    s.observeCost('a', 1.5)
    s.observeFiveHour(w(6, R2))
    expect(s.share('a')).toBe(2)
  })

  it('lectura vieja (resetsAt menor) se ignora; un segundo de diferencia es la misma ventana', () => {
    const s = new LimitShare()
    s.observeFiveHour(w(10, R2))
    s.observeCost('a', 1)
    expect(s.observeFiveHour(w(90, R1))).toEqual([])
    expect(s.share('a')).toBeNull()
    expect(s.observeFiveHour(w(11, R2 + 1))).toEqual(['a'])
    expect(s.share('a')).toBe(1)
    expect(s.observeFiveHour(null)).toEqual([])
  })

  it('coste que baja (sesión nueva tras /clear): cuenta el valor nuevo', () => {
    const s = new LimitShare()
    s.observeFiveHour(w(10))
    s.observeCost('a', 2)
    s.observeCost('b', 1)
    s.observeFiveHour(w(13))
    expect([s.share('a'), s.share('b')]).toEqual([2, 1])
    s.observeCost('a', 0.5) // /clear: vuelve a empezar → +0,5
    s.observeCost('b', 1.5) // +0,5
    s.observeFiveHour(w(14))
    expect([s.share('a'), s.share('b')]).toEqual([2.5, 1.5])
    s.observeCost('a', null)
    s.observeCost('a', Number.NaN)
    s.forget('a')
    expect(s.share('a')).toBeNull()
  })
})
