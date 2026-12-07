import { describe, expect, it } from 'vitest'
import type { AgentActivity, AgentInfo, AgentStatus } from '@shared/types'
import { nextPendingAgent, pendingQueue } from './pending'

function agent(id: string, activity: AgentActivity, since: string, status: AgentStatus = 'running'): AgentInfo {
  return {
    record: { id, projectPath: `/repos/${id}` },
    runtime: { status, activity, activitySince: since }
  } as AgentInfo
}

describe('cola del atajo «siguiente que me necesita»', () => {
  const list = [
    agent('work', 'working', '2026-01-01T07:00:00Z'),
    agent('done', 'done', '2026-01-01T08:00:00Z'),
    agent('seen', 'done', '2026-01-01T07:00:00Z'),
    agent('fail', 'failed', '2026-01-01T12:00:00Z'),
    agent('need-new', 'needs-input', '2026-01-01T10:00:00Z'),
    agent('need-old', 'needs-input', '2026-01-01T09:00:00Z'),
    agent('closed', 'needs-input', '2026-01-01T06:00:00Z', 'closed')
  ]
  const seen = { seen: '2026-01-01T07:00:00Z' }

  it('te necesita (el que más espera primero), error y terminado sin ver', () => {
    expect(pendingQueue(list, seen).map((a) => a.record.id)).toEqual(['need-old', 'need-new', 'fail', 'done'])
  })

  it('desde fuera de la cola empieza por el primero', () => {
    expect(nextPendingAgent(list, seen, null)).toBe('need-old')
    expect(nextPendingAgent(list, seen, 'work')).toBe('need-old')
  })

  it('recorre la cola y al final vuelve a empezar', () => {
    expect(nextPendingAgent(list, seen, 'need-old')).toBe('need-new')
    expect(nextPendingAgent(list, seen, 'need-new')).toBe('fail')
    expect(nextPendingAgent(list, seen, 'fail')).toBe('done')
    expect(nextPendingAgent(list, seen, 'done')).toBe('need-old')
  })

  it('sin pendientes, o si el único es el actual, nada', () => {
    expect(nextPendingAgent([agent('work', 'working', '2026-01-01T07:00:00Z')], {}, null)).toBeNull()
    expect(nextPendingAgent([agent('a', 'needs-input', '2026-01-01T07:00:00Z')], {}, 'a')).toBeNull()
  })
})
