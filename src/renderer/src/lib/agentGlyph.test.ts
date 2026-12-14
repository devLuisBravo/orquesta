import { describe, expect, it } from 'vitest'
import { agentGlyph } from './agentGlyph'

describe('agentGlyph', () => {
  it('es determinista', () => {
    expect(agentGlyph('api-auth')).toEqual(agentGlyph('api-auth'))
  })

  it('4 o 5 puntos distintos de la rejilla 3×3', () => {
    for (const name of ['a', 'api-auth', 'docs-sync', 'Agente 1', 'ñandú']) {
      const { points, dots, path } = agentGlyph(name)
      expect(points.length === 4 || points.length === 5).toBe(true)
      expect(new Set(points).size).toBe(points.length)
      for (const p of points) expect(p >= 0 && p <= 8).toBe(true)
      expect(dots).toHaveLength(points.length)
      expect(path.startsWith(`M${dots[0].x} ${dots[0].y}`)).toBe(true)
    }
  })

  it('distinto para ids distintos', () => {
    const ids = [
      '3f2b8c1e-0000-4000-8000-000000000001',
      '3f2b8c1e-0000-4000-8000-000000000002',
      '9a7d1b2c-1111-4222-8333-444455556666',
      'b1c2d3e4-aaaa-4bbb-8ccc-dddddddddddd',
      'api-auth',
      'docs-sync',
      'Agente 1',
      'Agente 2'
    ]
    const shapes = new Set(ids.map((id) => agentGlyph(id).points.join(',')))
    expect(shapes.size).toBe(ids.length)
  })
})
