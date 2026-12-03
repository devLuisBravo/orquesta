import { describe, expect, it } from 'vitest'
import { formatAgo, limitView } from './limits'

const NOW = Date.parse('2026-06-01T12:00:00Z')
const inSeconds = (ms: number): number => Math.floor((NOW + ms) / 1000)

describe('limitView', () => {
  it('porcentaje y cuenta atrás', () => {
    const v = limitView({ usedPercentage: 32.4, resetsAt: inSeconds((3 * 60 + 37) * 60_000) }, '2026-06-01T11:55:00Z', NOW)
    expect(v).toEqual({ percent: 32, countdown: '3 h 37 min', stale: false, updatedAgo: 'hace 5 min' })
  })

  it('viejo: más de 30 min sin actualizarse', () => {
    const v = limitView({ usedPercentage: 65, resetsAt: inSeconds(76 * 3_600_000) }, '2026-06-01T10:00:00Z', NOW)
    expect(v.stale).toBe(true)
    expect(v.countdown).toBe('3 d 4 h')
    expect(v.updatedAgo).toBe('hace 2 h')
  })

  it('sin datos o ventana ya reiniciada: sin cifra', () => {
    expect(limitView(null, null, NOW)).toEqual({ percent: null, countdown: null, stale: false, updatedAgo: null })
    expect(limitView({ usedPercentage: 50, resetsAt: inSeconds(-1000) }, '2026-06-01T11:00:00Z', NOW).percent).toBeNull()
  })
})

describe('formatAgo', () => {
  it('min, h y d', () => {
    expect(formatAgo('2026-06-01T11:59:40Z', NOW)).toBe('hace un momento')
    expect(formatAgo('2026-05-30T12:00:00Z', NOW)).toBe('hace 2 d')
    expect(formatAgo('x', NOW)).toBeNull()
  })
})
