import { describe, expect, it } from 'vitest'
import { clampPercent, formatLimitShare, meterLevel } from './metrics'

describe('meterLevel', () => {
  it('ámbar desde el 80 %', () => {
    expect(meterLevel(0)).toBe('normal')
    expect(meterLevel(79.9)).toBe('normal')
    expect(meterLevel(80)).toBe('warn')
    expect(meterLevel(100)).toBe('warn')
  })

  it('clampPercent', () => {
    expect(clampPercent(-3)).toBe(0)
    expect(clampPercent(140)).toBe(100)
    expect(clampPercent(Number.NaN)).toBe(0)
  })
})

describe('formatLimitShare', () => {
  it('oculto si es null', () => {
    expect(formatLimitShare(null)).toBeNull()
  })

  it('entero desde 1, un decimal en español por debajo', () => {
    expect(formatLimitShare(4.4)).toBe('~4 %')
    expect(formatLimitShare(1)).toBe('~1 %')
    expect(formatLimitShare(0.42)).toBe('~0,4 %')
    expect(formatLimitShare(0)).toBe('~0 %')
  })
})
