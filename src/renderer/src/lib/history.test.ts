import { describe, expect, it } from 'vitest'
import type { AgentInfo, AgentRecord } from '@shared/types'
import { archivedOf, conversationGone, dormantIds, dormantOf, lastSessionAgents } from './history'

function rec(id: string, extra: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id,
    title: id,
    projectPath: 'C:\\repos\\a',
    kind: 'claude',
    agentName: null,
    worktree: null,
    branch: null,
    model: null,
    effort: null,
    permissionMode: null,
    createdAt: `2026-01-0${id}T10:00:00.000Z`,
    lastStatus: 'closed',
    ...extra
  }
}

const history = [
  rec('1'),
  rec('2', { archivedAt: '2026-02-01T00:00:00.000Z' }),
  rec('3', { endedWithApp: true }),
  rec('4', { projectPath: 'C:\\repos\\b', endedWithApp: true, archivedAt: '2026-02-02T00:00:00.000Z' })
]

describe('historial', () => {
  it('dormidos del proyecto, el más reciente primero', () => {
    expect(dormantOf(history, 'c:/repos/a', true).map((r) => r.id)).toEqual(['3', '1'])
  })

  it('archivados del proyecto', () => {
    expect(archivedOf(history, 'C:\\repos\\a', true).map((r) => r.id)).toEqual(['2'])
  })

  it('los de la última vez, sin archivados', () => {
    expect(lastSessionAgents(history).map((r) => r.id)).toEqual(['3'])
  })

  it('ids reservables', () => {
    expect([...dormantIds(history)]).toEqual(['1', '3'])
  })

  it('reconoce la conversación perdida', () => {
    const agent = {
      record: rec('1'),
      runtime: { status: 'error', errorMessage: 'La conversación ya no existe en este equipo.' }
    } as AgentInfo
    expect(conversationGone(agent)).toBe(true)
    expect(conversationGone({ ...agent, runtime: { ...agent.runtime, status: 'closed' } })).toBe(false)
  })
})
