import { describe, expect, it } from 'vitest'
import type { AgentActivity, AgentInfo, AgentStatus, Space } from '@shared/types'
import { agentPlace, agentPlaceShort, nextPendingAgent, pendingQueue, trayAgents } from './tray'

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

  it('terminado sin ver va antes de trabajando; visto, entre esperando y en espera', () => {
    const list = [
      agent('idle', 'idle', '2026-01-01T09:00:00Z'),
      agent('seen', 'done', '2026-01-01T07:00:00Z'),
      agent('wait', 'waiting', '2026-01-01T09:00:00Z'),
      agent('work', 'working', '2026-01-01T09:00:00Z'),
      agent('done', 'done', '2026-01-01T09:00:00Z')
    ]
    expect(trayAgents(list, { seen: '2026-01-01T07:00:00Z' }).map((a) => a.record.id)).toEqual([
      'done',
      'work',
      'wait',
      'seen',
      'idle'
    ])
  })
})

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

function space(id: string, path: string, name: string): Space {
  return { id, path, name, addedAt: '2026-01-01T00:00:00Z' }
}

describe('agentPlace', () => {
  const spaces = [space('w', '/work', 'work'), space('n', '/work/nested', 'nested')]

  it('el space más interior y el proyecto', () => {
    expect(agentPlace('/work/a', spaces, false)).toBe('work · a')
    expect(agentPlace('/work/nested/c', spaces, false)).toBe('nested · c')
  })

  it('fuera de cualquier space, solo el proyecto', () => {
    expect(agentPlace('/tmp/e', spaces, false)).toBe('e')
  })

  it('en Windows compara rutas sin mayúsculas ni tipo de barra', () => {
    expect(agentPlace('c:/work/repo', [space('w', 'C:\\Work', 'Work')], true)).toBe('Work · repo')
  })
})

describe('agentPlaceShort', () => {
  const spaces = [space('w', '/work', 'work')]

  it('«space/proyecto», o solo el proyecto fuera de cualquier space', () => {
    expect(agentPlaceShort('/work/a', spaces, false)).toBe('work/a')
    expect(agentPlaceShort('/tmp/e', spaces, false)).toBe('e')
  })
})
