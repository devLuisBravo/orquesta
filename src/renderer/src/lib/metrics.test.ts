import { describe, expect, it } from 'vitest'
import { clampPercent, contextLevel, formatLimitShare } from './metrics'

describe('contextLevel', () => {
  it('umbrales 70 y 85', () => {
    expect(contextLevel(0)).toBe('normal')
    expect(contextLevel(69.9)).toBe('normal')
    expect(contextLevel(70)).toBe('warn')
    expect(contextLevel(84.9)).toBe('warn')
    expect(contextLevel(85)).toBe('danger')
    expect(contextLevel(100)).toBe('danger')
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
    expect(formatLimitShare(4.4)).toBe('~4 % de 5h')
    expect(formatLimitShare(1)).toBe('~1 % de 5h')
    expect(formatLimitShare(0.42)).toBe('~0,4 % de 5h')
    expect(formatLimitShare(0)).toBe('~0 % de 5h')
  })
})
