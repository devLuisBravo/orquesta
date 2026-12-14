import { describe, expect, it } from 'vitest'
import { makeSky } from './sky'

describe('makeSky', () => {
  it('es determinista', () => {
    expect(makeSky()).toEqual(makeSky())
  })
  it('figuras de 4 a 8 estrellas (7 y una rama) con un tramo por unión', () => {
    const sky = makeSky()
    expect(sky.figures).toHaveLength(7)
    for (const f of sky.figures) {
      expect(f.stars.length).toBeGreaterThanOrEqual(4)
      expect(f.stars.length).toBeLessThanOrEqual(8)
      expect(f.segments).toHaveLength(f.stars.length - 1)
      expect(f.stars.some((s) => s.halo)).toBe(true)
    }
  })
  it('campo con varias magnitudes', () => {
    const radii = makeSky().field.map((s) => s.r)
    expect(Math.min(...radii)).toBeLessThan(0.8)
    expect(Math.max(...radii)).toBeGreaterThan(1.2)
  })
})
