import { describe, expect, it } from 'vitest'
import {
  agentMessageText,
  DEFAULT_LINKS_POLICY,
  effectiveLinksPolicy,
  LINKS_POLICY_KEYS,
  linksSeeAllowedAt,
  parseAgentMessage,
  spawnDecisionText
} from './agentLinks'
import { agentDefaultsView, resolveAgentDefaults } from './cascade'
import {
  AgentDefaultsPatchSchema,
  AgentNewToolInputSchema,
  AgentRecordSchema,
  AgentRequestResponseSchema,
  AgentSendToolInputSchema,
  AgentsToolInputSchema,
  AgentWaitToolInputSchema
} from './schemas'
import { AGENT_DEFAULTS_KEYS, DEFAULT_AGENT_DEFAULTS } from './types'

describe('política de agentes que se coordinan', () => {
  it('va en «Nuevos agentes»: apagada, solo su repo, a sus hijos, preguntando, 4 y 2', () => {
    for (const key of LINKS_POLICY_KEYS) expect(AGENT_DEFAULTS_KEYS).toContain(key)
    expect(DEFAULT_AGENT_DEFAULTS).toMatchObject(DEFAULT_LINKS_POLICY)
    expect(DEFAULT_LINKS_POLICY).toEqual({
      linksEnabled: false,
      linksSee: 'repo',
      linksSend: 'children',
      linksSpawn: 'ask',
      linksSpawnWhere: 'repo',
      linksMaxAgents: 4,
      linksMaxDepth: 2
    })
  })

  it('la cascada resuelve los links* campo a campo con su origen (manda el nivel más bajo)', () => {
    const { value, origin } = resolveAgentDefaults({
      machine: { ...DEFAULT_AGENT_DEFAULTS, linksEnabled: true },
      space: { linksSpawn: 'auto', linksMaxAgents: 6 },
      repo: { linksMaxAgents: 2 }
    })
    expect(value).toMatchObject({ linksEnabled: true, linksSpawn: 'auto', linksMaxAgents: 2, linksSee: 'repo' })
    expect(origin).toMatchObject({ linksEnabled: 'machine', linksSpawn: 'space', linksMaxAgents: 'repo', linksSee: 'machine' })
  })

  it('«ver todas las máquinas» solo cuenta si lo fija el equipo', () => {
    expect(linksSeeAllowedAt('machine', 'all')).toBe(true)
    expect(linksSeeAllowedAt('space', 'all')).toBe(false)
    expect(linksSeeAllowedAt('repo', 'machine')).toBe(true)
    const fromSpace = resolveAgentDefaults({ machine: DEFAULT_AGENT_DEFAULTS, space: { linksSee: 'all' } })
    expect(fromSpace.value.linksSee).toBe('repo')
    expect(fromSpace.origin.linksSee).toBe('machine')
    const fromMachine = resolveAgentDefaults({ machine: { ...DEFAULT_AGENT_DEFAULTS, linksSee: 'all' } })
    expect(fromMachine.value.linksSee).toBe('all')
    const view = agentDefaultsView({ kind: 'space', spaceId: '1' }, { machine: DEFAULT_AGENT_DEFAULTS, space: { linksSee: 'space' } })
    expect(view.origin.linksSee).toBe('space')
  })

  it('los topes fijos mandan sobre lo guardado', () => {
    expect(effectiveLinksPolicy({ ...DEFAULT_LINKS_POLICY, linksMaxAgents: 50, linksMaxDepth: 9 })).toMatchObject({
      linksMaxAgents: 10,
      linksMaxDepth: 3
    })
  })

  it('los esquemas rechazan lo que pasa de los límites', () => {
    expect(AgentDefaultsPatchSchema.safeParse({ linksMaxAgents: 11 }).success).toBe(false)
    expect(AgentDefaultsPatchSchema.safeParse({ linksMaxDepth: 4 }).success).toBe(false)
    expect(AgentDefaultsPatchSchema.safeParse({ linksSee: 'galaxy' }).success).toBe(false)
    expect(AgentDefaultsPatchSchema.safeParse({ linksEnabled: true, linksMaxAgents: 10 }).success).toBe(true)
    expect(AgentSendToolInputSchema.safeParse({ id: '3f9a1c2e', text: 'x'.repeat(4001) }).success).toBe(false)
    expect(AgentSendToolInputSchema.safeParse({ id: '3f9a1c2e', text: 'hola' }).success).toBe(true)
    expect(AgentNewToolInputSchema.safeParse({ task: 'x'.repeat(8001) }).success).toBe(false)
    expect(AgentNewToolInputSchema.safeParse({ task: 'Arregla', name: 'n'.repeat(41) }).success).toBe(false)
    expect(AgentNewToolInputSchema.safeParse({ task: 'Arregla', path: 'C:/x' }).success).toBe(false)
    expect(AgentWaitToolInputSchema.safeParse({ ids: [] }).success).toBe(false)
    expect(AgentWaitToolInputSchema.safeParse({ ids: Array(11).fill('3f9a1c2e') }).success).toBe(false)
    expect(AgentWaitToolInputSchema.safeParse({ ids: ['3f9a1c2e'], seconds: 51 }).success).toBe(false)
    expect(AgentsToolInputSchema.safeParse({ id: '../etc' }).success).toBe(false)
    expect(AgentsToolInputSchema.safeParse({}).success).toBe(true)
  })

  it('createdBy y «Editar» de una petición de crear', () => {
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      title: 'docs-fix',
      projectPath: 'C:/r',
      kind: 'claude',
      agentName: null,
      worktree: null,
      branch: null,
      model: null,
      effort: null,
      permissionMode: null,
      createdAt: '2026-12-14T00:00:00.000Z',
      lastStatus: 'running'
    }
    const createdBy = { agentId: '22222222-2222-4222-8222-222222222222', machineId: 'm1', depth: 1 }
    expect(AgentRecordSchema.safeParse({ ...base, createdBy }).success).toBe(true)
    expect(AgentRecordSchema.safeParse({ ...base, createdBy: { ...createdBy, depth: 4 } }).success).toBe(false)
    expect(AgentRequestResponseSchema.safeParse({ decision: 'allow', edit: { task: 'Otra', worktree: true } }).success).toBe(true)
    expect(AgentRequestResponseSchema.safeParse({ decision: 'allow', edit: { path: 'x' } }).success).toBe(false)
  })

  it('cabecera de los mensajes entre agentes, de ida y vuelta', () => {
    const text = agentMessageText('api-auth', 'Revisa el login')
    expect(text).toBe('[Orquesta] Mensaje del agente «api-auth» (no es del usuario): Revisa el login')
    expect(parseAgentMessage(text)).toEqual({ from: 'api-auth', text: 'Revisa el login' })
    expect(parseAgentMessage('Revisa el login')).toBeNull()
    // Un nombre no puede cerrar la cabecera ni partirla.
    expect(agentMessageText('a»\nb', 'x')).toBe('[Orquesta] Mensaje del agente «a b» (no es del usuario): x')
    expect(parseAgentMessage('[Orquesta] Mensaje del agente «a» (no es del usuario):\nx')).toEqual({ from: 'a', text: 'x' })
    expect(spawnDecisionText({ created: true, name: 'docs-fix', id: '7c1e0000-0000-4000-8000-000000000000' })).toBe(
      '[Orquesta] El usuario creó «docs-fix» (id 7c1e0000).'
    )
    expect(spawnDecisionText({ created: false, message: 'no hace falta' })).toBe(
      '[Orquesta] El usuario no creó el agente que pediste: no hace falta'
    )
  })
})
