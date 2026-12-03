import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentInfo } from '@shared/types'
import { parseHookPayload, summarizeTool } from '../hooks/payload'
import type { PtyExitEvent, PtyProcess, PtySpawnOptions } from '../pty/ptyFactory'
import { AgentManager } from './agentManager'
import type { AgentHookEvent, AgentLaunchPlan } from './agentManager'
import {
  assistantText,
  createSubagentFiles,
  lastAssistantText,
  parseSubagentMeta,
  SubagentTracker,
  subagentFilePaths
} from './subagents'
import type { SubagentFiles, SubagentHookInput, SubagentMeta } from './subagents'

const NOW = new Date('2026-12-03T10:00:00.000Z')
const TRANSCRIPT = '/home/l/.claude/projects/-dev-a/11111111-2222-4333-8444-555555555555.jsonl'

function ev(partial: Partial<SubagentHookInput> & Pick<SubagentHookInput, 'event'>): SubagentHookInput {
  return {
    agentId: null,
    agentType: null,
    transcriptPath: TRANSCRIPT,
    agentTranscriptPath: null,
    lastAssistantMessage: null,
    toolName: null,
    toolUseId: null,
    toolSummary: null,
    agentToolInput: null,
    agentToolResponseId: null,
    ...partial
  }
}

/** PreToolUse(Agent) del principal. */
const launch = (toolUseId: string, subagentType: string | null, description: string, model: string | null = null) =>
  ev({
    event: 'PreToolUse',
    toolName: 'Agent',
    toolUseId,
    toolSummary: `Agent ${description}`,
    agentToolInput: { description, subagentType, model }
  })

function tracker(files: SubagentFiles | null = null, agentName: string | null = null, extra = {}) {
  const asyncChanges: number[] = []
  const t = new SubagentTracker({
    agentName,
    files,
    now: () => NOW,
    onAsyncChange: () => asyncChanges.push(1),
    ...extra
  })
  return { t, asyncChanges }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('summarizeTool y parseHookPayload', () => {
  it('una línea por herramienta', () => {
    expect(summarizeTool('Read', { file_path: 'C:\\dev\\a\\src\\agentManager.ts' })).toBe('Read agentManager.ts')
    expect(summarizeTool('Edit', { file_path: '/a/b/x.ts' })).toBe('Edit x.ts')
    expect(summarizeTool('NotebookEdit', { notebook_path: '/a/n.ipynb' })).toBe('NotebookEdit n.ipynb')
    expect(summarizeTool('Bash', { command: '\n  npm test -- --run\nsegunda' })).toBe('Bash npm test -- --run')
    expect(summarizeTool('PowerShell', { command: 'x'.repeat(200) })).toHaveLength('PowerShell '.length + 80)
    expect(summarizeTool('Grep', { pattern: 'foo.*bar' })).toBe('Grep foo.*bar')
    expect(summarizeTool('Glob', { pattern: '**/*.ts' })).toBe('Glob **/*.ts')
    expect(summarizeTool('WebFetch', { url: 'https://code.claude.com/docs/hooks?x=1' })).toBe('WebFetch code.claude.com')
    expect(summarizeTool('Agent', { description: 'Revisar tests' })).toBe('Agent Revisar tests')
    expect(summarizeTool('TodoWrite', { todos: [] })).toBe('TodoWrite')
    expect(summarizeTool('Read', null)).toBe('Read')
  })

  it('campos de subagente con topes', () => {
    const p = parseHookPayload({
      agent_id: 'abc',
      agent_type: 'Explore',
      agent_transcript_path: '/p/s/subagents/agent-abc.jsonl',
      last_assistant_message: 'm'.repeat(9000),
      tool_name: 'Agent',
      tool_use_id: 'toolu_9',
      tool_input: { description: 'Buscar', subagent_type: 'Explore', model: 'haiku' },
      tool_response: { agentId: 'abc', status: 'completed' }
    })
    expect(p.lastAssistantMessage).toHaveLength(8000)
    expect(p.agentToolInput).toEqual({ description: 'Buscar', subagentType: 'Explore', model: 'haiku' })
    expect(p.agentToolResponseId).toBe('abc')
    expect(p.toolSummary).toBe('Agent Buscar')
    expect(parseHookPayload({ tool_name: 'Read', tool_input: { description: 'x' } }).agentToolInput).toBeNull()
  })
})

describe('SubagentTracker', () => {
  it('SubagentStart da de alta (running); acciones en anillo; SubagentStop → done', () => {
    const { t } = tracker(null, null, { maxActions: 3 })
    expect(t.apply(ev({ event: 'SubagentStart', agentId: 'a1', agentType: 'Explore' }))).toBe(true)
    for (let i = 1; i <= 5; i++) {
      t.apply(ev({ event: 'PreToolUse', agentId: 'a1', agentType: 'Explore', toolName: 'Read', toolSummary: `Read f${i}.ts` }))
    }
    t.apply(ev({ event: 'PostToolUse', agentId: 'a1', agentType: 'Explore', toolName: 'Read' }))
    const [s] = t.list()
    expect(s).toMatchObject({ id: 'a1', type: 'Explore', status: 'running', currentAction: 'Read f5.ts', actionCount: 5 })
    expect(t.apply(ev({ event: 'SubagentStop', agentId: 'a1', agentType: 'Explore', lastAssistantMessage: 'Hecho.' }))).toBe(true)
    expect(t.list()[0]).toMatchObject({ status: 'done', endedAt: NOW.toISOString() })
  })

  it('oculta los internos: Stop sin Start, tipo vacío o igual al --agent de la sesión', () => {
    const { t } = tracker(null, 'orquestador')
    expect(t.apply(ev({ event: 'SubagentStop', agentId: 'x1', agentType: 'general-purpose' }))).toBe(false)
    expect(t.apply(ev({ event: 'SubagentStart', agentId: 'x2', agentType: '' }))).toBe(false)
    expect(t.apply(ev({ event: 'SubagentStart', agentId: 'x3', agentType: null }))).toBe(false)
    expect(t.apply(ev({ event: 'SubagentStart', agentId: 'x4', agentType: 'orquestador' }))).toBe(false)
    expect(t.apply(ev({ event: 'PreToolUse', agentId: 'x5', agentType: 'orquestador', toolName: 'Read' }))).toBe(false)
    expect(t.list()).toEqual([])
    // Un evento de herramienta con agent_id desconocido y tipo válido sí lo da de alta.
    expect(t.apply(ev({ event: 'PreToolUse', agentId: 'x6', agentType: 'Explore', toolName: 'Grep', toolSummary: 'Grep x' }))).toBe(true)
    expect(t.list().map((s) => [s.id, s.actionCount])).toEqual([['x6', 1]])
  })

  it('ids no válidos (rutas) se ignoran', () => {
    const { t } = tracker()
    expect(t.apply(ev({ event: 'SubagentStart', agentId: '../../x', agentType: 'Explore' }))).toBe(false)
  })

  it('descripción y modelo por FIFO del PreToolUse(Agent) del mismo tipo', () => {
    const { t } = tracker()
    t.apply(launch('t1', 'Explore', 'Primero', 'haiku'))
    t.apply(launch('t2', null, 'General')) // sin subagent_type = general-purpose
    t.apply(launch('t3', 'Explore', 'Segundo'))
    t.apply(ev({ event: 'SubagentStart', agentId: 'b', agentType: 'general-purpose' }))
    t.apply(ev({ event: 'SubagentStart', agentId: 'a', agentType: 'Explore' }))
    t.apply(ev({ event: 'SubagentStart', agentId: 'c', agentType: 'Explore' }))
    t.apply(ev({ event: 'SubagentStart', agentId: 'd', agentType: 'Explore' }))
    expect(t.list().map((s) => [s.id, s.description, s.model])).toEqual([
      ['b', 'General', null],
      ['a', 'Primero', 'haiku'],
      ['c', 'Segundo', null],
      ['d', null, null]
    ])
  })

  it('PostToolUse(Agent) con agentId empareja por id aunque llegue antes del subagente; sin id descarta el pendiente', () => {
    const { t } = tracker()
    t.apply(launch('t1', 'Explore', 'Uno'))
    t.apply(launch('t2', 'Explore', 'Dos'))
    t.apply(ev({ event: 'PostToolUse', toolName: 'Agent', toolUseId: 't2', agentToolResponseId: 'agent-zz' }))
    t.apply(ev({ event: 'SubagentStart', agentId: 'zz', agentType: 'Explore' }))
    t.apply(launch('t3', 'Plan', 'Fallido'))
    t.apply(ev({ event: 'PostToolUse', toolName: 'Agent', toolUseId: 't3', agentToolResponseId: null }))
    t.apply(ev({ event: 'SubagentStart', agentId: 'p', agentType: 'Plan' }))
    t.apply(ev({ event: 'SubagentStart', agentId: 'yy', agentType: 'Explore' }))
    expect(t.list().map((s) => [s.id, s.description])).toEqual([
      ['zz', 'Dos'],
      ['p', null],
      ['yy', 'Uno']
    ])
  })

  it('el .meta.json manda sobre el FIFO; se reintenta en el SubagentStop si al empezar no existía', async () => {
    const metas = new Map<string, SubagentMeta>()
    const readMeta = vi.fn(async (paths: string[]) => {
      for (const p of paths) {
        const m = metas.get(p)
        if (m) return m
      }
      return null
    })
    const files: SubagentFiles = { readMeta, readLastMessage: async () => null }
    const { t, asyncChanges } = tracker(files, null, { metaAttempts: 1 })
    t.apply(launch('t1', 'Explore', 'Del hook', 'haiku'))
    t.apply(ev({ event: 'SubagentStart', agentId: 'a9', agentType: 'Explore' }))
    await flush()
    expect(t.list()[0]).toMatchObject({ description: 'Del hook', model: 'haiku' })
    // Rutas probadas: con y sin prefijo `agent-`, junto al transcript.
    const dir = join('/home/l/.claude/projects/-dev-a', '11111111-2222-4333-8444-555555555555', 'subagents')
    expect(readMeta).toHaveBeenLastCalledWith([join(dir, 'agent-a9.meta.json'), join(dir, 'a9.meta.json')])
    t.apply(ev({ event: 'PreToolUse', agentId: 'a9', agentType: 'Explore', toolName: 'Read' }))
    expect(readMeta).toHaveBeenCalledTimes(1) // agotados los primeros intentos

    metas.set(join(dir, 'a9.meta.json'), { agentType: 'Explore', description: 'Del meta', model: 'claude-haiku-4-5' })
    t.apply(ev({ event: 'SubagentStop', agentId: 'a9', agentType: 'Explore' }))
    await flush()
    expect(readMeta).toHaveBeenCalledTimes(2)
    expect(t.list()[0]).toMatchObject({ description: 'Del meta', model: 'claude-haiku-4-5', status: 'done' })
    expect(asyncChanges).toHaveLength(1)
  })

  it('tope de 50: fuera primero los terminados más antiguos', () => {
    const { t } = tracker(null, null, { maxSubagents: 3 })
    t.apply(ev({ event: 'SubagentStart', agentId: 'r1', agentType: 'Explore' }))
    t.apply(ev({ event: 'SubagentStart', agentId: 'd1', agentType: 'Explore' }))
    t.apply(ev({ event: 'SubagentStop', agentId: 'd1', agentType: 'Explore' }))
    t.apply(ev({ event: 'SubagentStart', agentId: 'd2', agentType: 'Explore' }))
    t.apply(ev({ event: 'SubagentStop', agentId: 'd2', agentType: 'Explore' }))
    t.apply(ev({ event: 'SubagentStart', agentId: 'r2', agentType: 'Explore' }))
    expect(t.list().map((s) => s.id)).toEqual(['r1', 'd2', 'r2'])
    t.apply(ev({ event: 'SubagentStart', agentId: 'r3', agentType: 'Explore' }))
    expect(t.list().map((s) => s.id)).toEqual(['r1', 'r2', 'r3'])
    // Todos en marcha: sale el más antiguo.
    t.apply(ev({ event: 'SubagentStart', agentId: 'r4', agentType: 'Explore' }))
    expect(t.list().map((s) => s.id)).toEqual(['r2', 'r3', 'r4'])
  })

  it('interruptRunning solo toca los que siguen en marcha', () => {
    const { t } = tracker()
    t.apply(ev({ event: 'SubagentStart', agentId: 'a', agentType: 'Explore' }))
    t.apply(ev({ event: 'SubagentStart', agentId: 'b', agentType: 'Explore' }))
    t.apply(ev({ event: 'SubagentStop', agentId: 'b', agentType: 'Explore' }))
    expect(t.interruptRunning()).toBe(true)
    expect(t.list().map((s) => s.status)).toEqual(['interrupted', 'done'])
    expect(t.interruptRunning()).toBe(false)
  })

  it('peek: last_assistant_message si terminó; si sigue, la cola del .jsonl', async () => {
    const readLastMessage = vi.fn(async () => 'Leyendo archivos…')
    const { t } = tracker({ readMeta: async () => null, readLastMessage })
    t.apply(ev({ event: 'SubagentStart', agentId: 'a', agentType: 'Explore' }))
    t.apply(ev({ event: 'PreToolUse', agentId: 'a', agentType: 'Explore', toolName: 'Read', toolSummary: 'Read x.ts' }))
    const running = await t.peek('a')
    expect(running?.lastMessage).toBe('Leyendo archivos…')
    expect(running?.actions).toEqual([{ at: NOW.toISOString(), text: 'Read x.ts' }])
    t.apply(ev({ event: 'SubagentStop', agentId: 'a', agentType: 'Explore', lastAssistantMessage: 'Resumen final' }))
    expect((await t.peek('a'))?.lastMessage).toBe('Resumen final')
    expect(readLastMessage).toHaveBeenCalledTimes(1)
    expect(await t.peek('nadie')).toBeNull()
    // El payload admite 8000 caracteres; en el vistazo de un subagente se queda en 2000.
    t.apply(ev({ event: 'SubagentStop', agentId: 'a', agentType: 'Explore', lastAssistantMessage: 'm'.repeat(8000) }))
    expect((await t.peek('a'))?.lastMessage).toHaveLength(2000)
  })
})

describe('archivos de subagentes', () => {
  let root: string
  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'orquesta-sub-'))
  })
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  it('parseSubagentMeta y assistantText son defensivos', () => {
    expect(parseSubagentMeta('{"agentType":"Explore","description":"d","model":"haiku","finished":true}')).toEqual({
      agentType: 'Explore',
      description: 'd',
      model: 'haiku'
    })
    expect(parseSubagentMeta('[1]')).toBeNull()
    expect(parseSubagentMeta('no')).toBeNull()
    const line = JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'uno' }, { type: 'tool_use' }, { type: 'text', text: ' dos ' }] }
    })
    expect(assistantText(line)).toBe('dos')
    expect(assistantText(JSON.stringify({ type: 'user', message: { role: 'user', content: 'x' } }))).toBeNull()
    expect(assistantText('{roto')).toBeNull()
  })

  it('lee la cola (≤ maxBytes) y el .meta.json solo dentro de projects', async () => {
    const projects = join(root, 'projects')
    const sessionDir = join(projects, '-dev-a', 'sess', 'subagents')
    await fs.mkdir(sessionDir, { recursive: true })
    const transcript = join(projects, '-dev-a', 'sess.jsonl')
    await fs.writeFile(transcript, '')
    const lines = [
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'viejo' }] } }),
      'x'.repeat(5000),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'último' }] } }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result' }] } })
    ]
    await fs.writeFile(join(sessionDir, 'agent-a1.jsonl'), lines.join('\n') + '\n')
    await fs.writeFile(join(sessionDir, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Mirar', model: 'haiku' }))
    expect(await lastAssistantText(join(sessionDir, 'agent-a1.jsonl'), 1000)).toBe('último')

    const files = createSubagentFiles(() => projects)
    expect(await files.readLastMessage(subagentFilePaths(transcript, null, 'a1', '.jsonl'))).toBe('último')
    expect(await files.readMeta(subagentFilePaths(transcript, null, 'a1', '.meta.json'))).toEqual({
      agentType: 'Explore',
      description: 'Mirar',
      model: 'haiku'
    })

    // Fuera de projects: se rechaza aunque exista.
    const outside = join(root, 'fuera', 'sess', 'subagents')
    await fs.mkdir(outside, { recursive: true })
    await fs.writeFile(join(outside, 'agent-a1.jsonl'), lines.join('\n'))
    await fs.writeFile(join(outside, 'agent-a1.meta.json'), '{"description":"secreto"}')
    const outsideTranscript = join(root, 'fuera', 'sess.jsonl')
    expect(await files.readLastMessage(subagentFilePaths(outsideTranscript, null, 'a1', '.jsonl'))).toBeNull()
    expect(await files.readMeta(subagentFilePaths(outsideTranscript, null, 'a1', '.meta.json'))).toBeNull()
    expect(await files.readLastMessage([join(projects, '..', 'fuera', 'sess', 'subagents', 'agent-a1.jsonl')])).toBeNull()
  })
})

class FakePty implements PtyProcess {
  readonly pid = 77
  private exitListeners: ((e: PtyExitEvent) => void)[] = []
  constructor(readonly options: PtySpawnOptions) {}
  onData() {
    return { dispose: () => undefined }
  }
  onExit(l: (e: PtyExitEvent) => void) {
    this.exitListeners.push(l)
    return { dispose: () => undefined }
  }
  write(): void {}
  resize(): void {}
  kill(): void {}
  exit(exitCode: number): void {
    for (const l of this.exitListeners) l({ exitCode })
  }
}

const AGENT_ID = 'aaaaaaaa-2222-4333-8444-555555555555'
const PLAN: AgentLaunchPlan = {
  claudePath: '/usr/bin/claude',
  env: { PATH: '/usr/bin' },
  projectPath: '/dev/a',
  title: 'Agente',
  kind: 'claude',
  agentName: null,
  worktree: null,
  branch: 'main'
}

function hook(partial: Partial<AgentHookEvent> & Pick<AgentHookEvent, 'event'>): AgentHookEvent {
  return { sessionId: null, agentId: null, notificationType: null, toolName: null, reason: null, ...partial }
}

describe('AgentManager y subagentes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function setup() {
    const ptys: FakePty[] = []
    const updates: AgentInfo[] = []
    const manager = new AgentManager({
      ptyFactory: (o) => {
        const p = new FakePty(o)
        ptys.push(p)
        return p
      },
      platform: 'linux',
      persist: () => undefined,
      emitData: () => undefined,
      emitUpdate: (i) => updates.push(i),
      pathExists: async () => false,
      currentBranch: async () => null,
      newId: () => AGENT_ID,
      now: () => new Date(Date.now())
    })
    manager.launch(PLAN)
    // Primer prompt: el agente pasa a "trabajando" (así los eventos siguientes no cambian la actividad).
    manager.applyHook(AGENT_ID, hook({ event: 'UserPromptSubmit' }))
    updates.length = 0
    return { manager, ptys, updates }
  }

  it('agrupa las emisiones de subagentes: como mucho 4 por segundo y sin perder el último estado', () => {
    const { manager, updates } = setup()
    manager.applyHook(AGENT_ID, hook({ event: 'SubagentStart', agentId: 's1', agentType: 'Explore' }))
    expect(updates).toHaveLength(1) // la primera sale ya
    for (let i = 1; i <= 30; i++) {
      manager.applyHook(AGENT_ID, hook({ event: 'PreToolUse', agentId: 's1', agentType: 'Explore', toolName: 'Read', toolSummary: `Read f${i}.ts` }))
      vi.advanceTimersByTime(20)
    }
    // 600 ms de eventos cada 20 ms → la inicial y como mucho una por cada 250 ms.
    expect(updates.length).toBeLessThanOrEqual(4)
    vi.advanceTimersByTime(300)
    const last = updates[updates.length - 1] as AgentInfo
    expect(last.runtime.subagents[0]).toMatchObject({ currentAction: 'Read f30.ts', actionCount: 30 })
    const before = updates.length
    vi.advanceTimersByTime(2000)
    expect(updates).toHaveLength(before)
  })

  it('al salir el PTY, los subagentes en marcha pasan a interrupted (no con el Stop del principal)', () => {
    const { manager, ptys, updates } = setup()
    manager.applyHook(AGENT_ID, hook({ event: 'SubagentStart', agentId: 'bg', agentType: 'general-purpose' }))
    manager.applyHook(AGENT_ID, hook({ event: 'Stop' }))
    expect(manager.get(AGENT_ID).runtime.subagents[0]?.status).toBe('running')
    ;(ptys[0] as FakePty).exit(0)
    const last = updates[updates.length - 1] as AgentInfo
    expect(last.runtime.status).toBe('closed')
    expect(last.runtime.subagents[0]).toMatchObject({ status: 'interrupted', endedAt: NOW.toISOString() })
  })

  it('peekSubagent: error en español si no existe', async () => {
    const { manager } = setup()
    manager.applyHook(AGENT_ID, hook({ event: 'SubagentStart', agentId: 's1', agentType: 'Explore' }))
    const peek = await manager.peekSubagent(AGENT_ID, 's1')
    expect(peek).toMatchObject({ agentId: AGENT_ID, subagent: { id: 's1' }, actions: [], lastMessage: null })
    await expect(manager.peekSubagent(AGENT_ID, 'otro')).rejects.toThrow('Ese subagente no existe.')
  })

  it('setLimitShare emite solo si cambia', () => {
    const { manager, updates } = setup()
    manager.setLimitShare(AGENT_ID, 2.5)
    manager.setLimitShare(AGENT_ID, 2.5)
    expect(updates.map((u) => u.runtime.limitSharePercent)).toEqual([2.5])
  })
})
