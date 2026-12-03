import { describe, expect, it } from 'vitest'
import { EFFORT_LEVELS } from '@shared/types'
import {
  EFFORT_BAR_COUNT,
  EFFORT_COLOR,
  EFFORT_NO_DATA,
  EFFORT_RAINBOW,
  effortBars,
  effortFilledCount,
  effortGlow,
  effortLabelColor,
  effortTooltip
} from './effort'

describe('effortBars', () => {
  it('nivel → barras rellenas', () => {
    expect(EFFORT_LEVELS.map(effortFilledCount)).toEqual([1, 2, 3, 4, 5])
    for (const level of EFFORT_LEVELS) {
      const bars = effortBars(level)
      expect(bars).toHaveLength(EFFORT_BAR_COUNT)
      expect(bars.filter((b) => b.filled)).toHaveLength(effortFilledCount(level))
    }
  })

  it('las rellenas van primero y con el color del nivel', () => {
    expect(effortBars('high')).toEqual([
      { filled: true, color: EFFORT_COLOR.high },
      { filled: true, color: EFFORT_COLOR.high },
      { filled: true, color: EFFORT_COLOR.high },
      { filled: false, color: null },
      { filled: false, color: null }
    ])
    expect(effortBars('low')[0]).toEqual({ filled: true, color: EFFORT_COLOR.low })
  })

  it('max: una barra de cada color del arcoíris', () => {
    expect(effortBars('max').map((b) => b.color)).toEqual([...EFFORT_RAINBOW])
    expect(effortLabelColor('max')).toBeNull()
    expect(effortLabelColor('medium')).toBe(EFFORT_COLOR.medium)
  })

  it('null: 5 barras tenues', () => {
    expect(effortFilledCount(null)).toBe(0)
    expect(effortBars(null).every((b) => !b.filled && b.color === null)).toBe(true)
    expect(effortTooltip(null)).toBe(EFFORT_NO_DATA)
  })

  it('brillo solo en xhigh y max', () => {
    expect(effortGlow('xhigh')).not.toBeNull()
    expect(effortGlow('max')).not.toBeNull()
    expect(effortGlow('high')).toBeNull()
    expect(effortGlow(null)).toBeNull()
  })

  it('tooltip con el nivel', () => {
    expect(effortTooltip('high').startsWith('Esfuerzo: high\n')).toBe(true)
  })
})
