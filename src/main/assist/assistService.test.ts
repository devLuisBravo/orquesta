import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_ASSIST_CONFIG } from '@shared/assist'
import type { AssistConfig, AssistSession } from '@shared/assist'
import type { AgentInfo, AgentRecord } from '@shared/types'
import { ASSIST_OFF_MESSAGE, ASSIST_TRUST_MESSAGE, AssistService } from './assistService'

const ID1 = '11111111-1111-4111-8111-111111111111'
const ID2 = '22222222-2222-4222-8222-222222222222'

function info(id: string, status: AgentInfo['runtime']['status'] = 'running', activity = 'idle'): AgentInfo {
  return {
    record: { id, title: 'Assist', kind: 'assist' } as AgentRecord,
    runtime: { status, activity } as AgentInfo['runtime']
  } as AgentInfo
}

function setup(options: { day?: Date; enabled?: boolean; diary?: { day: string; text: string } | null } = {}) {
  let config: AssistConfig = { ...DEFAULT_ASSIST_CONFIG, enabled: options.enabled ?? true }
  let session: AssistSession = { agentId: null, day: null }
  const records = new Map<string, AgentRecord>()
  const live = new Set<string>()
  let nextId = ID1
  let now = options.day ?? new Date(2026, 11, 15, 10)
  const delivered: [string, string, string | null][] = []
  const archived: string[] = []
  const launched: string[] = []
  const resumed: string[] = []
  const emitted: unknown[] = []
  const commits: string[] = []
  const service: AssistService = new AssistService({
    store: {
      getAssist: () => structuredClone(config),
      setAssist: (c) => (config = structuredClone(c)),
      getAssistSession: () => ({ ...session }),
      setAssistSession: (s) => (session = { ...s }),
      getAgent: (id) => records.get(id)
    },
    manager: {
      has: (id) => records.has(id),
      get: (id) => info(id),
      isLive: (id) => live.has(id),
      deliverMessage: (id, text, from) => {
        delivered.push([id, text, from])
        return { sent: true }
      },
      close: async (id) => {
        live.delete(id)
        return info(id, 'closed')
      }
    },
    folder: {
      ensure: async () => undefined,
      commitNotes: async (m) => {
        commits.push(m)
      },
      previousDiary: async () => options.diary ?? null
    },
    accountProvider: (id) => (id === ID2 ? 'grok' : 'claude'),
    launch: async (_c, prompt) => {
      const id = nextId
      nextId = ID2
      records.set(id, { id } as AgentRecord)
      live.add(id)
      launched.push(prompt)
      return info(id)
    },
    resume: async (id) => {
      live.add(id)
      resumed.push(service.takeResumePrompt() ?? '')
      return info(id)
    },
    archive: (id) => {
      archived.push(id)
      const r = records.get(id)
      if (r) r.archivedAt = 'x'
    },
    emit: (s) => emitted.push(s),
    now: () => now
  })
  return {
    service,
    delivered,
    archived,
    launched,
    resumed,
    emitted,
    commits,
    live,
    session: () => session,
    config: () => config,
    setNow: (d: Date) => (now = d)
  }
}

describe('AssistService', () => {
  it('apagado no conversa', async () => {
    const t = setup({ enabled: false })
    await expect(t.service.send('hola')).rejects.toThrow(ASSIST_OFF_MESSAGE)
  })

  it('el primer mensaje abre la conversación del día; los siguientes van a ella', async () => {
    const t = setup()
    await t.service.send('hola')
    expect(t.launched).toEqual(['hola'])
    expect(t.session()).toEqual({ agentId: ID1, day: '2026-12-15' })
    await t.service.send('¿qué hay?')
    expect(t.delivered).toEqual([[ID1, '¿qué hay?', null]])
    expect(t.launched).toHaveLength(1)
  })

  it('dormida el mismo día, se reanuda con el mensaje', async () => {
    const t = setup()
    await t.service.send('hola')
    t.live.clear()
    await t.service.send('sigue')
    expect(t.resumed).toEqual(['sigue'])
    expect(t.launched).toHaveLength(1)
  })

  it('otro día: cierra y archiva la anterior, guarda las notas y abre otra con el diario', async () => {
    const t = setup({ diary: { day: '2026-12-15', text: 'Revisamos web.' } })
    await t.service.send('hola')
    t.setNow(new Date(2026, 11, 16, 9))
    await t.service.send('buenos días')
    expect(t.archived).toEqual([ID1])
    expect(t.live.has(ID1)).toBe(false)
    expect(t.commits).toEqual(['Notas 2026-12-15'])
    expect(t.launched[1]).toContain('Diario del 2026-12-15:\nRevisamos web.')
    expect(t.launched[1]?.endsWith('buenos días')).toBe(true)
    expect(t.session()).toEqual({ agentId: ID2, day: '2026-12-16' })
  })

  it('«Nueva conversación» y cambiar de IA cierran la de hoy', async () => {
    const t = setup()
    await t.service.send('hola')
    await t.service.newConversation()
    expect(t.archived).toEqual([ID1])
    expect(t.session().agentId).toBeNull()
    await t.service.send('otra')
    await t.service.configure({ model: 'sonnet' })
    expect(t.archived).toEqual([ID1, ID2])
  })

  it('una cuenta de otra IA no vale', async () => {
    const t = setup()
    await expect(t.service.configure({ accountId: ID2 })).rejects.toThrow()
    await t.service.configure({ provider: 'grok', accountId: ID2 })
    expect(t.config().provider).toBe('grok')
  })

  it('el diálogo de confianza bloquea los mensajes hasta que empieza a trabajar', async () => {
    const t = setup()
    await t.service.send('hola')
    t.service.onAgentData(ID1, '\x1b[2mQuick safety check:\x1b[0m Is this a project you created')
    expect(t.service.state().needsTrust).toBe(true)
    await expect(t.service.send('¿estás?')).rejects.toThrow(ASSIST_TRUST_MESSAGE)
    t.service.onAgentUpdate(info(ID1, 'running', 'working'))
    expect(t.service.state().needsTrust).toBe(false)
  })

  it('pausa y permisos se guardan; un permiso malo se rechaza', () => {
    const t = setup()
    t.service.pause(true)
    expect(t.config().paused).toBe(true)
    const state = t.service.addGrant({
      name: 'Reanudar',
      action: 'control',
      controls: ['resume'],
      scope: { machineId: 'torre', machineName: 'torre', spaceId: null, spaceName: null, repo: null },
      maxNew: null,
      expiresAt: null
    })
    expect(state.config.grants).toHaveLength(1)
    expect(() =>
      t.service.addGrant({ ...state.config.grants[0]!, action: 'answer' as never, controls: [] })
    ).toThrow()
    t.service.revokeGrant(state.config.grants[0]!.id)
    expect(t.config().grants).toHaveLength(0)
  })

  it('agent:deliver: con la cabecera de Assist y nunca a Assist', async () => {
    const t = setup()
    await t.service.send('hola')
    t.service.deliver(ID2, 'mira esto')
    expect(t.delivered.at(-1)).toEqual([ID2, 'mira esto', 'Assist'])
    expect(() => t.service.deliver(ID1, 'x')).toThrow()
  })

  it('los mensajes van en serie (dos seguidos no abren dos conversaciones)', async () => {
    const t = setup()
    const spy = vi.fn()
    await Promise.all([t.service.send('a').then(spy), t.service.send('b').then(spy)])
    expect(t.launched).toEqual(['a'])
    expect(t.delivered).toEqual([[ID1, 'b', null]])
  })
})
