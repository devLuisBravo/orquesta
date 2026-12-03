import { describe, expect, it } from 'vitest'
import type { AgentActivity, AgentInfo, AgentStatus, Space } from '@shared/types'
import { trayAgents, trayGroups, type TrayGroup } from './tray'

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
      agent('fail', 'failed', '2026-01-01T11:00:00Z'),
      agent('wait', 'waiting', '2026-01-01T08:00:00Z')
    ]
    expect(trayAgents(list).map((a) => a.record.id)).toEqual([
      'need-old',
      'need-new',
      'fail',
      'done',
      'work',
      'wait',
      'idle'
    ])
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

function at(id: string, projectPath: string, activity: AgentActivity, since = '2026-01-01T09:00:00Z'): AgentInfo {
  return {
    record: { id, projectPath },
    runtime: { status: 'running', activity, activitySince: since }
  } as AgentInfo
}

function space(id: string, path: string, name: string): Space {
  return { id, path, name, addedAt: '2026-01-01T00:00:00Z' }
}

describe('trayGroups', () => {
  const spaces = [space('w', '/work', 'work'), space('p', '/personal', 'personal'), space('n', '/work/nested', 'nested')]
  const ids = (groups: TrayGroup[]): (string | null)[][] =>
    groups.map((g) => [g.space?.id ?? null, ...g.agents.map((a) => a.record.id)])

  it('agrupa por el space más interior y ordena por el agente más urgente', () => {
    const list = [
      at('w-idle', '/work/a', 'idle'),
      at('p-done', '/personal/b', 'done'),
      at('n-need', '/work/nested/c', 'needs-input'),
      at('w-work', '/work/d', 'working'),
      at('loose', '/tmp/e', 'needs-input')
    ]
    const groups = trayGroups(list, spaces, false, null)
    expect(ids(groups)).toEqual([['n', 'n-need'], ['p', 'p-done'], ['w', 'w-work', 'w-idle'], [null, 'loose']])
    expect(groups.map((g) => g.state)).toEqual(['needs-input', 'done', 'working', 'needs-input'])
  })

  it('en empate de urgencia, el space activo primero y luego por nombre', () => {
    const list = [
      at('w', '/work/a', 'working'),
      at('p', '/personal/b', 'working'),
      at('n', '/work/nested/c', 'working')
    ]
    expect(ids(trayGroups(list, spaces, false, null)).map((g) => g[0])).toEqual(['n', 'p', 'w'])
    expect(ids(trayGroups(list, spaces, false, 'w')).map((g) => g[0])).toEqual(['w', 'n', 'p'])
  })

  it('en Windows compara rutas sin mayúsculas ni tipo de barra', () => {
    const win = [space('w', 'C:\\Work', 'Work')]
    const groups = trayGroups([at('a', 'c:/work/repo', 'idle')], win, true, null)
    expect(ids(groups)).toEqual([['w', 'a']])
  })

  it('sin agentes vivos, sin grupos', () => {
    expect(trayGroups([agent('x', 'done', '2026-01-01T09:00:00Z', 'closed')], spaces, false, null)).toEqual([])
  })
})
