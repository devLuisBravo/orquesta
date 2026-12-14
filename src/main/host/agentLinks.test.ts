import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AGENT_DEFAULTS, type AgentInfo, type LaunchRequest, type Space } from '@shared/types'
import type { SpawnDecision } from '../agents/agentManager'
import { HostAgentLinks, spaceOf, spawnTitle, type HostAgentLinksDeps } from './agentLinks'
import type { LaunchOrigin } from './handlers'

const PARENT = 'aaaaaaaa-2222-4333-8444-555555555555'
const CHILD = 'bbbbbbbb-2222-4333-8444-555555555555'
const SPACE: Space = { id: '31111111-2222-4333-8444-555555555555', path: 'C:\\dev\\self', name: 'self', addedAt: 'x' }

function info(id: string, projectPath: string, extra: Partial<AgentInfo['record']> = {}): AgentInfo {
  return {
    record: {
      id,
      title: id === PARENT ? 'api-auth' : 'docs-fix',
      projectPath,
      kind: 'claude',
      agentName: null,
      worktree: null,
      branch: 'main',
      model: null,
      effort: null,
      permissionMode: null,
      createdAt: '2026-12-14T00:00:00.000Z',
      lastStatus: 'running',
      accountId: 'cccccccc-2222-4333-8444-555555555555',
      ...extra
    },
    runtime: { status: 'running' } as AgentInfo['runtime']
  }
}

let dir: string
let launched: [LaunchRequest, LaunchOrigin][]
let delivered: [string, string, string | null][]
let settle: (d: SpawnDecision) => void
let opened: unknown[]

let made: HostAgentLinks[] = []

function links(overrides: Partial<HostAgentLinksDeps> = {}): HostAgentLinks {
  const parent = info(PARENT, 'C:\\dev\\self\\orquesta')
  const l = new HostAgentLinks({
    manager: {
      list: () => [parent],
      has: (id) => id === PARENT,
      get: () => parent,
      deliverMessage: (to, text, from) => {
        delivered.push([to, text, from])
        return { sent: true }
      },
      inboxSize: () => 0,
      openSpawnRequest: (_parentId, detail) => {
        opened.push(detail)
        return { requestId: 'r1', decision: new Promise<SpawnDecision>((r) => (settle = r)) }
      },
      pendingSpawns: () => [],
      setLinkNote: () => undefined
    },
    getSpaces: () => [SPACE],
    repoDefaults: async () => ({ ...DEFAULT_AGENT_DEFAULTS, linksEnabled: true, linksSpawn: 'auto' }),
    machineDefaults: () => DEFAULT_AGENT_DEFAULTS,
    launchAgent: async (request, origin) => {
      launched.push([request, origin])
      return info(CHILD, request.projectPath)
    },
    providerOfAccount: () => 'claude',
    machineId: () => 'm1',
    machineName: () => 'torre',
    logDir: join(dir, 'logs'),
    subscribe: () => () => undefined,
    ...overrides
  })
  made.push(l)
  return l
}

const PLAN = {
  parentId: PARENT,
  projectPath: 'C:\\dev\\self\\orquesta',
  task: 'Arregla la documentación del login',
  name: null,
  approval: 'ask' as const,
  depth: 1,
  waitMs: 45_000
}

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orq-links-'))
  launched = []
  delivered = []
  opened = []
})
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(made.map((l) => l.flushLog()))
  made = []
  await fs.rm(dir, { recursive: true, force: true })
})

describe('HostAgentLinks', () => {
  it('space de un repo y título del agente creado', () => {
    expect(spaceOf([SPACE], 'C:\\dev\\self\\orquesta')?.id).toBe(SPACE.id)
    expect(spaceOf([SPACE], 'C:\\otro\\repo')).toBeNull()
    expect(spawnTitle('docs-fix', 'x')).toEqual({ title: 'docs-fix', autoTitle: false })
    expect(spawnTitle(null, 'Arregla la documentación del login').autoTitle).toBe(true)
  })

  it('agentes con su repo y su space; política de la cascada', async () => {
    const l = links()
    expect(l.agents()[0]).toMatchObject({ repoName: 'orquesta', space: { id: SPACE.id, name: 'self' }, inbox: 0 })
    expect((await l.policy('C:\\dev\\self\\orquesta')).linksSpawn).toBe('auto')
    const fallback = links({ repoDefaults: async () => Promise.reject(new Error('no')) })
    expect((await fallback.policy('C:\\x')).linksEnabled).toBe(false)
  })

  it('auto: crea ya, con createdBy, la cuenta del padre y worktree si el padre está en la rama del mismo repo', async () => {
    const out = await links().spawn({ ...PLAN, approval: 'auto' }, new AbortController().signal)
    expect(out).toEqual({ status: 'started', id: CHILD })
    const [request, origin] = launched[0] as [LaunchRequest, LaunchOrigin]
    expect(request).toMatchObject({ projectPath: PLAN.projectPath, worktree: true, accountId: 'cccccccc-2222-4333-8444-555555555555', initialPrompt: PLAN.task, autoTitle: true })
    expect(origin).toEqual({ createdBy: { agentId: PARENT, machineId: 'm1', depth: 1 } })
  })

  it('ask a tiempo: Crear con lo editado → started; Rechazar → denied', async () => {
    const l = links()
    const p = l.spawn(PLAN, new AbortController().signal)
    await Promise.resolve()
    expect(opened[0]).toMatchObject({ task: PLAN.task, worktree: true, provider: 'claude', accountId: 'cccccccc-2222-4333-8444-555555555555' })
    settle({ kind: 'create', edit: { task: 'Otra tarea', worktree: false, name: 'docs' } })
    expect(await p).toEqual({ status: 'started', id: CHILD })
    expect(launched[0]?.[0]).toMatchObject({ initialPrompt: 'Otra tarea', worktree: false, title: 'docs' })
    const q = l.spawn(PLAN, new AbortController().signal)
    await Promise.resolve()
    settle({ kind: 'deny', message: 'no' })
    expect(await q).toEqual({ status: 'denied', message: 'no' })
    expect(delivered).toEqual([])
  })

  it('ask sin respuesta a tiempo: pending, y al decidir se le dice al padre', async () => {
    vi.useFakeTimers()
    const l = links()
    const p = l.spawn(PLAN, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(45_000)
    expect(await p).toEqual({ status: 'pending' })
    settle({ kind: 'create', edit: {} })
    await vi.advanceTimersByTimeAsync(0)
    expect(delivered).toEqual([[PARENT, `[Orquesta] El usuario creó «docs-fix» (id bbbbbbbb).`, null]])
  })

  it('el registro no guarda textos', async () => {
    const l = links()
    l.log({ agentId: PARENT, tool: 'agent_send', target: CHILD, result: 'ok' })
    await l.flushLog()
    const text = await fs.readFile(join(dir, 'logs', 'agents.log'), 'utf8')
    expect(JSON.parse(text)).toMatchObject({ agentId: PARENT, tool: 'agent_send', target: CHILD, result: 'ok' })
  })

  it('un modelo que no vale: error antes de abrir la petición', async () => {
    await expect(links().spawn({ ...PLAN, model: 'no válido!' }, new AbortController().signal)).rejects.toThrow()
    expect(opened).toEqual([])
  })
})
