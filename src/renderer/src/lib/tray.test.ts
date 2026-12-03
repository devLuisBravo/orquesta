import { describe, expect, it } from 'vitest'
import type { AgentActivity, AgentInfo, AgentStatus } from '@shared/types'
import { trayAgents } from './tray'

function agent(id: string, activity: AgentActivity, since: string, status: AgentStatus = 'running'): AgentInfo {
  return {
    record: { id, projectPath: `/repos/${id}` },
    runtime: { status, activity, activitySince: since }
  } as AgentInfo
}

describe('trayAgents', () => {
  it('por urgencia y, dentro de cada estado, el más antiguo primero', () => {
    const list = [
      agent('idle', 'idle', '2026-01-01T09:00:00Z'),
      agent('work', 'working', '2026-01-01T09:00:00Z'),
      agent('need-new', 'needs-input', '2026-01-01T10:00:00Z'),
      agent('done', 'done', '2026-01-01T09:00:00Z'),
      agent('need-old', 'needs-input', '2026-01-01T08:00:00Z'),
      agent('fail', 'failed', '2026-01-01T11:00:00Z')
    ]
    expect(trayAgents(list).map((a) => a.record.id)).toEqual(['need-old', 'need-new', 'fail', 'done', 'work', 'idle'])
  })

  it('solo los vivos', () => {
    const list = [
      agent('closed', 'done', '2026-01-01T09:00:00Z', 'closed'),
      agent('error', 'failed', '2026-01-01T09:00:00Z', 'error'),
      agent('closing', 'working', '2026-01-01T09:00:00Z', 'closing'),
      agent('alive', 'idle', '2026-01-01T09:00:00Z')
    ]
    expect(trayAgents(list).map((a) => a.record.id)).toEqual(['alive', 'closing'])
  })
})
