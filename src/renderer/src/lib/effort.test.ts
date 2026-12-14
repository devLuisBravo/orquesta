import { describe, expect, it } from 'vitest'
import { EFFORT_LEVELS } from '@shared/types'
import {
  EFFORT_BAR_COUNT,
  EFFORT_NO_DATA,
  effortBars,
  effortFilledCount,
  effortTooltip
} from './effort'

describe('effortBars', () => {
  it('nivel → barras rellenas', () => {
    expect(EFFORT_LEVELS.map(effortFilledCount)).toEqual([1, 2, 3, 4, 5])
    for (const level of EFFORT_LEVELS) {
      const bars = effortBars(level)
      expect(bars).toHaveLength(EFFORT_BAR_COUNT)
      expect(bars.filter(Boolean)).toHaveLength(effortFilledCount(level))
    }
  })

  it('los de Grok: none sin barras y minimal una', () => {
    expect(effortFilledCount('none')).toBe(0)
    expect(effortFilledCount('minimal')).toBe(1)
    expect(effortTooltip('none')).toContain('Esfuerzo: none')
  })

  it('las rellenas van primero', () => {
    expect(effortBars('high')).toEqual([true, true, true, false, false])
    expect(effortBars('max')).toEqual([true, true, true, true, true])
  })

  it('null: 5 barras tenues', () => {
    expect(effortFilledCount(null)).toBe(0)
    expect(effortBars(null).every((b) => !b)).toBe(true)
    expect(effortTooltip(null)).toBe(EFFORT_NO_DATA)
  })

  it('tooltip con el nivel', () => {
    expect(effortTooltip('high').startsWith('Esfuerzo: high\n')).toBe(true)
  })
})
