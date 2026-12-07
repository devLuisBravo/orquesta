import { describe, expect, it } from 'vitest'
import type { RateLimits } from '@shared/types'
import type { AgentHookEvent, AgentStatusUpdate } from '../agents/agentManager'
import { AccountLimits } from '../stats/accountLimits'
import { RateLimitsState } from '../stats/rateLimits'
import { createHookRouter } from './hookRouter'
import type { HookRouterDeps } from './hookRouter'
import { parseStatusPayload } from './payload'
import type { HookPayload } from './payload'

const AGENT = 'aaaaaaaa-2222-4333-8444-555555555555'
const SESSION = 'bbbbbbbb-2222-4333-8444-555555555555'
/** Otro agente, de otra cuenta. */
const AGENT_2 = 'dddddddd-2222-4333-8444-555555555555'
const ACCOUNT = 'acc-1'
const ACCOUNT_2 = 'acc-2'
const NOW = Date.parse('2026-12-03T10:00:00.000Z')

function setup() {
  const hooks: [string, AgentHookEvent][] = []
  const statuses: [string, AgentStatusUpdate][] = []
  const tracked: [string, string][] = []
  const refreshed: string[] = []
  const emitted: RateLimits[] = []
  const emittedFor: string[] = []
  const shares: [string, number | null][] = []
  const limits = new AccountLimits({ now: () => NOW })
  const router = createHookRouter({
    agents: {
      resolveAgentId: (header, sessionId) =>
        header === AGENT_2 ? AGENT_2 : header === AGENT || sessionId === SESSION ? AGENT : null,
      applyHook: (id, hook) => hooks.push([id, hook]),
      applyStatus: (id, status) => statuses.push([id, status]),
      setLimitShare: (id, percent) => shares.push([id, percent]),
      accountOf: (id) => (id === AGENT_2 ? ACCOUNT_2 : ACCOUNT)
    },
    usage: {
      track: (id, path) => tracked.push([id, path]),
      refresh: (id) => refreshed.push(id)
    },
    limits,
    emitRateLimits: (accountId, l) => {
      emittedFor.push(accountId)
      emitted.push(l)
    }
  })
  return { router, hooks, statuses, tracked, refreshed, emitted, emittedFor, limits, shares }
}

describe('createHookRouter', () => {
  it('hook: agente por cabecera, campos útiles, transcript y refresco de tokens tras Stop', () => {
    const t = setup()
    t.router.onHook('Stop', {
      agentHeader: AGENT,
      body: { session_id: SESSION, transcript_path: '/p/s.jsonl', agent_id: 'agent-1', extra: { x: 1 } }
    })
    expect(t.hooks).toEqual([
      [
        AGENT,
        {
          event: 'Stop',
          sessionId: SESSION,
          agentId: 'agent-1',
          notificationType: null,
          toolName: null,
          reason: null,
          agentType: null,
          transcriptPath: '/p/s.jsonl',
          agentTranscriptPath: null,
          lastAssistantMessage: null,
          toolUseId: null,
          toolSummary: null,
          agentToolInput: null,
          agentToolResponseId: null,
          prompt: null,
          backgroundTasks: null,
          sessionCrons: null,
          toolInput: null
        }
      ]
    ])
    expect(t.tracked).toEqual([[AGENT, '/p/s.jsonl']])
    expect(t.refreshed).toEqual([AGENT])
  })

  it('Stop: background_tasks pendientes y nº de session_crons; UserPromptSubmit: prompt', () => {
    const t = setup()
    t.router.onHook('Stop', {
      agentHeader: AGENT,
      body: {
        session_id: SESSION,
        background_tasks: [
          { id: 't1', type: 'subagent', status: 'running', description: 'Revisar tests', agent_type: 'Explore' },
          { id: 't2', type: 'shell', status: 'completed', command: 'npm test' }
        ],
        session_crons: [{ id: 'c1', schedule: '*/5 * * * *', recurring: true, prompt: 'check' }]
      }
    })
    t.router.onHook('UserPromptSubmit', { agentHeader: AGENT, body: { session_id: SESSION, prompt: '/goal tests en verde' } })
    expect(t.hooks[0]?.[1]).toMatchObject({
      backgroundTasks: [{ type: 'subagent', description: 'Revisar tests' }],
      sessionCrons: 1,
      prompt: null
    })
    expect(t.hooks[1]?.[1]).toMatchObject({ prompt: '/goal tests en verde', backgroundTasks: null, sessionCrons: null })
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

  it('status: datos por agente, transcript y límites de su cuenta emitidos solo si cambian', () => {
    const t = setup()
    const resetsAt = NOW / 1000 + 3600
    const body = {
      session_id: SESSION,
      transcript_path: '/p/s.jsonl',
      model: { display_name: 'Opus 5.5' },
      effort: { level: 'xhigh' },
      context_window: { used_percentage: 42 },
      cost: { total_cost_usd: 0.12 },
      rate_limits: { five_hour: { used_percentage: 23.5, resets_at: resetsAt }, seven_day: { used_percentage: 41, resets_at: resetsAt + 86400 } }
    }
    t.router.onStatus({ agentHeader: AGENT, body })
    t.router.onStatus({ agentHeader: AGENT, body })
    expect(t.statuses[0]).toEqual([AGENT, { sessionId: SESSION, model: 'Opus 5.5', contextPercent: 42, effort: 'xhigh', costUsd: 0.12 }])
    expect(t.tracked[0]).toEqual([AGENT, '/p/s.jsonl'])
    expect(t.refreshed).toEqual([AGENT, AGENT])
    expect(t.emitted).toEqual([
      {
        fiveHour: { usedPercentage: 23.5, resetsAt },
        sevenDay: { usedPercentage: 41, resetsAt: resetsAt + 86400 },
        updatedAt: new Date(NOW).toISOString()
      }
    ])
    expect(t.emittedFor).toEqual([ACCOUNT])
    expect(t.limits.lastStatusLineMs(ACCOUNT)).toBe(NOW)
    expect(t.limits.lastStatusLineMs(ACCOUNT_2)).toBeNull()
  })

  it('status: los límites se atribuyen a la cuenta del agente que los trae; sin agente se ignoran', () => {
    const t = setup()
    const resetsAt = NOW / 1000 + 3600
    const status = (used: number) => ({ rate_limits: { five_hour: { used_percentage: used, resets_at: resetsAt } } })
    t.router.onStatus({ agentHeader: AGENT, body: status(10) })
    t.router.onStatus({ agentHeader: AGENT_2, body: status(70) })
    t.router.onStatus({ agentHeader: null, body: status(99) })
    expect(t.limits.get(ACCOUNT).fiveHour?.usedPercentage).toBe(10)
    expect(t.limits.get(ACCOUNT_2).fiveHour?.usedPercentage).toBe(70)
    expect(t.emittedFor).toEqual([ACCOUNT, ACCOUNT_2])
  })

  it('status: el reparto de 5 h es por cuenta (la subida de una cuenta no se reparte a agentes de otra)', () => {
    const t = setup()
    const resetsAt = NOW / 1000 + 3600
    const status = (cost: number, used: number) => ({
      cost: { total_cost_usd: cost },
      rate_limits: { five_hour: { used_percentage: used, resets_at: resetsAt } }
    })
    t.router.onStatus({ agentHeader: AGENT, body: status(0.1, 10) }) // base de la cuenta 1
    t.router.onStatus({ agentHeader: AGENT_2, body: status(0.1, 50) }) // base de la cuenta 2
    t.router.onStatus({ agentHeader: AGENT_2, body: { cost: { total_cost_usd: 0.4 } } })
    t.router.onStatus({ agentHeader: AGENT, body: status(0.3, 12) })
    // Solo AGENT tenía coste pendiente en su cuenta: se lleva la subida entera de la cuenta 1.
    expect(t.shares).toEqual([[AGENT, 2]])
    t.router.onStatus({ agentHeader: AGENT_2, body: status(0.4, 53) })
    expect(t.shares).toEqual([
      [AGENT, 2],
      [AGENT_2, 3]
    ])
  })

  it('status: reparte la subida del 5 h entre los agentes con coste y la vuelca al agente', () => {
    const t = setup()
    const resetsAt = NOW / 1000 + 3600
    const status = (cost: number, used: number) => ({
      session_id: SESSION,
      cost: { total_cost_usd: cost },
      rate_limits: { five_hour: { used_percentage: used, resets_at: resetsAt } }
    })
    t.router.onStatus({ agentHeader: AGENT, body: status(0.1, 10) }) // base
    t.router.onStatus({ agentHeader: AGENT, body: status(0.3, 12.5) })
    expect(t.shares).toEqual([[AGENT, 2.5]])
    // Sin rate_limits: el coste se acumula, pero no se reparte nada.
    t.router.onStatus({ agentHeader: AGENT, body: { session_id: SESSION, cost: { total_cost_usd: 0.5 } } })
    expect(t.shares).toHaveLength(1)
    t.router.onStatus({ agentHeader: AGENT, body: status(0.5, 14) })
    expect(t.shares).toEqual([
      [AGENT, 2.5],
      [AGENT, 4]
    ])
  })

  it('hook: datos de subagente y resumen de la herramienta', () => {
    const t = setup()
    t.router.onHook('PreToolUse', {
      agentHeader: AGENT,
      body: {
        session_id: SESSION,
        agent_id: 'a1b2',
        agent_type: 'Explore',
        tool_name: 'Bash',
        tool_use_id: 'toolu_1',
        tool_input: { command: 'npm test\necho fin' }
      }
    })
    expect(t.hooks[0]?.[1]).toMatchObject({ agentId: 'a1b2', agentType: 'Explore', toolUseId: 'toolu_1', toolSummary: 'Bash npm test' })
  })

  it('status sin rate_limits no toca los límites', () => {
    const t = setup()
    t.router.onStatus({ agentHeader: AGENT, body: { model: { display_name: 'Haiku' } } })
    expect(t.emitted).toEqual([])
    expect(t.limits.get(ACCOUNT).updatedAt).toBeNull()
    expect(t.limits.find(ACCOUNT)).toBeNull()
  })
})

describe('createHookRouter: PermissionRequest retenido', () => {
  function setupHeld() {
    const hooks: [string, AgentHookEvent][] = []
    const opened: [string, HookPayload][] = []
    const reply = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }
    const deps: HookRouterDeps = {
      agents: {
        resolveAgentId: (header) => (header === AGENT ? AGENT : null),
        applyHook: (id, hook) => hooks.push([id, hook]),
        applyStatus: () => undefined,
        setLimitShare: () => undefined,
        accountOf: () => ACCOUNT
      },
      usage: { track: () => undefined, refresh: () => undefined },
      limits: new AccountLimits({ now: () => NOW }),
      emitRateLimits: () => undefined,
      requests: {
        open: (id, payload) => {
          opened.push([id, payload])
          return Promise.resolve(reply)
        }
      }
    }
    return { router: createHookRouter(deps), hooks, opened, reply }
  }
  const signal = new AbortController().signal
  const body = { session_id: SESSION, tool_name: 'Write', tool_input: { file_path: 'a' }, cwd: '/r' }

  it('aplica el hook (needs-input) y abre la petición con el payload; devuelve su respuesta', async () => {
    const t = setupHeld()
    const result = t.router.onHeldHook?.('PermissionRequest', { agentHeader: AGENT, body }, signal)
    await expect(Promise.resolve(result)).resolves.toEqual(t.reply)
    expect(t.hooks.map(([id, h]) => [id, h.event, h.toolName, h.toolInput])).toEqual([[AGENT, 'PermissionRequest', 'Write', { file_path: 'a' }]])
    expect(t.opened).toHaveLength(1)
    expect(t.opened[0]?.[1]).toMatchObject({ toolName: 'Write', toolInput: { file_path: 'a' }, cwd: '/r' })
  })

  it('agente desconocido o sin tool_name: null (204) sin abrir nada', () => {
    const t = setupHeld()
    expect(t.router.onHeldHook?.('PermissionRequest', { agentHeader: 'otro', body }, signal)).toBeNull()
    expect(t.router.onHeldHook?.('PermissionRequest', { agentHeader: AGENT, body: { session_id: SESSION } }, signal)).toBeNull()
    expect(t.opened).toEqual([])
  })

  it('sin `requests`, no hay onHeldHook: PermissionRequest va por onHook con 204 al momento', () => {
    expect(setup().router.onHeldHook).toBeUndefined()
  })
})

describe('parseStatusPayload', () => {
  it('effort.level (JSON real de la status line); sin effort pero con model → null; nada → undefined', () => {
    const real = { effort: { level: 'high' }, model: { id: 'claude-haiku-5-5', display_name: 'Haiku 5.5' } }
    expect(parseStatusPayload(real).effort).toBe('high')
    expect(parseStatusPayload({ effort: { level: 'turbo' }, model: {} }).effort).toBeNull()
    expect(parseStatusPayload({ model: { id: 'x' } }).effort).toBeNull()
    expect(parseStatusPayload({}).effort).toBeUndefined()
  })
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

describe('RateLimitsState: guardado y carga (1.0.3)', () => {
  const FIVE = { usedPercentage: 5, resetsAt: NOW / 1000 + 120 }
  const SEVEN = { usedPercentage: 9, resetsAt: NOW / 1000 + 7200 }

  it('guarda al cambiar y, sin cambios, como mucho cada persistEveryMs; restore conserva updatedAt', () => {
    let now = NOW
    const saved: RateLimits[] = []
    const s = new RateLimitsState(() => now, { onPersist: (l) => saved.push(l), persistEveryMs: 60_000 })
    s.update({ fiveHour: FIVE, sevenDay: SEVEN })
    now += 1000
    s.update({ fiveHour: FIVE, sevenDay: SEVEN })
    expect(saved).toHaveLength(1)
    now += 60_000
    s.update({ fiveHour: FIVE, sevenDay: SEVEN })
    expect(saved).toHaveLength(2)
    expect(saved[1]?.updatedAt).toBe(new Date(NOW + 61_000).toISOString())

    // Ida y vuelta: otro arranque ve lo guardado desde el primer momento, con su hora real.
    const next = new RateLimitsState(() => NOW + 62_000)
    next.restore(saved[1] as RateLimits)
    expect(next.get()).toEqual({ fiveHour: FIVE, sevenDay: SEVEN, updatedAt: new Date(NOW + 61_000).toISOString() })
  })

  it('una ventana vencida al cargar no se muestra', () => {
    const s = new RateLimitsState(() => NOW)
    s.restore({ fiveHour: { usedPercentage: 80, resetsAt: NOW / 1000 - 1 }, sevenDay: SEVEN, updatedAt: '2026-12-02T10:00:00.000Z' })
    expect(s.get()).toEqual({ fiveHour: null, sevenDay: SEVEN, updatedAt: '2026-12-02T10:00:00.000Z' })
    s.restore(null)
    expect(s.get().sevenDay).toEqual(SEVEN)
  })
})
