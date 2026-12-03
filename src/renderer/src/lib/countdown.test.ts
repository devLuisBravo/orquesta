import { describe, expect, it } from 'vitest'
import { formatCountdown } from './countdown'

const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const at = (ms: number): number => (NOW + ms) / 1000

describe('formatCountdown', () => {
  it('horas y minutos, redondeando hacia arriba', () => {
    expect(formatCountdown(at((2 * 60 + 14) * 60_000), NOW)).toBe('2 h 14 min')
    expect(formatCountdown(at(2 * 3_600_000), NOW)).toBe('2 h')
    expect(formatCountdown(at(14 * 60_000 - 30_000), NOW)).toBe('14 min')
    expect(formatCountdown(at(20_000), NOW)).toBe('1 min')
  })

  it('días para la ventana de 7 d', () => {
    expect(formatCountdown(at((3 * 24 + 4) * 3_600_000), NOW)).toBe('3 d 4 h')
    expect(formatCountdown(at(2 * 24 * 3_600_000), NOW)).toBe('2 d')
  })

  it('ya pasó: null', () => {
    expect(formatCountdown(at(0), NOW)).toBeNull()
    expect(formatCountdown(at(-5000), NOW)).toBeNull()
  })
})
