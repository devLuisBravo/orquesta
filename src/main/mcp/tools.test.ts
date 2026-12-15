import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_DETAIL_MAX_BYTES, DEFAULT_LINKS_POLICY, LINK_TOOL_DESCRIPTIONS, SPAWN_WAIT_MS } from '@shared/agentLinks'
import type { AgentLinksPolicy } from '@shared/agentLinks'
import type { AgentInfo, AgentRequest } from '@shared/types'
import { emptyTurnDigest } from '@shared/turn'
import type { TurnDigest } from '@shared/turn'
import type { McpToolResult } from './mcpServer'
import { compactDuration, shortIds } from './policy'
import type {
  AgentPort,
  AssistRequestOutcome,
  LinkAgent,
  LinkLogEntry,
  LinkRepo,
  OtherMachines,
  SpawnOutcome,
  SpawnPlan
} from './port'
import type { AssistAction, AssistActionPlace, AssistLevel } from '@shared/assist'
import { createLinkTools } from './tools'
import type { McpCaller } from './tokens'

const NOW = Date.parse('2026-12-14T12:00:00Z')
const S1 = { id: 's1', name: 'self' }
const S2 = { id: 's2', name: 'work' }
const ORQ = 'C:/dev/self/orquesta'
const WEB = 'C:/dev/self/web'
const API = 'C:/dev/work/api'

let seq = 0
const uuid = (prefix = ''): string => {
  seq++
  const hex = (prefix + seq.toString(16).padStart(8, '0') + '0'.repeat(32)).slice(0, 32)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

interface AgentOpts {
  id?: string
  title?: string
  path?: string
  space?: { id: string; name: string } | null
  repoName?: string
  activity?: AgentInfo['runtime']['activity']
  status?: AgentInfo['runtime']['status']
  createdBy?: { agentId: string; depth: number }
  inbox?: number
  turn?: TurnDigest | null
  request?: AgentRequest | null
  lastMessage?: string | null
  branch?: string | null
  since?: number
}

function makeAgent(o: AgentOpts = {}): LinkAgent {
  const path = o.path ?? ORQ
  const repoName = o.repoName ?? path.split('/').pop() ?? 'repo'
  const info = {
    record: {
      id: o.id ?? uuid(),
      title: o.title ?? 'agent',
      projectPath: path,
      kind: 'claude',
      agentName: null,
      worktree: null,
      branch: o.branch === undefined ? 'main' : o.branch,
      model: null,
      effort: null,
      permissionMode: null,
      createdAt: new Date(NOW).toISOString(),
      lastStatus: 'running',
      ...(o.createdBy ? { createdBy: { ...o.createdBy, machineId: 'm1' } } : {})
    },
    runtime: {
      status: o.status ?? 'running',
      activity: o.activity ?? 'idle',
      activitySince: new Date(o.since ?? NOW - 120_000).toISOString(),
      request: o.request ?? null,
      lastMessage: o.lastMessage ?? null,
      model: null,
      turn: o.turn ?? null
    }
  } as unknown as AgentInfo
  return { info, repoName, space: o.space === undefined ? (path === API ? S2 : S1) : o.space, inbox: o.inbox ?? 0 }
}

class FakePort implements AgentPort {
  list: LinkAgent[] = []
  repoList: LinkRepo[] = [
    { name: 'orquesta', projectPath: ORQ, space: S1 },
    { name: 'web', projectPath: WEB, space: S1 },
    { name: 'api', projectPath: API, space: S2 }
  ]
  policies = new Map<string, Partial<AgentLinksPolicy>>()
  basePolicy: Partial<AgentLinksPolicy> = { linksEnabled: true }
  sent: { from: string; to: string; text: string }[] = []
  sendResult: { sent: true } | { queued: number } = { sent: true }
  sendError: string | null = null
  plans: SpawnPlan[] = []
  outcome: SpawnOutcome = { status: 'started', id: 'ffffffff-0000-4000-8000-000000000000' }
  pending: { parentId: string; projectPath: string }[] = []
  listeners = new Set<(info: AgentInfo) => void>()
  notes: { agentId: string; text: string }[] = []
  logs: LinkLogEntry[] = []
  others: (() => Promise<OtherMachines | null>) | undefined

  machineId(): string {
    return 'm1'
  }
  machineName(): string {
    return 'torre'
  }
  agents(): LinkAgent[] {
    return this.list
  }
  async repos(): Promise<LinkRepo[]> {
    return this.repoList
  }
  async policy(projectPath: string): Promise<AgentLinksPolicy> {
    return { ...DEFAULT_LINKS_POLICY, ...this.basePolicy, ...this.policies.get(projectPath) }
  }
  send(from: string, to: string, text: string): { sent: true } | { queued: number } {
    if (this.sendError) throw new Error(this.sendError)
    this.sent.push({ from, to, text })
    return this.sendResult
  }
  async spawn(plan: SpawnPlan): Promise<SpawnOutcome> {
    this.plans.push(plan)
    return this.outcome
  }
  pendingSpawns(): { parentId: string; projectPath: string }[] {
    return this.pending
  }
  onUpdate(listener: (info: AgentInfo) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  emit(agent: LinkAgent): void {
    for (const l of [...this.listeners]) l(agent.info)
  }
  note(agentId: string, text: string): void {
    this.notes.push({ agentId, text })
  }
  log(entry: LinkLogEntry): void {
    this.logs.push(entry)
  }
  otherMachines?(): Promise<OtherMachines | null> {
    return this.others ? this.others() : Promise.resolve(null)
  }
}

let port: FakePort
let me: LinkAgent
let tools: ReturnType<typeof createLinkTools>
const signal = new AbortController().signal

const caller = (a: LinkAgent = me): McpCaller => ({ agentId: a.info.record.id })

async function call(name: string, args: unknown, who: McpCaller = caller(), s: AbortSignal = signal): Promise<McpToolResult> {
  return tools.callTool(who, name, args, s)
}
async function json(name: string, args: unknown, who?: McpCaller): Promise<Record<string, unknown>> {
  const r = await call(name, args, who)
  if (r.isError) throw new Error(`unexpected error: ${r.content[0]?.text}`)
  return JSON.parse(r.content[0]?.text as string) as Record<string, unknown>
}
async function error(name: string, args: unknown, who?: McpCaller): Promise<string> {
  const r = await call(name, args, who)
  expect(r.isError).toBe(true)
  return r.content[0]?.text as string
}
const short = (a: LinkAgent): string => a.info.record.id.slice(0, 8)

beforeEach(() => {
  seq = 0
  port = new FakePort()
  me = makeAgent({ title: 'me' })
  port.list.push(me)
  tools = createLinkTools(port, { now: () => NOW })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('tools/list', () => {
  it('is empty with links off or for an unknown agent', async () => {
    port.basePolicy = { linksEnabled: false }
    expect(await tools.listTools(caller())).toEqual([])
    expect(await tools.enabled(caller())).toBe(false)
    port.basePolicy = { linksEnabled: true }
    expect(await tools.listTools({ agentId: 'ghost' })).toEqual([])
    expect(await tools.enabled({ agentId: 'ghost' })).toBe(false)
  })

  it('lists the 4 tools with literal descriptions and hints; no agent_new with spawn off', async () => {
    const list = await tools.listTools(caller())
    expect(list.map((t) => t.name)).toEqual(['agents', 'agent_send', 'agent_new', 'agent_wait'])
    for (const t of list) expect(t.description).toBe(LINK_TOOL_DESCRIPTIONS[t.name as keyof typeof LINK_TOOL_DESCRIPTIONS])
    expect(list[0]?.annotations).toEqual({ readOnlyHint: true })
    expect(list[3]?.annotations).toEqual({ readOnlyHint: true, idempotentHint: true })
    expect(JSON.stringify(list)).not.toContain('outputSchema')
    port.basePolicy = { linksEnabled: true, linksSpawn: 'off' }
    expect((await tools.listTools(caller())).map((t) => t.name)).toEqual(['agents', 'agent_send', 'agent_wait'])
    expect(await error('agent_new', { task: 'x' })).toMatch(/Unknown tool/)
  })

  it('global scope (Assist) gets every tool even without an agent', async () => {
    expect((await tools.listTools({ agentId: 'assist', global: true })).length).toBe(4)
  })

  it('a call with links off is refused and logged', async () => {
    port.basePolicy = { linksEnabled: false }
    expect(await error('agents', {})).toMatch(/off/)
    expect(port.logs.at(-1)).toMatchObject({ tool: 'agents', result: 'forbidden' })
  })
})

describe('agents: visibility', () => {
  let sameRepo: LinkAgent, sameSpace: LinkAgent, otherSpace: LinkAgent
  beforeEach(() => {
    sameRepo = makeAgent({ title: 'same-repo' })
    sameSpace = makeAgent({ title: 'same-space', path: WEB })
    otherSpace = makeAgent({ title: 'other-space', path: API })
    port.list.push(sameRepo, sameSpace, otherSpace)
  })
  const names = (out: Record<string, unknown>): string[] => (out.agents as { name: string }[]).map((r) => r.name).sort()

  it('repo / space / machine levels, never the caller', async () => {
    expect(names(await json('agents', {}))).toEqual(['same-repo'])
    port.basePolicy = { linksEnabled: true, linksSee: 'space' }
    expect(names(await json('agents', {}))).toEqual(['same-repo', 'same-space'])
    port.basePolicy = { linksEnabled: true, linksSee: 'machine' }
    expect(names(await json('agents', {}))).toEqual(['other-space', 'same-repo', 'same-space'])
    // `scope` estrecha, nunca amplía.
    expect(names(await json('agents', { scope: 'repo' }))).toEqual(['same-repo'])
    port.basePolicy = { linksEnabled: true, linksSee: 'repo' }
    expect(names(await json('agents', { scope: 'machine' }))).toEqual(['same-repo'])
  })

  it('children and the parent are always visible', async () => {
    const child = makeAgent({ title: 'child', path: API, createdBy: { agentId: me.info.record.id, depth: 1 } })
    port.list.push(child)
    expect(names(await json('agents', {}))).toEqual(['child', 'same-repo'])
    const asChild = await json('agents', {}, caller(child))
    expect(names(asChild)).toEqual(['me', 'other-space'])
  })

  it('filters by state', async () => {
    port.list.push(makeAgent({ title: 'busy', activity: 'working' }), makeAgent({ title: 'asks', activity: 'needs-input' }))
    expect(names(await json('agents', { state: 'working' }))).toEqual(['busy'])
    expect(names(await json('agents', { state: 'needs-you' }))).toEqual(['asks'])
  })

  it('all: other machines through the relay, or unreachable', async () => {
    port.basePolicy = { linksEnabled: true, linksSee: 'all' }
    const out = await json('agents', {})
    expect(out.unreachable).toEqual(['other machines'])
    const remote = makeAgent({ title: 'remote', path: 'D:/x/repo', space: { id: 'r', name: 'rs' } })
    port.others = async () => ({ machines: [{ machineId: 'portatil', machine: 'portatil', agents: [remote] }], unreachable: [] })
    const out2 = await json('agents', {})
    expect(out2.unreachable).toBeUndefined()
    const row = (out2.agents as { name: string; where: string }[]).find((r) => r.name === 'remote')
    expect(row?.where).toBe('portatil › rs › repo · main')
    // `machine` no consulta otras máquinas.
    expect((await json('agents', { scope: 'machine' })).unreachable).toBeUndefined()
  })
})

describe('agents: rows', () => {
  it('row shape: where, ai, state, for, task ≤ 120, by only when an agent made it', async () => {
    const turn = { ...emptyTurnDigest('claude'), asked: { text: 'x'.repeat(300), truncated: false, at: '', followUps: [] } }
    const child = makeAgent({
      title: 'docs',
      branch: 'feat/login',
      activity: 'working',
      turn,
      since: NOW - 2 * 60_000,
      createdBy: { agentId: me.info.record.id, depth: 1 }
    })
    port.list.push(child)
    const [row] = (await json('agents', {})).agents as Record<string, unknown>[]
    expect(row).toMatchObject({
      id: short(child),
      name: 'docs',
      where: 'torre › self › orquesta · feat/login',
      ai: 'claude',
      state: 'working',
      for: '2m',
      by: 'me'
    })
    expect((row?.task as string).length).toBe(120)
    expect(Object.keys(row as object)).toEqual(['id', 'name', 'where', 'ai', 'state', 'for', 'task', 'by'])
  })

  it('at most 50 rows', async () => {
    for (let i = 0; i < 60; i++) port.list.push(makeAgent({ title: `a${i}` }))
    const out = await json('agents', {})
    expect((out.agents as unknown[]).length).toBe(50)
    expect(out.more).toBe(10)
  })

  it('states: closed, error, needs-you from a pending request', async () => {
    const req = { id: 'r', kind: 'permission', state: 'pending', title: 'Ejecutar: npm i', questions: [] } as unknown as AgentRequest
    port.list.push(
      makeAgent({ title: 'closed', status: 'closed', activity: 'done' }),
      makeAgent({ title: 'err', status: 'error' }),
      makeAgent({ title: 'asks', activity: 'working', request: req })
    )
    const rows = (await json('agents', {})).agents as { name: string; state: string; closed?: boolean }[]
    const by = Object.fromEntries(rows.map((r) => [r.name, r]))
    expect(by.closed).toMatchObject({ state: 'done', closed: true })
    expect(by.err?.state).toBe('error')
    expect(by.asks?.state).toBe('needs-you')
    expect(rows[0]?.name).toBe('asks')
  })

  it('compact durations', () => {
    expect(compactDuration(5_000)).toBe('5s')
    expect(compactDuration(2 * 60_000)).toBe('2m')
    expect(compactDuration(90 * 60_000)).toBe('1h')
    expect(compactDuration(72 * 3_600_000)).toBe('3d')
  })
})

describe('short ids', () => {
  it('lengthen when two share 8 chars; ambiguous prefixes ask for more', async () => {
    const a = makeAgent({ id: 'abcdef12-1111-4000-8000-000000000001', title: 'a' })
    const b = makeAgent({ id: 'abcdef12-2222-4000-8000-000000000002', title: 'b' })
    port.list.push(a, b)
    const rows = (await json('agents', {})).agents as { id: string; name: string }[]
    expect(rows.map((r) => r.id).sort()).toEqual(['abcdef12-1', 'abcdef12-2'])
    expect(await error('agents', { id: 'abcdef12' })).toMatch(/use more characters/)
    expect((await json('agents', { id: 'abcdef12-2' })).name).toBe('b')
    expect((await json('agents', { id: 'ABCDEF12-1111' })).name).toBe('a')
    expect(await error('agents', { id: '99999999' })).toMatch(/No visible agent/)
  })

  it('shortIds keeps 8 when unique', () => {
    const m = shortIds(['12345678-aaaa', '87654321-bbbb'])
    expect([...m.values()]).toEqual(['12345678', '87654321'])
  })
})

describe('agents: detail', () => {
  it('row + model, asked with from, did, now, question, failure, last, children', async () => {
    const turn: TurnDigest = {
      ...emptyTurnDigest('claude'),
      asked: { text: 'Fix the login', truncated: false, at: '', followUps: [], from: 'api-auth' },
      files: [1, 2, 3, 4, 5, 6].map((i) => ({ path: `src/f${i}.ts`, change: 'edited', added: 1, removed: 0, touches: 1 })),
      filesTotal: 6,
      commands: { total: 4, failed: 1, recent: [] },
      tests: { command: 'npm test', outcome: 'passed', passed: 157, failed: 0, skipped: 0, runner: 'vitest', at: '' },
      subagents: { total: 2, running: 0, items: [] },
      git: { commits: 1, pushed: false, pr: null },
      current: 'Bash npm test',
      failure: { kind: 'command', text: 'npm run lint', detail: 'error x', exitCode: 1 }
    }
    const req = {
      id: 'r',
      kind: 'question',
      state: 'pending',
      title: 'Pregunta',
      detail: 'SECRET FILE CONTENT',
      questions: [{ question: 'Which DB?', header: null, options: [{ label: 'pg', description: null }], multiSelect: false }]
    } as unknown as AgentRequest
    const target = makeAgent({ title: 't', turn, request: req, lastMessage: 'Done.' })
    const kid = makeAgent({ title: 'kid', createdBy: { agentId: target.info.record.id, depth: 1 } })
    port.list.push(target, kid)
    const d = await json('agents', { id: short(target) })
    expect(d).toMatchObject({
      name: 't',
      asked: { text: 'Fix the login', from: 'api-auth' },
      did: {
        files: 6,
        top: ['src/f1.ts', 'src/f2.ts', 'src/f3.ts', 'src/f4.ts', 'src/f5.ts'],
        commands: { total: 4, failed: 1 },
        tests: 'passed 157',
        subagents: 2,
        git: { commits: 1, pushed: false }
      },
      now: 'Bash npm test',
      question: { kind: 'question', text: 'Pregunta\nWhich DB? (pg)' },
      failure: { kind: 'command', text: 'npm run lint', detail: 'error x' },
      last: 'Done.',
      children: [short(kid)]
    })
    expect(JSON.stringify(d)).not.toContain('SECRET')
  })

  it('fits in 6 KB', async () => {
    const turn: TurnDigest = {
      ...emptyTurnDigest('claude'),
      asked: { text: 'é'.repeat(4000), truncated: true, at: '', followUps: [] },
      files: [1, 2, 3, 4, 5].map((i) => ({ path: `${'d/'.repeat(140)}f${i}`, change: 'edited', added: 1, removed: 0, touches: 1 })),
      filesTotal: 5,
      failure: { kind: 'api', text: 'rate_limit', detail: 'ñ'.repeat(1500) }
    }
    const target = makeAgent({ title: 't', turn, lastMessage: '€'.repeat(5000) })
    port.list.push(target)
    for (let i = 0; i < 30; i++) port.list.push(makeAgent({ createdBy: { agentId: target.info.record.id, depth: 1 } }))
    const r = await call('agents', { id: short(target) })
    expect(Buffer.byteLength(r.content[0]?.text as string)).toBeLessThanOrEqual(AGENT_DETAIL_MAX_BYTES)
    const d = JSON.parse(r.content[0]?.text as string)
    expect(d.name).toBe('t')
    expect(d.id).toBe(short(target))
  })
})

describe('agent_send', () => {
  let child: LinkAgent, peer: LinkAgent
  beforeEach(() => {
    child = makeAgent({ title: 'child', createdBy: { agentId: me.info.record.id, depth: 1 } })
    peer = makeAgent({ title: 'peer' })
    port.list.push(child, peer)
  })

  it('children: to its children and its parent only', async () => {
    expect(await json('agent_send', { id: short(child), text: 'hi' })).toEqual({ sent: true })
    expect(port.sent).toEqual([{ from: me.info.record.id, to: child.info.record.id, text: 'hi' }])
    expect(await error('agent_send', { id: short(peer), text: 'hi' })).toMatch(/Not allowed/)
    port.sendResult = { queued: 2 }
    expect(await json('agent_send', { id: short(me), text: 'back' }, caller(child))).toEqual({ queued: 2 })
    expect(port.logs.map((l) => l.result)).toEqual(['ok', 'forbidden', 'queued'])
    expect(JSON.stringify(port.logs)).not.toContain('hi')
  })

  it('visible: anyone visible on this machine, never itself, never closed', async () => {
    port.basePolicy = { linksEnabled: true, linksSend: 'visible' }
    expect(await json('agent_send', { id: short(peer), text: 'hi' })).toEqual({ sent: true })
    expect(await error('agent_send', { id: short(me), text: 'hi' })).toMatch(/yourself/)
    const closed = makeAgent({ title: 'gone', status: 'closed' })
    port.list.push(closed)
    expect(await error('agent_send', { id: short(closed), text: 'hi' })).toMatch(/closed/)
    const far = makeAgent({ title: 'far', path: API })
    port.list.push(far)
    expect(await error('agent_send', { id: short(far), text: 'hi' })).toMatch(/No visible agent/)
  })

  it('validation and port errors', async () => {
    expect(await error('agent_send', { id: short(child), text: '' })).toMatch(/Invalid arguments: text/)
    expect(await error('agent_send', { id: short(child), text: 'x'.repeat(4001) })).toMatch(/Invalid arguments/)
    expect(await error('agent_send', { id: short(child), text: 'x', extra: 1 })).toMatch(/Invalid arguments/)
    port.sendError = 'cola llena'
    expect(await error('agent_send', { id: short(child), text: 'x' })).toBe('Not sent: cola llena')
  })
})

describe('agent_new', () => {
  it('off: refused', async () => {
    port.basePolicy = { linksEnabled: true, linksSpawn: 'off' }
    expect(await error('agent_new', { task: 'x' })).toBeTruthy()
    expect(port.plans).toHaveLength(0)
  })

  it('starts in its repo by default with the plan the host needs', async () => {
    const out = await json('agent_new', { task: 'write docs', name: 'docs', ai: 'grok', worktree: true })
    expect(out).toEqual({ id: 'ffffffff', status: 'started' })
    expect(port.plans[0]).toEqual({
      parentId: me.info.record.id,
      projectPath: ORQ,
      task: 'write docs',
      name: 'docs',
      worktree: true,
      provider: 'grok',
      approval: 'ask',
      depth: 1,
      waitMs: SPAWN_WAIT_MS
    })
    expect(JSON.stringify(port.logs)).not.toContain('write docs')
  })

  it('pending and denied outcomes; auto approval', async () => {
    port.basePolicy = { linksEnabled: true, linksSpawn: 'auto' }
    port.outcome = { status: 'pending' }
    expect((await json('agent_new', { task: 'x' })).status).toBe('pending')
    expect(port.plans[0]?.approval).toBe('auto')
    port.outcome = { status: 'denied', message: 'no' }
    expect(await json('agent_new', { task: 'x' })).toEqual({ status: 'denied', note: 'no' })
  })

  it('where: repo only its own; visible only within linksSee and never unknown repos', async () => {
    expect(await error('agent_new', { task: 'x', repo: 'web' })).toMatch(/only start agents in your repo/)
    port.basePolicy = { linksEnabled: true, linksSpawnWhere: 'visible', linksSee: 'space' }
    expect((await json('agent_new', { task: 'x', repo: 'web' })).status).toBe('started')
    expect(port.plans.at(-1)?.projectPath).toBe(WEB)
    expect(await error('agent_new', { task: 'x', repo: 'api' })).toMatch(/repos you can see/)
    expect(await error('agent_new', { task: 'x', repo: 'nope' })).toMatch(/Unknown repo/)
    expect((await json('agent_new', { task: 'x', repo: 'torre › self › web · main' })).status).toBe('started')
  })

  it('limit per repo (target policy), counting pending requests, with a note', async () => {
    port.policies.set(ORQ, { linksMaxAgents: 2 })
    port.list.push(makeAgent({ createdBy: { agentId: 'x', depth: 1 } }))
    port.list.push(makeAgent({ createdBy: { agentId: 'x', depth: 1 }, status: 'closed' }))
    port.pending.push({ parentId: 'x', projectPath: 'c:\\dev\\self\\orquesta' })
    expect(await error('agent_new', { task: 'x' })).toMatch(/Limit reached: 2/)
    expect(port.notes).toEqual([{ agentId: me.info.record.id, text: 'me no pudo crear otro agente: límite de 2 en orquesta' }])
    expect(port.logs.at(-1)).toMatchObject({ tool: 'agent_new', result: 'limit', target: 'orquesta' })
    expect(port.plans).toHaveLength(0)
  })

  it('depth: policy and hard cap', async () => {
    const deep = makeAgent({ title: 'deep', createdBy: { agentId: me.info.record.id, depth: 2 } })
    port.list.push(deep)
    expect(await error('agent_new', { task: 'x' }, caller(deep))).toMatch(/depth 2/)
    expect(port.notes.at(-1)?.text).toBe('deep no pudo crear otro agente: profundidad máxima de 2')
    port.basePolicy = { linksEnabled: true, linksMaxDepth: 3 }
    expect((await json('agent_new', { task: 'x' }, caller(deep))).status).toBe('started')
    expect(port.plans.at(-1)?.depth).toBe(3)
    const deeper = makeAgent({ title: 'deeper', createdBy: { agentId: deep.info.record.id, depth: 3 } })
    port.list.push(deeper)
    expect(await error('agent_new', { task: 'x' }, caller(deeper))).toMatch(/depth 3/)
  })

  it('machine cap of 20 live agents made by agents', async () => {
    port.basePolicy = { linksEnabled: true, linksMaxAgents: 10 }
    for (let i = 0; i < 19; i++) port.list.push(makeAgent({ path: API, createdBy: { agentId: 'x', depth: 1 } }))
    port.pending.push({ parentId: 'x', projectPath: WEB })
    expect(await error('agent_new', { task: 'x' })).toMatch(/20 live agents/)
    expect(port.notes.at(-1)?.text).toBe('me no pudo crear otro agente: límite de 20 en esta máquina')
  })

  it('10 per hour per agent', async () => {
    port.basePolicy = { linksEnabled: true, linksMaxAgents: 10 }
    port.outcome = { status: 'denied', message: null }
    for (let i = 0; i < 10; i++) expect((await json('agent_new', { task: 'x' })).status).toBe('denied')
    expect(await error('agent_new', { task: 'x' })).toMatch(/per hour/)
    expect(port.notes.at(-1)?.text).toBe('me no pudo crear otro agente: límite de 10 por hora')
  })

  it('port errors come back as isError', async () => {
    port.spawn = async () => {
      throw new Error('modelo no válido')
    }
    expect(await error('agent_new', { task: 'x', model: 'nope' })).toBe('Not started: modelo no válido')
  })
})

describe('agent_wait', () => {
  let a: LinkAgent, b: LinkAgent
  beforeEach(() => {
    a = makeAgent({ title: 'a', activity: 'working' })
    b = makeAgent({ title: 'b', activity: 'working' })
    port.list.push(a, b)
  })
  const setActivity = (x: LinkAgent, activity: AgentInfo['runtime']['activity']): void => {
    x.info.runtime.activity = activity
  }

  it('returns at once when one is ready', async () => {
    setActivity(a, 'done')
    const out = await json('agent_wait', { ids: [short(a), short(b)] })
    expect((out.ready as { name: string }[]).map((r) => r.name)).toEqual(['a'])
    expect(out.still).toEqual([short(b)])
  })

  it('waits for an update; all=true needs every one', async () => {
    vi.useFakeTimers()
    const p = call('agent_wait', { ids: [short(a), short(b)], all: true })
    await vi.advanceTimersByTimeAsync(1000)
    setActivity(a, 'needs-input')
    port.emit(a)
    await vi.advanceTimersByTimeAsync(1000)
    setActivity(b, 'failed')
    port.emit(b)
    const out = JSON.parse((await p).content[0]?.text as string)
    expect(out.still).toEqual([])
    expect(out.ready.map((r: { state: string }) => r.state).sort()).toEqual(['error', 'needs-you'])
    expect(port.listeners.size).toBe(0)
  })

  it('inbox > 0 is not ready; still after the timeout; listener and timer released', async () => {
    vi.useFakeTimers()
    setActivity(a, 'done')
    a.inbox = 1
    const p = call('agent_wait', { ids: [short(a)], seconds: 10 })
    await vi.advanceTimersByTimeAsync(9_000)
    expect(port.listeners.size).toBe(1)
    await vi.advanceTimersByTimeAsync(1_100)
    const out = JSON.parse((await p).content[0]?.text as string)
    expect(out).toEqual({ ready: [], still: [short(a)] })
    expect(port.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a closed agent is ready even with inbox', async () => {
    a.info.runtime.status = 'closed'
    a.inbox = 2
    const out = await json('agent_wait', { ids: [short(a)] })
    expect((out.ready as unknown[]).length).toBe(1)
  })

  it('abort releases everything', async () => {
    vi.useFakeTimers()
    const ctrl = new AbortController()
    const p = call('agent_wait', { ids: [short(a)] }, caller(), ctrl.signal)
    await vi.advanceTimersByTimeAsync(100)
    expect(port.listeners.size).toBe(1)
    ctrl.abort()
    await p
    expect(port.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('seconds over 50 and unknown ids are refused', async () => {
    expect(await error('agent_wait', { ids: [short(a)], seconds: 51 })).toMatch(/Invalid arguments: seconds/)
    expect(await error('agent_wait', { ids: ['12345678'] })).toMatch(/No visible agent/)
    expect(await error('agent_wait', { ids: [short(me)] })).toMatch(/No visible agent/)
  })
})

describe('Assist (token global con su puerto)', () => {
  const ASSIST: McpCaller = { agentId: 'assist', global: true }
  let requests: { action: AssistAction; place: AssistActionPlace; needsYou: boolean }[]
  let level: AssistLevel
  let outcome: AssistRequestOutcome

  beforeEach(() => {
    requests = []
    level = 'propose'
    outcome = { status: 'proposed', n: 7 }
    tools = createLinkTools(port, {
      now: () => NOW,
      assist: {
        level: () => level,
        request: async (action, place, options) => {
          requests.push({ action, place, needsYou: options.targetNeedsYou })
          return outcome
        }
      }
    })
  })

  it('sus 7 herramientas, sus instrucciones; en «Solo mira», solo mirar', async () => {
    expect((await tools.listTools(ASSIST)).map((t) => t.name)).toEqual([
      'agents',
      'agent_send',
      'agent_new',
      'agent_wait',
      'agent_answer',
      'agent_control',
      'rule_propose'
    ])
    expect(tools.instructions?.(ASSIST)).toMatch(/you are Assist/)
    expect(tools.instructions?.(caller())).not.toMatch(/Assist/)
    level = 'watch'
    expect((await tools.listTools(ASSIST)).map((t) => t.name)).toEqual(['agents', 'agent_wait'])
    expect(await error('agent_send', { id: short(me), text: 'hola' }, ASSIST)).toMatch(/Unknown tool/)
  })

  it('un agente normal no tiene las de Assist', async () => {
    expect(await error('agent_control', { id: short(me), action: 'sleep' })).toMatch(/Unknown tool/)
  })

  it('agent_send es una propuesta con el objetivo y su sitio; nada se entrega', async () => {
    expect(await json('agent_send', { id: short(me), text: 'hola' }, ASSIST)).toEqual({ status: 'proposed', n: 7 })
    expect(port.sent).toEqual([])
    const r = requests[0]!
    expect(r.action).toMatchObject({ kind: 'send', text: 'hola', target: { agentId: me.info.record.id, machine: 'torre' } })
    expect(r.place).toEqual({ machineId: 'm1', spaceId: 's1', repo: 'orquesta' })
  })

  it('pausa y hecho por un permiso salen tal cual', async () => {
    outcome = { status: 'paused' }
    expect(await json('agent_send', { id: short(me), text: 'x' }, ASSIST)).toEqual({ status: 'paused' })
    outcome = { status: 'done', result: 'Mensaje entregado' }
    expect(await json('agent_send', { id: short(me), text: 'x' }, ASSIST)).toEqual({ status: 'done', result: 'Mensaje entregado' })
  })

  it('agent_answer: solo con una petición abierta, la opción tiene que existir y siempre «te necesita»', async () => {
    expect(await error('agent_answer', { id: short(me), answer: 'allow' }, ASSIST)).toMatch(/no pending request/)
    const asking = makeAgent({
      title: 'asks',
      activity: 'needs-input',
      request: {
        id: 'req-1',
        kind: 'question',
        toolName: 'AskUserQuestion',
        subagentId: null,
        title: '¿Qué base de datos?',
        detail: null,
        questions: [{ question: '¿Cuál?', header: 'DB', options: [{ label: 'Postgres' }, { label: 'SQLite' }], multiSelect: false }],
        plan: null,
        createdAt: new Date(NOW).toISOString(),
        state: 'pending'
      } as unknown as AgentRequest
    })
    port.list.push(asking)
    expect(await error('agent_answer', { id: short(asking), answer: 'option', option: 'Mongo' }, ASSIST)).toMatch(
      /Postgres \/ SQLite/
    )
    await json('agent_answer', { id: short(asking), answer: 'option', option: 'sqlite' }, ASSIST)
    expect(requests[0]?.action).toMatchObject({ kind: 'answer', requestId: 'req-1', option: 'SQLite' })
    expect(requests[0]?.needsYou).toBe(true)
  })

  it('agent_control: dormir solo vivos, reanudar solo cerrados; cerrar uno que te necesita lo marca', async () => {
    const closed = makeAgent({ status: 'closed', activity: 'done' })
    port.list.push(closed)
    expect(await error('agent_control', { id: short(closed), action: 'sleep' }, ASSIST)).toMatch(/not running/)
    expect(await error('agent_control', { id: short(me), action: 'resume' }, ASSIST)).toMatch(/already running/)
    await json('agent_control', { id: short(closed), action: 'resume' }, ASSIST)
    const needs = makeAgent({ activity: 'needs-input' })
    port.list.push(needs)
    await json('agent_control', { id: short(needs), action: 'close' }, ASSIST)
    expect(requests.map((r) => r.needsYou)).toEqual([false, true])
  })

  it('agent_new: repo de esta máquina por nombre, o de otra por el relé; sin repo, error', async () => {
    expect(await error('agent_new', { task: 'x' }, ASSIST)).toMatch(/Missing repo/)
    await json('agent_new', { task: 'Arregla docs', repo: 'web' }, ASSIST)
    expect(requests[0]?.action).toMatchObject({ kind: 'new', machineId: 'm1', repo: 'self › web', where: 'torre › self › web' })
    expect(requests[0]?.place).toEqual({ machineId: 'm1', spaceId: 's1', repo: 'web' })
    expect(port.plans).toEqual([])
    port.others = async () => ({ machines: [{ machineId: 'p1', machine: 'portatil', agents: [] }], unreachable: ['nas'] })
    await json('agent_new', { task: 'y', repo: 'portatil › self › blog' }, ASSIST)
    expect(requests[1]?.action).toMatchObject({ kind: 'new', machineId: 'p1', repo: 'self › blog' })
    expect(await error('agent_new', { task: 'y', repo: 'nas › a › b' }, ASSIST)).toMatch(/Unreachable: nas/)
  })

  it('agentes de otras máquinas por el relé; las marcadas a las que no llega, en unreachable', async () => {
    const remote = makeAgent({ title: 'lejos' })
    port.others = async () => ({ machines: [{ machineId: 'p1', machine: 'portatil', agents: [remote] }], unreachable: ['nas'] })
    const out = await json('agents', {}, ASSIST)
    expect(out.unreachable).toEqual(['nas'])
    expect((out.agents as { where: string }[]).some((a) => a.where.startsWith('portatil'))).toBe(true)
    await json('agent_send', { id: short(remote), text: 'hola' }, ASSIST)
    expect(requests[0]?.action).toMatchObject({ target: { machineId: 'p1', machine: 'portatil' } })
    port.others = undefined
    expect((await json('agents', {}, ASSIST)).unreachable).toEqual(['other machines'])
  })

  it('rule_propose: solo Claude, nada demasiado amplio y en el nivel pedido', async () => {
    expect(await error('rule_propose', { id: short(me), rule: 'Bash', level: 'repo' }, ASSIST)).toMatch(/too broad/)
    expect(await error('rule_propose', { id: short(me), rule: 'Bash(*)', level: 'repo' }, ASSIST)).toMatch(/too broad/)
    await json('rule_propose', { id: short(me), rule: 'Bash(npm test)', level: 'space' }, ASSIST)
    expect(requests[0]?.action).toMatchObject({ kind: 'rule', level: { kind: 'space', spaceId: 's1' }, levelName: 'space self' })
    const grok = makeAgent()
    ;(grok.info.record as { provider?: string }).provider = 'grok'
    port.list.push(grok)
    expect(await error('rule_propose', { id: short(grok), rule: 'Bash(npm test)', level: 'repo' }, ASSIST)).toMatch(/only for Claude/)
  })
})
