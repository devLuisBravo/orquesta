import { describe, expect, it } from 'vitest'
import type { SubagentStatus, SubagentSummary } from '@shared/types'
import { formatDuration, longestRunningTime, subagentTime, visibleSubagents } from './subagents'

const sub = (id: string, status: SubagentStatus): SubagentSummary => ({
  id,
  type: 'Explore',
  description: null,
  model: null,
  status,
  startedAt: '2026-12-03T10:00:00.000Z',
  endedAt: status === 'running' ? null : '2026-12-03T10:01:05.000Z',
  currentAction: null,
  actionCount: 0
})

describe('visibleSubagents', () => {
  it('en marcha primero y los 5 últimos terminados, del más reciente al más antiguo', () => {
    const list = [
      sub('d1', 'done'),
      sub('d2', 'interrupted'),
      sub('r1', 'running'),
      sub('d3', 'done'),
      sub('d4', 'done'),
      sub('d5', 'done'),
      sub('d6', 'done'),
      sub('r2', 'running')
    ]
    const { rows, hiddenCount } = visibleSubagents(list, false)
    expect(rows.map((s) => s.id)).toEqual(['r1', 'r2', 'd6', 'd5', 'd4', 'd3', 'd2'])
    expect(hiddenCount).toBe(1)
    const all = visibleSubagents(list, true)
    expect(all.rows).toHaveLength(8)
    expect(all.hiddenCount).toBe(0)
  })

  it('lista vacía', () => {
    expect(visibleSubagents([], false)).toEqual({ rows: [], hiddenCount: 0 })
  })
})

describe('duraciones', () => {
  it('formatDuration', () => {
    expect(formatDuration(-5)).toBe('0s')
    expect(formatDuration(8_400)).toBe('8s')
    expect(formatDuration(245_000)).toBe('4m 05s')
    expect(formatDuration(65 * 60_000)).toBe('1h 05m')
  })

  it('transcurrido si va en marcha, duración si terminó', () => {
    const t0 = Date.parse('2026-12-03T10:00:00.000Z')
    expect(subagentTime(sub('r', 'running'), t0 + 30_000)).toBe('30s')
    expect(subagentTime(sub('d', 'done'), t0 + 999_999)).toBe('1m 05s')
    expect(subagentTime({ status: 'done', startedAt: 'x', endedAt: null }, t0)).toBeNull()
  })
})

describe('longestRunningTime', () => {
  const t0 = Date.parse('2026-12-03T10:00:00.000Z')
  it('el en marcha que empezó antes; null si ninguno va en marcha', () => {
    const later = { ...sub('b', 'running'), startedAt: '2026-12-03T10:02:00.000Z' }
    expect(longestRunningTime([later, sub('a', 'running'), sub('d', 'done')], t0 + 3 * 60_000)).toBe('3m 00s')
    expect(longestRunningTime([sub('d', 'done')], t0)).toBeNull()
    expect(longestRunningTime([], t0)).toBeNull()
  })
})
