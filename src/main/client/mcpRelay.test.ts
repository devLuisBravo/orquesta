import { describe, expect, it } from 'vitest'
import { HOST_INVOKE } from '@shared/ipc'
import type { AgentInfo } from '@shared/types'
import { parseRelayList } from '../host/agentLinks'
import { createMcpRelay } from './mcpRelay'

const A1 = '11111111-1111-4111-8111-111111111111'
const R1 = '22222222-2222-4222-8222-222222222222'
const SPACE = { id: '33333333-3333-4333-8333-333333333333', path: 'C:/dev/self', name: 'self', addedAt: '' }

const agent = (id: string, kind = 'claude'): AgentInfo =>
  ({
    record: { id, title: 'web-tests', projectPath: 'C:/dev/self/web', kind },
    runtime: { status: 'running', activity: 'idle', subagents: [{ x: 1 }], summary: 's', lastMessage: 'x'.repeat(5000) }
  }) as unknown as AgentInfo

function setup(marked: string[] = ['lap']) {
  const calls: [string, string, readonly unknown[]][] = []
  const seen: [string, string][] = []
  const relay = createMcpRelay({
    marked: () => marked,
    machines: () => [
      { machineId: 'home', name: 'torre', online: true, isLocal: true },
      { machineId: 'lap', name: 'portatil', online: true, isLocal: false },
      { machineId: 'nas', name: 'nas', online: false, isLocal: false },
      { machineId: 'other', name: 'otra', online: true, isLocal: false }
    ],
    agents: (machineId) => (machineId === 'lap' ? [agent(A1), agent(R1, 'assist')] : []),
    invoke: async (machineId, channel, args) => {
      calls.push([machineId, channel, args])
      if (channel === HOST_INVOKE.spacesList) return { ok: true, value: { spaces: [SPACE], activeSpaceId: null } }
      if (channel === HOST_INVOKE.spacesScan) return { ok: true, value: [{ name: 'web', path: 'C:/dev/self/web' }] }
      if (channel === HOST_INVOKE.agentLaunch) return { ok: true, value: { record: { id: A1, title: 'docs' } } }
      if (channel === HOST_INVOKE.agentRespondRequest) return { ok: true, value: true }
      return { ok: true, value: { sent: true } }
    },
    seen: (machineId, agentId) => void seen.push([machineId, agentId]),
    timeoutMs: 500
  })
  return { relay, calls, seen }
}

const req = (machineId: string, op: string, args: unknown = {}) => ({ id: 1, machineId, op, args })

describe('relé de Assist en el visor', () => {
  it('list: las marcadas y conectadas (sin Assist), las marcadas sin conexión en unreachable, recortadas', async () => {
    const t = setup(['lap', 'nas'])
    const reply = await t.relay('home', req('', 'list'))
    expect(reply.ok).toBe(true)
    const value = reply.value as { machines: { machineId: string; agents: { info: AgentInfo; space: unknown }[] }[]; unreachable: string[] }
    expect(value.machines.map((m) => m.machineId)).toEqual(['lap'])
    expect(value.machines[0]?.agents).toHaveLength(1)
    expect(value.machines[0]?.agents[0]?.space).toEqual({ id: SPACE.id, name: 'self' })
    expect(value.machines[0]?.agents[0]?.info.runtime.subagents).toEqual([])
    expect(value.machines[0]?.agents[0]?.info.runtime.lastMessage?.length).toBeLessThanOrEqual(2000)
    expect(value.unreachable).toEqual(['nas'])
    // El anfitrión la entiende igual (y nunca cuenta como «otra» la suya).
    expect(parseRelayList(value, 'home')?.machines[0]?.agents[0]?.repoName).toBe('web')
    expect(parseRelayList(value, 'lap')?.machines).toEqual([])
  })

  it('una operación fuera de la lista o con argumentos de más, no', async () => {
    const t = setup()
    expect(await t.relay('home', req('lap', 'delete', { agentId: A1 }))).toMatchObject({ ok: false })
    expect(await t.relay('home', req('lap', 'send', { agentId: A1, text: 'x', path: 'C:/' }))).toMatchObject({ ok: false })
    expect(t.calls).toEqual([])
  })

  it('una máquina no marcada o sin conexión: unreachable (el anfitrión prueba otro visor)', async () => {
    const t = setup(['lap', 'nas'])
    expect(await t.relay('home', req('other', 'send', { agentId: A1, text: 'x' }))).toEqual({ ok: false, unreachable: true })
    expect(await t.relay('home', req('nas', 'send', { agentId: A1, text: 'x' }))).toEqual({ ok: false, unreachable: true })
    expect(t.calls).toEqual([])
  })

  it('solo lo pide el anfitrión de esta ventana o uno marcado', async () => {
    const t = setup(['lap'])
    expect(await t.relay('other', req('lap', 'send', { agentId: A1, text: 'x' }))).toEqual({ ok: false, unreachable: true })
    expect(await t.relay('unknown', req('', 'list'))).toEqual({ ok: false, unreachable: true })
  })

  it('send, new, answer y control van por los canales de siempre de esa máquina', async () => {
    const t = setup()
    expect(await t.relay('home', req('lap', 'send', { agentId: A1, text: 'hola' }))).toEqual({ ok: true, value: { sent: true } })
    expect(t.calls.at(-1)).toEqual(['lap', HOST_INVOKE.agentDeliver, [A1, 'hola']])
    const created = await t.relay(
      'home',
      req('lap', 'new', { repo: 'self › web', task: 'Arregla', name: 'docs', ai: null, model: null, worktree: null })
    )
    expect(created).toEqual({ ok: true, value: { id: A1, title: 'docs' } })
    expect(t.calls.at(-1)?.[2]).toMatchObject([{ projectPath: 'C:/dev/self/web', initialPrompt: 'Arregla', kind: 'claude' }])
    await t.relay('home', req('lap', 'answer', { agentId: A1, requestId: R1, answer: 'allow', option: null, text: null }))
    expect(t.calls.at(-1)).toEqual(['lap', HOST_INVOKE.agentRespondRequest, [A1, R1, { decision: 'allow' }]])
    await t.relay('home', req('lap', 'control', { agentId: A1, action: 'close', name: null }))
    expect(t.calls.slice(-2).map((c) => c[1])).toEqual([HOST_INVOKE.agentClose, HOST_INVOKE.agentArchive])
    await t.relay('home', req('lap', 'control', { agentId: A1, action: 'seen', name: null }))
    expect(t.seen).toEqual([['lap', A1]])
  })

  it('a su propia máquina no se relé nada', async () => {
    const t = setup(['lap', 'home'])
    expect(await t.relay('home', req('home', 'send', { agentId: A1, text: 'x' }))).toMatchObject({ ok: false })
  })
})

describe('relé: cerrar que tarda', () => {
  it('dormir responde en cuanto el cierre está en marcha, aunque tarde más que el plazo', async () => {
    const relay = createMcpRelay({
      marked: () => ['lap'],
      machines: () => [
        { machineId: 'home', name: 'torre', online: true, isLocal: true },
        { machineId: 'lap', name: 'portatil', online: true, isLocal: false }
      ],
      agents: () => [],
      invoke: (_m, channel) =>
        channel === HOST_INVOKE.agentClose ? new Promise(() => {}) : Promise.resolve({ ok: true, value: true }),
      seen: () => undefined,
      timeoutMs: 3500
    })
    const started = Date.now()
    expect(await relay('home', req('lap', 'control', { agentId: A1, action: 'sleep', name: null }))).toEqual({
      ok: true,
      value: { ok: true }
    })
    expect(Date.now() - started).toBeLessThan(3000)
  })
})
