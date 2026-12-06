import { describe, expect, it } from 'vitest'
import type { RateLimits } from '@shared/types'
import { AccountLimits } from './accountLimits'

const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const FIVE = { usedPercentage: 30, resetsAt: NOW / 1000 + 3600 }
const SEVEN = { usedPercentage: 60, resetsAt: NOW / 1000 + 86_400 }

describe('AccountLimits', () => {
  it('cada cuenta con sus límites; sin datos, vacío y find → null', () => {
    const l = new AccountLimits({ now: () => NOW })
    expect(l.update('a', { fiveHour: FIVE, sevenDay: null })).toBe(true)
    expect(l.update('b', { fiveHour: null, sevenDay: SEVEN })).toBe(true)
    expect(l.get('a')).toEqual({ fiveHour: FIVE, sevenDay: null, updatedAt: new Date(NOW).toISOString() })
    expect(l.get('b').sevenDay).toEqual(SEVEN)
    expect(l.get('c')).toEqual({ fiveHour: null, sevenDay: null, updatedAt: null })
    expect(l.find('c')).toBeNull()
    expect(l.update('a', { fiveHour: FIVE, sevenDay: null })).toBe(false)
  })

  it('persistencia por cuenta y restore (ida y vuelta)', () => {
    const saved: Record<string, RateLimits> = {}
    const l = new AccountLimits({ now: () => NOW, onPersist: (id, limits) => (saved[id] = limits) })
    l.update('a', { fiveHour: FIVE, sevenDay: SEVEN })
    l.update('b', { fiveHour: null, sevenDay: SEVEN })
    expect(Object.keys(saved).sort()).toEqual(['a', 'b'])
    const next = new AccountLimits({ now: () => NOW + 1000 })
    next.restore(saved)
    expect(next.get('a')).toEqual({ fiveHour: FIVE, sevenDay: SEVEN, updatedAt: new Date(NOW).toISOString() })
    expect(next.knownResets('a').sort()).toEqual([FIVE.resetsAt, SEVEN.resetsAt].sort())
    expect(next.knownResets('nadie')).toEqual([])
  })

  it('status line y reparto de 5 h por cuenta; olvidar un agente o una cuenta', () => {
    const l = new AccountLimits({ now: () => NOW })
    l.markStatusLine('a')
    expect(l.lastStatusLineMs('a')).toBe(NOW)
    expect(l.lastStatusLineMs('b')).toBeNull()
    expect(l.share('a')).toBe(l.share('a'))
    expect(l.share('a')).not.toBe(l.share('b'))
    const share = l.share('a')
    share.observeCost('agent-1', 0.1)
    share.observeFiveHour(FIVE)
    share.observeCost('agent-1', 0.2)
    share.observeFiveHour({ ...FIVE, usedPercentage: 35 })
    expect(share.share('agent-1')).toBe(5)
    l.forgetAgent('agent-1')
    expect(share.share('agent-1')).toBeNull()
    l.update('a', { fiveHour: FIVE, sevenDay: null })
    l.forgetAccount('a')
    expect(l.find('a')).toBeNull()
    expect(l.lastStatusLineMs('a')).toBeNull()
  })
})
