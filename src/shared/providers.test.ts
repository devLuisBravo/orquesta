import { TURN_FIELDS } from './turn'
import { describe, expect, it } from 'vitest'
import { CAP_INSTALL_GROK, hostCanInstall } from './protocol'
import {
  AGENT_EFFORT_LEVELS,
  AGENT_PERMISSION_MODES,
  agentProvider,
  DEFAULT_PROVIDER,
  GROK_EFFORT_LEVELS,
  GROK_PERMISSION_MODES,
  hostAcceptsProvider,
  isEffortLevel,
  isPermissionMode,
  isProviderId,
  missingCliMessage,
  PROVIDER_INFO,
  providerAcceptsEffort,
  providerAcceptsPermissionMode,
  providerLoginUrl,
  PROVIDERS,
  recordProvider,
  unknownProviderMessage
} from './providers'
import { AgentRecordSchema, LaunchRequestSchema, ProviderLoginUrlSchema } from './schemas'
import {
  ACCOUNT_PROVIDERS,
  EFFORT_LEVELS,
  isProviderInstallTask,
  MODEL_ALIASES,
  PERMISSION_MODES,
  PROVIDER_INSTALL_TASKS,
  SETUP_TASKS
} from './types'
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
  it('Claude y Grok; Claude es el predeterminado', () => {
    expect(PROVIDERS).toEqual(['claude', 'grok'])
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
      appendInstructions: 'file',
      orchestratorAgentFile: true,
      launchDefaults: true,
      inheritedAccount: true,
      login: 'browser',
      mouseCapture: false,
      dynamicModels: false,
      autoTitle: 'transcript',
      turn: TURN_FIELDS
    })
    expect(claude.models).toBe(MODEL_ALIASES)
    expect(claude.efforts).toBe(EFFORT_LEVELS)
    expect(claude.permissionModes).toBe(PERMISSION_MODES)
  })

  it('Grok: CLI, capacidades y catálogos (modelos dinámicos, sin acceptEdits)', () => {
    const grok = PROVIDER_INFO.grok
    expect(grok.cli).toBe('grok')
    expect(grok.name).toBe('Grok')
    expect(grok.capabilities).toEqual({
      hooks: true,
      heldPermissions: false,
      statusLine: true,
      rateLimits: false,
      fixedSessionId: true,
      resume: true,
      worktree: true,
      subagentsView: true,
      voice: false,
      appendInstructions: 'text',
      orchestratorAgentFile: false,
      launchDefaults: false,
      inheritedAccount: false,
      login: 'device-code',
      mouseCapture: true,
      dynamicModels: true,
      autoTitle: 'prompt',
      turn: TURN_FIELDS.filter((f) => f !== 'answerInApp')
    })
    expect(grok.models).toEqual([])
    expect(grok.efforts).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(grok.permissionModes).toEqual(['default', 'auto', 'dontAsk', 'bypassPermissions', 'plan'])
    expect(grok.permissionModes).not.toContain('acceptEdits')
  })

  it('los catálogos de cada proveedor caben en los comunes', () => {
    for (const id of PROVIDERS) {
      for (const e of PROVIDER_INFO[id].efforts) expect(AGENT_EFFORT_LEVELS).toContain(e)
      for (const m of PROVIDER_INFO[id].permissionModes) expect(AGENT_PERMISSION_MODES).toContain(m)
    }
    expect([...GROK_EFFORT_LEVELS]).toEqual([...AGENT_EFFORT_LEVELS])
    expect(GROK_PERMISSION_MODES).toContain('bypassPermissions')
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
    expect(isProviderId('grok')).toBe(true)
    expect(isProviderId('codex')).toBe(false)
    expect(isProviderId('toString')).toBe(false)
    expect(isProviderId(undefined)).toBe(false)
  })
})

describe('agentProvider', () => {
  it('sin provider (registros anteriores), Claude', () => {
    expect(agentProvider({})).toBe('claude')
    expect(agentProvider({ provider: null })).toBe('claude')
  })

  it('con provider, ese', () => {
    expect(agentProvider({ provider: 'claude' })).toBe('claude')
    expect(agentProvider({ provider: 'grok' })).toBe('grok')
  })
})

describe('recordProvider', () => {
  it('sin provider, Claude; uno conocido, ese', () => {
    expect(recordProvider(RECORD)).toBe('claude')
    expect(recordProvider({ ...RECORD, provider: 'grok' })).toBe('grok')
  })

  it('uno desconocido (de una versión más nueva) nunca es Claude', () => {
    expect(recordProvider({ ...RECORD, provider: 'codex' })).toBeNull()
    expect(unknownProviderMessage('codex')).toContain('codex')
  })
})

describe('catálogos por proveedor', () => {
  it('esfuerzo y permisos de Claude no admiten los de Grok', () => {
    expect(providerAcceptsEffort('claude', 'minimal')).toBe(false)
    expect(providerAcceptsEffort('grok', 'minimal')).toBe(true)
    expect(providerAcceptsEffort('claude', null)).toBe(true)
    expect(providerAcceptsPermissionMode('claude', 'bypassPermissions')).toBe(false)
    expect(providerAcceptsPermissionMode('grok', 'bypassPermissions')).toBe(true)
    expect(providerAcceptsPermissionMode('grok', 'acceptEdits')).toBe(false)
    expect(isEffortLevel('none')).toBe(false)
    expect(isEffortLevel('high')).toBe(true)
    expect(isPermissionMode('bypassPermissions')).toBe(false)
  })

  it('mensaje de CLI que falta, por proveedor', () => {
    expect(missingCliMessage('grok')).toBe('No se encontró el ejecutable de grok. Instala Grok y reinicia Orquesta.')
    expect(missingCliMessage('claude')).toContain('claude')
  })
})

describe('providerLoginUrl', () => {
  it('solo https de los hosts de inicio de sesión del proveedor', () => {
    const url = 'https://accounts.x.ai/oauth2/device?user_code=ABCD-EFGH'
    expect(providerLoginUrl('grok', url)).toBe(url)
    expect(providerLoginUrl('claude', url)).toBeNull()
    // Claude: claude.ai, claude.com y anthropic.com (y sus subdominios).
    expect(providerLoginUrl('claude', 'https://claude.ai/oauth/authorize?code=true')).toBe('https://claude.ai/oauth/authorize?code=true')
    expect(providerLoginUrl('claude', 'https://console.anthropic.com/login')).toBe('https://console.anthropic.com/login')
    expect(providerLoginUrl('claude', 'https://claude.com/x')).toBe('https://claude.com/x')
    expect(providerLoginUrl('claude', 'https://notclaude.ai/x')).toBeNull()
    expect(providerLoginUrl('grok', 'https://claude.ai/x')).toBeNull()
    expect(providerLoginUrl('grok', 'http://accounts.x.ai/oauth2/device')).toBeNull()
    expect(providerLoginUrl('grok', 'https://evil.example/x.ai')).toBeNull()
    expect(providerLoginUrl('grok', 'https://user:pw@accounts.x.ai/')).toBeNull()
    expect(providerLoginUrl('grok', 'https://accounts.x.ai:444/')).toBeNull()
    expect(ProviderLoginUrlSchema.safeParse(url).success).toBe(true)
    expect(ProviderLoginUrlSchema.safeParse('https://github.com/login/device').success).toBe(false)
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
    expect(AgentRecordSchema.parse({ ...RECORD, provider: 'grok', effort: 'minimal' }).provider).toBe('grok')
  })

  it('un registro con un provider desconocido también lo conserva (no se trata como Claude)', () => {
    expect(AgentRecordSchema.parse({ ...RECORD, provider: 'codex' }).provider).toBe('codex')
    expect(AgentRecordSchema.safeParse({ ...RECORD, provider: 'NO VALE' }).success).toBe(false)
  })

  it('LaunchRequest: provider opcional y solo de los conocidos', () => {
    const base = { projectPath: 'C:\\dev\\a', title: 'Agente', kind: 'claude', worktree: false }
    expect(LaunchRequestSchema.safeParse(base).success).toBe(true)
    expect(LaunchRequestSchema.safeParse({ ...base, provider: 'claude' }).success).toBe(true)
    expect(LaunchRequestSchema.safeParse({ ...base, provider: 'grok' }).success).toBe(true)
    expect(LaunchRequestSchema.safeParse({ ...base, provider: 'codex' }).success).toBe(false)
  })

  it('LaunchRequest: esfuerzo y permisos según el proveedor', () => {
    const base = { projectPath: 'C:\\dev\\a', title: 'Agente', kind: 'claude', worktree: false }
    expect(LaunchRequestSchema.safeParse({ ...base, effort: 'minimal' }).success).toBe(false)
    expect(LaunchRequestSchema.safeParse({ ...base, permissionMode: 'bypassPermissions' }).success).toBe(false)
    expect(LaunchRequestSchema.safeParse({ ...base, provider: 'grok', effort: 'minimal' }).success).toBe(true)
    expect(LaunchRequestSchema.safeParse({ ...base, provider: 'grok', permissionMode: 'bypassPermissions' }).success).toBe(true)
    expect(LaunchRequestSchema.safeParse({ ...base, provider: 'grok', permissionMode: 'acceptEdits' }).success).toBe(false)
  })
})

describe('instalar la CLI de cada proveedor', () => {
  it('una tarea por proveedor, de las de `setup:run`; las demás no son de instalar', () => {
    expect(PROVIDER_INSTALL_TASKS).toEqual({ claude: 'install-claude', grok: 'install-grok' })
    for (const task of Object.values(PROVIDER_INSTALL_TASKS)) {
      expect(SETUP_TASKS).toContain(task)
      expect(isProviderInstallTask(task)).toBe(true)
    }
    expect(isProviderInstallTask('login')).toBe(false)
    expect(isProviderInstallTask('install-gh')).toBe(false)
  })

  it('hostCanInstall: Claude siempre; Grok solo con CAP_INSTALL_GROK', () => {
    expect(hostCanInstall('claude', undefined)).toBe(true)
    expect(hostCanInstall('grok', undefined)).toBe(false)
    expect(hostCanInstall('grok', [CAP_INSTALL_GROK])).toBe(true)
  })
})
