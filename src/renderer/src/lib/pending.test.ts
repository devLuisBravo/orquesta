import { describe, expect, it } from 'vitest'
import type { AgentActivity, AgentInfo, AgentStatus } from '@shared/types'
import { nextPendingAgent, pendingQueue } from './pending'

type MachineAgent = AgentInfo & { machineId: string }

function agent(id: string, activity: AgentActivity, since: string, status: AgentStatus = 'running', machineId = 'm'): MachineAgent {
  return {
    machineId,
    record: { id, projectPath: `/repos/${id}` },
    runtime: { status, activity, activitySince: since }
  } as MachineAgent
}

/** Clave del agente `id` de la máquina de prueba. */
const k = (id: string, machineId = 'm'): string => `${machineId}|${id}`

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
  const seen = { [k('seen')]: '2026-01-01T07:00:00Z' }

  it('te necesita (el que más espera primero), error y terminado sin ver', () => {
    expect(pendingQueue(list, seen).map((a) => a.record.id)).toEqual(['need-old', 'need-new', 'fail', 'done'])
  })

  it('desde fuera de la cola empieza por el primero', () => {
    expect(nextPendingAgent(list, seen, null)).toBe(k('need-old'))
    expect(nextPendingAgent(list, seen, k('work'))).toBe(k('need-old'))
  })

  it('recorre la cola y al final vuelve a empezar', () => {
    expect(nextPendingAgent(list, seen, k('need-old'))).toBe(k('need-new'))
    expect(nextPendingAgent(list, seen, k('need-new'))).toBe(k('fail'))
    expect(nextPendingAgent(list, seen, k('fail'))).toBe(k('done'))
    expect(nextPendingAgent(list, seen, k('done'))).toBe(k('need-old'))
  })

  it('sin pendientes, o si el único es el actual, nada', () => {
    expect(nextPendingAgent([agent('work', 'working', '2026-01-01T07:00:00Z')], {}, null)).toBeNull()
    expect(nextPendingAgent([agent('a', 'needs-input', '2026-01-01T07:00:00Z')], {}, k('a'))).toBeNull()
  })

  it('el mismo id en otra máquina es otro agente', () => {
    const two = [
      agent('a', 'needs-input', '2026-01-01T07:00:00Z', 'running', 'm1'),
      agent('a', 'needs-input', '2026-01-01T08:00:00Z', 'running', 'm2')
    ]
    expect(nextPendingAgent(two, {}, k('a', 'm1'))).toBe(k('a', 'm2'))
    expect(nextPendingAgent(two, {}, k('a', 'm2'))).toBe(k('a', 'm1'))
  })
})
