import { describe, expect, it, vi } from 'vitest'
import type { AgentInfo } from '@shared/types'
import { AgentDirectory } from './agentDirectory'

function agent(id: string, title = id): AgentInfo {
  return { record: { id, title }, runtime: {} } as unknown as AgentInfo
}

describe('AgentDirectory', () => {
  it('se siembra con la lista del anfitrión y se actualiza con agent:update', async () => {
    const listAgents = vi.fn(async () => [agent('a1', 'Uno')])
    const dir = new AgentDirectory({ listAgents })
    await dir.seed()
    expect((await dir.resolve('a1'))?.record.title).toBe('Uno')
    dir.update(agent('a1', 'Renombrado'))
    expect((await dir.resolve('a1'))?.record.title).toBe('Renombrado')
    expect(listAgents).toHaveBeenCalledTimes(1)
  })

  it('un aviso de un agente que no conoce: pide la lista otra vez y reintenta', async () => {
    const listAgents = vi
      .fn<() => Promise<AgentInfo[] | null>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([agent('nuevo', 'Recién lanzado')])
    const dir = new AgentDirectory({ listAgents })
    await dir.seed()
    expect((await dir.resolve('nuevo'))?.record.title).toBe('Recién lanzado')
    expect(listAgents).toHaveBeenCalledTimes(2)
  })

  it('si sigue sin estar, null; y si la lista falla, se queda con lo que tenía', async () => {
    const listAgents = vi
      .fn<() => Promise<AgentInfo[] | null>>()
      .mockResolvedValueOnce([agent('a1')])
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('sin conexión'))
    const dir = new AgentDirectory({ listAgents })
    await dir.seed()
    expect(await dir.resolve('otro')).toBeNull()
    expect(await dir.resolve('otro')).toBeNull()
    expect(await dir.resolve('a1')).not.toBeNull()
    expect(dir.size).toBe(1)
  })

  it('sembrar otra vez sustituye la lista (tras reconectar con un anfitrión nuevo)', async () => {
    const listAgents = vi
      .fn<() => Promise<AgentInfo[] | null>>()
      .mockResolvedValueOnce([agent('a1'), agent('a2')])
      .mockResolvedValueOnce([agent('a3')])
    const dir = new AgentDirectory({ listAgents })
    await dir.seed()
    await dir.seed()
    expect(dir.size).toBe(1)
  })
})
