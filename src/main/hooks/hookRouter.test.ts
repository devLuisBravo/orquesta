import { describe, expect, it } from 'vitest'
import type { RateLimits } from '@shared/types'
import type { AgentHookEvent, AgentStatusUpdate } from '../agents/agentManager'
import { RateLimitsState } from '../stats/rateLimits'
import { createHookRouter } from './hookRouter'
import { parseStatusPayload } from './payload'

const AGENT = 'aaaaaaaa-2222-4333-8444-555555555555'
const SESSION = 'bbbbbbbb-2222-4333-8444-555555555555'
const NOW = Date.parse('2026-12-03T10:00:00.000Z')

function setup() {
  const hooks: [string, AgentHookEvent][] = []
  const statuses: [string, AgentStatusUpdate][] = []
  const tracked: [string, string][] = []
  const refreshed: string[] = []
  const emitted: RateLimits[] = []
  const rateLimits = new RateLimitsState(() => NOW)
  const router = createHookRouter({
    agents: {
      resolveAgentId: (header, sessionId) => (header === AGENT || sessionId === SESSION ? AGENT : null),
      applyHook: (id, hook) => hooks.push([id, hook]),
      applyStatus: (id, status) => statuses.push([id, status])
    },
    usage: {
      track: (id, path) => tracked.push([id, path]),
      refresh: (id) => refreshed.push(id)
    },
    rateLimits,
    emitRateLimits: (l) => emitted.push(l)
  })
  return { router, hooks, statuses, tracked, refreshed, emitted, rateLimits }
}

describe('createHookRouter', () => {
  it('hook: agente por cabecera, campos útiles, transcript y refresco de tokens tras Stop', () => {
    const t = setup()
    t.router.onHook('Stop', {
      agentHeader: AGENT,
      body: { session_id: SESSION, transcript_path: '/p/s.jsonl', agent_id: 'agent-1', extra: { x: 1 } }
    })
    expect(t.hooks).toEqual([
      [AGENT, { event: 'Stop', sessionId: SESSION, agentId: 'agent-1', notificationType: null, toolName: null, reason: null }]
    ])
    expect(t.tracked).toEqual([[AGENT, '/p/s.jsonl']])
    expect(t.refreshed).toEqual([AGENT])
  })

  it('sin cabecera (variable vacía): por session_id; desconocido se ignora', () => {
    const t = setup()
    t.router.onHook('UserPromptSubmit', { agentHeader: '', body: { session_id: SESSION } })
    t.router.onHook('UserPromptSubmit', { agentHeader: null, body: { session_id: 'cccccccc-2222-4333-8444-555555555555' } })
    t.router.onHook('UserPromptSubmit', { agentHeader: null, body: null })
    expect(t.hooks).toHaveLength(1)
    expect(t.refreshed).toEqual([])
  })

  it('session_id que no es UUID no se usa', () => {
    const t = setup()
    t.router.onHook('Stop', { agentHeader: AGENT, body: { session_id: '../../x' } })
    expect(t.hooks[0]?.[1].sessionId).toBeNull()
  })

  it('status: datos por agente, transcript y límites globales emitidos solo si cambian', () => {
    const t = setup()
    const resetsAt = NOW / 1000 + 3600
    const body = {
      session_id: SESSION,
      transcript_path: '/p/s.jsonl',
      model: { display_name: 'Opus 5.5' },
      context_window: { used_percentage: 42 },
      cost: { total_cost_usd: 0.12 },
      rate_limits: { five_hour: { used_percentage: 23.5, resets_at: resetsAt }, seven_day: { used_percentage: 41, resets_at: resetsAt + 86400 } }
    }
    t.router.onStatus({ agentHeader: AGENT, body })
    t.router.onStatus({ agentHeader: AGENT, body })
    expect(t.statuses[0]).toEqual([AGENT, { sessionId: SESSION, model: 'Opus 5.5', contextPercent: 42, costUsd: 0.12 }])
    expect(t.tracked[0]).toEqual([AGENT, '/p/s.jsonl'])
    expect(t.refreshed).toEqual([AGENT, AGENT])
    expect(t.emitted).toEqual([
      {
        fiveHour: { usedPercentage: 23.5, resetsAt },
        sevenDay: { usedPercentage: 41, resetsAt: resetsAt + 86400 },
        updatedAt: new Date(NOW).toISOString()
      }
    ])
  })

  it('status sin rate_limits no toca los límites', () => {
    const t = setup()
    t.router.onStatus({ agentHeader: AGENT, body: { model: { display_name: 'Haiku' } } })
    expect(t.emitted).toEqual([])
    expect(t.rateLimits.get().updatedAt).toBeNull()
  })
})

describe('parseStatusPayload', () => {
  it('context_window.used_percentage null → null; ausente → undefined', () => {
    expect(parseStatusPayload({ context_window: { used_percentage: null } }).contextPercent).toBeNull()
    expect(parseStatusPayload({ context_window: {} }).contextPercent).toBeUndefined()
    expect(parseStatusPayload({}).model).toBeUndefined()
  })
  it('resets_at en segundos; milisegundos o ISO se convierten', () => {
    const p = parseStatusPayload({
      rate_limits: {
        five_hour: { used_percentage: 10, resets_at: 1_800_000_000_000 },
        seven_day: { used_percentage: 120, resets_at: '2027-01-01T00:00:00Z' }
      }
    })
    expect(p.rateLimits?.fiveHour).toEqual({ usedPercentage: 10, resetsAt: 1_800_000_000 })
    expect(p.rateLimits?.sevenDay).toEqual({ usedPercentage: 100, resetsAt: Date.parse('2027-01-01T00:00:00Z') / 1000 })
  })
})

describe('RateLimitsState', () => {
  it('get descarta las ventanas vencidas', () => {
    let now = NOW
    const s = new RateLimitsState(() => now)
    expect(s.get()).toEqual({ fiveHour: null, sevenDay: null, updatedAt: null })
    s.update({ fiveHour: { usedPercentage: 5, resetsAt: NOW / 1000 + 60 }, sevenDay: { usedPercentage: 9, resetsAt: NOW / 1000 + 7200 } })
    now = NOW + 61_000
    expect(s.get().fiveHour).toBeNull()
    expect(s.get().sevenDay).toEqual({ usedPercentage: 9, resetsAt: NOW / 1000 + 7200 })
  })
})
