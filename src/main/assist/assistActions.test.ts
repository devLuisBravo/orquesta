import { describe, expect, it } from 'vitest'
import { DEFAULT_ASSIST_CONFIG } from '@shared/assist'
import type { AssistAction, AssistConfig, AssistGrant, AssistTarget } from '@shared/assist'
import type { AgentInfo, AgentRequestResponse, LaunchRequest } from '@shared/types'
import { AssistActions } from './assistActions'
import type { AssistExecution } from './assistActions'
import { createAssistExecutor, UNREACHABLE_MESSAGE } from './assistExecutor'

const T0 = Date.parse('2026-12-15T10:00:00Z')
const AGENT = '33333333-3333-4333-8333-333333333333'
const target: AssistTarget = { machineId: 'm1', machine: 'torre', agentId: AGENT, title: 'web', where: 'torre › self › web' }
const place = { machineId: 'm1', spaceId: null, repo: 'web' }
const send: AssistAction = { kind: 'send', target, text: 'hola' }
const resume: AssistAction = { kind: 'control', target, action: 'resume', name: null }
const answer: AssistAction = {
  kind: 'answer',
  target,
  requestId: 'r1',
  requestTitle: 'Bash: npm test',
  answer: 'allow',
  option: null,
  text: null
}

function grant(partial: Partial<AssistGrant> = {}): AssistGrant {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Escribir a web',
    action: 'send',
    controls: [],
    scope: { machineId: 'm1', machineName: 'torre', spaceId: null, spaceName: null, repo: 'web' },
    maxNew: null,
    expiresAt: null,
    createdAt: new Date(T0).toISOString(),
    ...partial
  }
}

function setup(config: Partial<AssistConfig> = {}, fail: string | null = null) {
  let now = T0
  let n = 0
  const cfg: AssistConfig = { ...DEFAULT_ASSIST_CONFIG, ...config }
  const executed: AssistAction[] = []
  let changes = 0
  const live = new Set<string>()
  const actions = new AssistActions({
    config: () => cfg,
    executor: {
      async execute(action): Promise<AssistExecution> {
        if (fail) throw new Error(fail)
        executed.push(action)
        if (action.kind === 'new') {
          const id = `55555555-5555-4555-8555-00000000000${++n}`
          live.add(id)
          return { result: 'Creado', undo: null, createdId: id }
        }
        if (action.kind === 'control' && action.action === 'resume') {
          return { result: 'Reanudado', undo: { kind: 'control', target, action: 'sleep' } }
        }
        return { result: 'ok', undo: null }
      }
    },
    changed: () => changes++,
    isLive: (_m, id) => live.has(id),
    now: () => now
  })
  return { actions, executed, cfg, live, changes: () => changes, setNow: (t: number) => (now = t) }
}

describe('AssistActions', () => {
  it('nivel «Propone»: todo es propuesta y nada se hace hasta [Hacer]', async () => {
    const t = setup()
    expect(await t.actions.request(send, place, { targetNeedsYou: false })).toEqual({ status: 'proposed', n: 1 })
    expect(t.executed).toEqual([])
    const [p] = t.actions.proposals()
    expect(p?.state).toBe('pending')
    await t.actions.respond(p!.id, 'do', { text: 'hola, editado' })
    expect(t.executed).toEqual([{ ...send, text: 'hola, editado' }])
    expect(t.actions.proposals()[0]?.state).toBe('done')
    expect(t.actions.activity()[0]).toMatchObject({ ok: true, by: { kind: 'approved', proposalN: 1 } })
    await expect(t.actions.respond(p!.id, 'do')).rejects.toThrow(/ya no existe/)
  })

  it('[No] la descarta sin hacer nada', async () => {
    const t = setup()
    await t.actions.request(send, place, { targetNeedsYou: false })
    await t.actions.respond(t.actions.proposals()[0]!.id, 'no')
    expect(t.executed).toEqual([])
    expect(t.actions.proposals()[0]?.state).toBe('rejected')
  })

  it('nivel 2: lo que cubre un permiso se hace ya; lo demás, propuesta', async () => {
    const t = setup({ level: 'act', grants: [grant()] })
    expect(await t.actions.request(send, place, { targetNeedsYou: false })).toEqual({ status: 'done', result: 'ok' })
    expect(t.actions.activity()[0]?.by).toEqual({ kind: 'grant', grantId: grant().id, grantName: 'Escribir a web' })
    expect(await t.actions.request(send, { ...place, repo: 'api' }, { targetNeedsYou: false })).toMatchObject({
      status: 'proposed'
    })
  })

  it('agent_answer nunca se hace solo, ni con nivel 2 y un permiso «de todo»', async () => {
    const all = grant({ action: 'answer' as never, scope: { ...grant().scope, repo: null } })
    const t = setup({ level: 'act', grants: [all] })
    expect(await t.actions.request(answer, place, { targetNeedsYou: true })).toMatchObject({ status: 'proposed' })
    expect(t.executed).toEqual([])
  })

  it('en pausa devuelve paused; en «Solo mira», nada', async () => {
    const t = setup({ paused: true, level: 'act', grants: [grant()] })
    expect(await t.actions.request(send, place, { targetNeedsYou: false })).toEqual({ status: 'paused' })
    t.cfg.paused = false
    t.cfg.level = 'watch'
    expect(await t.actions.request(send, place, { targetNeedsYou: false })).toMatchObject({ status: 'failed' })
    expect(t.executed).toEqual([])
  })

  it('un permiso caducado ya no vale', async () => {
    const t = setup({ level: 'act', grants: [grant({ expiresAt: new Date(T0 + 1000).toISOString() })] })
    t.setNow(T0 + 2000)
    expect(await t.actions.request(send, place, { targetNeedsYou: false })).toMatchObject({ status: 'proposed' })
  })

  it('crear con permiso respeta su tope de agentes vivos', async () => {
    const t = setup({ level: 'act', grants: [grant({ action: 'new', maxNew: 1 })] })
    const create: AssistAction = {
      kind: 'new',
      machineId: 'm1',
      machine: 'torre',
      repo: 'self › web',
      where: 'torre › self › web',
      task: 'x',
      name: null,
      ai: null,
      model: null,
      worktree: null
    }
    expect(await t.actions.request(create, place, { targetNeedsYou: false })).toMatchObject({ status: 'done' })
    expect(await t.actions.request(create, place, { targetNeedsYou: false })).toMatchObject({ status: 'proposed' })
    t.live.clear()
    expect(await t.actions.request(create, place, { targetNeedsYou: false })).toMatchObject({ status: 'done' })
  })

  it('las propuestas caducan a las 24 h', async () => {
    const t = setup()
    await t.actions.request(send, place, { targetNeedsYou: false })
    t.setNow(T0 + 25 * 60 * 60_000)
    expect(t.actions.proposals()[0]?.state).toBe('expired')
  })

  it('«Deshacer» reanudar duerme; dos veces, no', async () => {
    const t = setup({ level: 'act', grants: [grant({ action: 'control', controls: ['resume'] })] })
    await t.actions.request(resume, place, { targetNeedsYou: false })
    const entry = t.actions.activity()[0]!
    await t.actions.undo(entry.id)
    expect(t.executed.at(-1)).toMatchObject({ kind: 'control', action: 'sleep' })
    await expect(t.actions.undo(entry.id)).rejects.toThrow()
  })

  it('si falla al hacerla, queda como fallida y se dice', async () => {
    const t = setup({}, 'Ese agente no está en marcha.')
    await t.actions.request(send, place, { targetNeedsYou: false })
    await expect(t.actions.respond(t.actions.proposals()[0]!.id, 'do')).rejects.toThrow(/no está en marcha/)
    expect(t.actions.proposals()[0]).toMatchObject({ state: 'failed', result: 'Ese agente no está en marcha.' })
  })

  it('una regla aprobada solo se marca (el diff lo aplica el usuario en Ajustes)', async () => {
    const t = setup()
    const rule: AssistAction = {
      kind: 'rule',
      machineId: 'm1',
      machine: 'torre',
      level: { kind: 'machine' },
      levelName: 'equipo torre',
      rule: 'Bash(npm test)',
      reason: null
    }
    await t.actions.request(rule, place, { targetNeedsYou: false })
    await t.actions.respond(t.actions.proposals()[0]!.id, 'do')
    expect(t.executed).toEqual([])
    expect(t.actions.proposals()[0]?.state).toBe('done')
  })
})

describe('createAssistExecutor', () => {
  function local() {
    const calls: unknown[][] = []
    const info = (id: string, title = 'x'): AgentInfo => ({ record: { id, title } }) as AgentInfo
    return {
      calls,
      ops: {
        deliver: (id: string, text: string) => (calls.push(['deliver', id, text]), { queued: 2 }),
        launch: async (request: LaunchRequest, createdBy: unknown) => (calls.push(['launch', request, createdBy]), info(AGENT, request.title)),
        repos: async () => [{ name: 'web', projectPath: 'C:/dev/self/web', space: { id: 's1', name: 'self' } }],
        respondRequest: (id: string, requestId: string, response: AgentRequestResponse) => (
          calls.push(['respond', id, requestId, response]), true
        ),
        close: async (id: string) => (calls.push(['close', id]), info(id)),
        resume: async (id: string) => (calls.push(['resume', id]), info(id)),
        archive: (id: string) => void calls.push(['archive', id]),
        rename: (id: string, title: string) => (calls.push(['rename', id, title]), info(id, title)),
        isLive: () => true,
        seen: (id: string) => void calls.push(['seen', id])
      }
    }
  }

  it('en esta máquina: mensaje, crear (con createdBy de Assist), responder y controles con su deshacer', async () => {
    const l = local()
    const ex = createAssistExecutor({ machineId: () => 'm1', assistAgentId: () => AGENT, local: l.ops })
    expect((await ex.execute(send)).result).toBe('En cola (2)')
    const created = await ex.execute({
      kind: 'new',
      machineId: 'm1',
      machine: 'torre',
      repo: 'self › web',
      where: '',
      task: 'Arregla los docs',
      name: 'docs',
      ai: null,
      model: null,
      worktree: null
    })
    expect(created.createdId).toBe(AGENT)
    expect(l.calls[1]).toMatchObject([
      'launch',
      { projectPath: 'C:/dev/self/web', title: 'docs', initialPrompt: 'Arregla los docs', worktree: false },
      { agentId: AGENT, machineId: 'm1', depth: 1 }
    ])
    await ex.execute({ ...answer, answer: 'deny', text: 'no' })
    expect(l.calls[2]).toEqual(['respond', AGENT, 'r1', { decision: 'deny', message: 'no' }])
    expect((await ex.execute({ kind: 'control', target, action: 'sleep', name: null })).undo).toEqual({
      kind: 'control',
      target,
      action: 'resume'
    })
    expect((await ex.execute({ kind: 'control', target, action: 'rename', name: 'nuevo' })).undo).toEqual({
      kind: 'rename',
      target,
      name: 'web'
    })
    await ex.execute({ kind: 'control', target, action: 'close', name: null })
    expect(l.calls.slice(-2)).toEqual([
      ['close', AGENT],
      ['archive', AGENT]
    ])
  })

  it('en otra máquina, por el relé; sin relé, no se llega', async () => {
    const l = local()
    const remoteTarget = { ...target, machineId: 'p1' }
    const relayed: unknown[][] = []
    const ex = createAssistExecutor({
      machineId: () => 'm1',
      assistAgentId: () => null,
      local: l.ops,
      relay: async (machineId, op, args) => (relayed.push([machineId, op, args]), { sent: true })
    })
    await ex.execute({ kind: 'send', target: remoteTarget, text: 'hola' })
    expect(relayed).toEqual([['p1', 'send', { agentId: AGENT, text: 'hola' }]])
    expect(l.calls).toEqual([])
    const none = createAssistExecutor({ machineId: () => 'm1', assistAgentId: () => null, local: l.ops })
    await expect(none.execute({ kind: 'send', target: remoteTarget, text: 'x' })).rejects.toThrow(UNREACHABLE_MESSAGE)
  })
})
