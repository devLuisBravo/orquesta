import { describe, expect, it } from 'vitest'
import { DEFAULT_ASSIST_CONFIG, findGrant, grantExpired, grantScopeCovers, localDay } from './assist'
import type { AssistAction, AssistConfig, AssistGrant, AssistTarget } from './assist'
import {
  AgentAnswerToolInputSchema,
  AgentControlToolInputSchema,
  AssistConfigPatchSchema,
  AssistGrantInputSchema,
  ClaudeRuleSchema,
  normalizeAssistConfig,
  RelayArgsSchemas,
  RelayRequestSchema
} from './assistSchemas'
import { hostInvokeArgSchemas } from './schemas'
import { HOST_INVOKE } from './ipc'

const SPACE = '11111111-1111-4111-8111-111111111111'
const target: AssistTarget = { machineId: 'torre', machine: 'torre', agentId: 'a', title: 'web', where: 'torre › self › web' }

function grant(partial: Partial<AssistGrant>): AssistGrant {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Reanudar y dormir',
    action: 'control',
    controls: ['sleep', 'resume'],
    scope: { machineId: 'torre', machineName: 'torre', spaceId: null, spaceName: null, repo: null },
    maxNew: null,
    expiresAt: null,
    createdAt: '2026-12-15T00:00:00.000Z',
    ...partial
  }
}

const act = (grants: AssistGrant[]): AssistConfig => ({ ...DEFAULT_ASSIST_CONFIG, level: 'act', grants })
const place = { machineId: 'torre', spaceId: SPACE, repo: 'web' }

describe('findGrant', () => {
  const resume: AssistAction = { kind: 'control', target, action: 'resume', name: null }

  it('solo en nivel «act», sin pausa y con un permiso que lo cubre', () => {
    const g = grant({})
    expect(findGrant(act([g]), resume, place, 0)?.id).toBe(g.id)
    expect(findGrant({ ...act([g]), level: 'propose' }, resume, place, 0)).toBeNull()
    expect(findGrant({ ...act([g]), paused: true }, resume, place, 0)).toBeNull()
    expect(findGrant(act([g]), { ...resume, action: 'close' }, place, 0)).toBeNull()
  })

  it('agent_answer y las reglas nunca, aunque un permiso diga lo contrario', () => {
    const answer: AssistAction = {
      kind: 'answer',
      target,
      requestId: 'r',
      requestTitle: 'Bash',
      answer: 'allow',
      option: null,
      text: null
    }
    const forced = grant({ action: 'answer' as never, controls: [] })
    expect(findGrant(act([forced]), answer, place, 0)).toBeNull()
  })

  it('cerrar un agente que te necesita, nunca solo', () => {
    const g = grant({ controls: ['close'] })
    const close: AssistAction = { kind: 'control', target, action: 'close', name: null }
    expect(findGrant(act([g]), close, place, 0)).not.toBeNull()
    expect(findGrant(act([g]), close, place, 0, { targetNeedsYou: true })).toBeNull()
  })

  it('caducidad y ámbito (máquina, space y repo)', () => {
    expect(grantExpired({ expiresAt: '2026-01-01T00:00:00.000Z' }, Date.parse('2026-02-01'))).toBe(true)
    expect(grantExpired({ expiresAt: null }, Date.now())).toBe(false)
    const expired = grant({ expiresAt: '2026-01-01T00:00:00.000Z' })
    expect(findGrant(act([expired]), resume, place, Date.parse('2026-02-01'))).toBeNull()
    const scope = { machineId: 'torre', machineName: 'torre', spaceId: SPACE, spaceName: 'self', repo: 'web' }
    expect(grantScopeCovers(scope, place)).toBe(true)
    expect(grantScopeCovers(scope, { ...place, repo: 'api' })).toBe(false)
    expect(grantScopeCovers(scope, { ...place, machineId: 'portatil' })).toBe(false)
    expect(grantScopeCovers({ ...scope, repo: null }, { ...place, repo: 'api' })).toBe(true)
  })
})

describe('esquemas de Assist', () => {
  it('un permiso de control necesita acciones; los demás, ninguna', () => {
    const base = {
      name: 'x',
      scope: { machineId: 'torre', machineName: 'torre', spaceId: null, spaceName: null, repo: null },
      maxNew: null,
      expiresAt: null
    }
    expect(AssistGrantInputSchema.safeParse({ ...base, action: 'control', controls: [] }).success).toBe(false)
    expect(AssistGrantInputSchema.safeParse({ ...base, action: 'control', controls: ['resume'] }).success).toBe(true)
    expect(AssistGrantInputSchema.safeParse({ ...base, action: 'send', controls: ['resume'] }).success).toBe(false)
    expect(AssistGrantInputSchema.safeParse({ ...base, action: 'answer', controls: [] }).success).toBe(false)
  })

  it('configurar no toca permisos ni pausa', () => {
    expect(AssistConfigPatchSchema.safeParse({ level: 'act' }).success).toBe(true)
    expect(AssistConfigPatchSchema.safeParse({ paused: true }).success).toBe(false)
    expect(AssistConfigPatchSchema.safeParse({ grants: [] }).success).toBe(false)
  })

  it('lo guardado se normaliza: lo raro vuelve a su valor y los permisos malos se descartan', () => {
    const c = normalizeAssistConfig({ enabled: true, level: 'god', grants: [grant({}), { bad: 1 }], extra: 1 })
    expect(c.enabled).toBe(true)
    expect(c.level).toBe('propose')
    expect(c.grants).toHaveLength(1)
    expect(normalizeAssistConfig(null)).toEqual(DEFAULT_ASSIST_CONFIG)
  })

  it('herramientas propias: option y name cuando tocan; reglas en una línea', () => {
    expect(AgentAnswerToolInputSchema.safeParse({ id: '3f9a1c2e', answer: 'option' }).success).toBe(false)
    expect(AgentAnswerToolInputSchema.safeParse({ id: '3f9a1c2e', answer: 'allow' }).success).toBe(true)
    expect(AgentControlToolInputSchema.safeParse({ id: '3f9a1c2e', action: 'rename' }).success).toBe(false)
    expect(AgentControlToolInputSchema.safeParse({ id: '3f9a1c2e', action: 'delete' }).success).toBe(false)
    expect(ClaudeRuleSchema.safeParse('Bash(npm test)').success).toBe(true)
    expect(ClaudeRuleSchema.safeParse('Bash(npm test)\nBash(rm -rf /)').success).toBe(false)
  })

  it('relé: lista cerrada de operaciones y argumentos estrictos', () => {
    expect(RelayRequestSchema.safeParse({ id: 1, machineId: 'torre', op: 'delete', args: {} }).success).toBe(false)
    expect(RelayRequestSchema.safeParse({ id: 1, machineId: '', op: 'list', args: {} }).success).toBe(true)
    expect(RelayArgsSchemas.control.safeParse({ agentId: SPACE, action: 'close', name: null }).success).toBe(true)
    expect(RelayArgsSchemas.list.safeParse({ path: 'C:/' }).success).toBe(false)
  })

  it('los canales no aceptan rutas ni claves de más', () => {
    expect(hostInvokeArgSchemas[HOST_INVOKE.assistSend].safeParse(['hola']).success).toBe(true)
    expect(hostInvokeArgSchemas[HOST_INVOKE.assistSend].safeParse(['']).success).toBe(false)
    expect(hostInvokeArgSchemas[HOST_INVOKE.assistRespond].safeParse([SPACE, 'do', { text: 'x' }]).success).toBe(true)
    expect(hostInvokeArgSchemas[HOST_INVOKE.assistRespond].safeParse([SPACE, 'do', { path: 'x' }]).success).toBe(false)
  })

  it('localDay', () => {
    expect(localDay(new Date(2026, 11, 5, 23, 59))).toBe('2026-12-05')
  })
})
