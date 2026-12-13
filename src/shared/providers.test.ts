import { describe, expect, it } from 'vitest'
import {
  agentProvider,
  DEFAULT_PROVIDER,
  hostAcceptsProvider,
  isProviderId,
  PROVIDER_INFO,
  PROVIDERS
} from './providers'
import { AgentRecordSchema, LaunchRequestSchema } from './schemas'
import { ACCOUNT_PROVIDERS, EFFORT_LEVELS, MODEL_ALIASES, PERMISSION_MODES } from './types'
import type { AgentRecord } from './types'

const RECORD: AgentRecord = {
  id: 'aaaaaaaa-2222-4333-8444-555555555555',
  title: 'Agente',
  projectPath: 'C:\\dev\\a',
  kind: 'claude',
  agentName: null,
  worktree: null,
  branch: 'main',
  model: null,
  effort: null,
  permissionMode: null,
  createdAt: '2026-12-13T10:00:00.000Z',
  lastStatus: 'closed'
}

describe('providers', () => {
  it('Claude es el único y el predeterminado', () => {
    expect(PROVIDERS).toEqual(['claude'])
    expect(DEFAULT_PROVIDER).toBe('claude')
  })

  it('cada proveedor tiene su información, con su propio id', () => {
    for (const id of PROVIDERS) expect(PROVIDER_INFO[id].id).toBe(id)
    expect(Object.keys(PROVIDER_INFO).sort()).toEqual([...PROVIDERS].sort())
  })

  it('Claude: CLI, capacidades y los catálogos de siempre', () => {
    const claude = PROVIDER_INFO.claude
    expect(claude.cli).toBe('claude')
    expect(claude.name).toBe('Claude Code')
    expect(claude.capabilities).toEqual({
      hooks: true,
      heldPermissions: true,
      statusLine: true,
      rateLimits: true,
      fixedSessionId: true,
      resume: true,
      worktree: true,
      subagentsView: true,
      voice: true,
      appendInstructions: 'file'
    })
    expect(claude.models).toBe(MODEL_ALIASES)
    expect(claude.efforts).toBe(EFFORT_LEVELS)
    expect(claude.permissionModes).toBe(PERMISSION_MODES)
  })

  it('los catálogos se siguen exportando desde types con sus valores', () => {
    expect(MODEL_ALIASES).toEqual(['sonnet', 'opus', 'haiku', 'fable'])
    expect(EFFORT_LEVELS).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(PERMISSION_MODES).toEqual(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'])
  })

  it('ACCOUNT_PROVIDERS sale de PROVIDERS', () => {
    expect(ACCOUNT_PROVIDERS).toBe(PROVIDERS)
  })

  it('isProviderId', () => {
    expect(isProviderId('claude')).toBe(true)
    expect(isProviderId('grok')).toBe(false)
    expect(isProviderId('toString')).toBe(false)
    expect(isProviderId(undefined)).toBe(false)
  })
})

describe('agentProvider', () => {
  it('sin provider (registros anteriores), Claude', () => {
    expect(agentProvider(RECORD)).toBe('claude')
    expect(agentProvider({})).toBe('claude')
    expect(agentProvider({ provider: null })).toBe('claude')
  })

  it('con provider, ese', () => {
    expect(agentProvider({ ...RECORD, provider: 'claude' })).toBe('claude')
  })
})

describe('hostAcceptsProvider', () => {
  it('un anfitrión sin lista (antiguo) solo acepta Claude', () => {
    expect(hostAcceptsProvider(undefined, 'claude')).toBe(true)
    expect(hostAcceptsProvider(null, 'claude')).toBe(true)
  })

  it('con lista, Claude siempre (el anfitrión dice si falta su CLI)', () => {
    expect(hostAcceptsProvider([], 'claude')).toBe(true)
    expect(hostAcceptsProvider([{ id: 'claude', version: null }], 'claude')).toBe(true)
  })
})

describe('esquemas con provider', () => {
  it('un registro sin provider valida y queda sin él', () => {
    const parsed = AgentRecordSchema.parse(RECORD)
    expect(parsed).toEqual(RECORD)
    expect('provider' in parsed).toBe(false)
  })

  it('un registro con provider conocido lo conserva', () => {
    expect(AgentRecordSchema.parse({ ...RECORD, provider: 'claude' }).provider).toBe('claude')
  })

  it('LaunchRequest: provider opcional y solo de los conocidos', () => {
    const base = { projectPath: 'C:\\dev\\a', title: 'Agente', kind: 'claude', worktree: false }
    expect(LaunchRequestSchema.safeParse(base).success).toBe(true)
    expect(LaunchRequestSchema.safeParse({ ...base, provider: 'claude' }).success).toBe(true)
    expect(LaunchRequestSchema.safeParse({ ...base, provider: 'grok' }).success).toBe(false)
  })
})
