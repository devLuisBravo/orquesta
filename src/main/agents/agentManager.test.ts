import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentAlert, AgentDataEvent, AgentDefaults, AgentInfo, AgentRecord } from '@shared/types'
import { AGENT_COLORS, DEFAULT_AGENT_DEFAULTS, SUMMARY_INSTRUCTION } from '@shared/types'
import type { PtyExitEvent, PtyProcess, PtySpawnOptions } from '../pty/ptyFactory'
import { AgentManager, buildPtyEnv, pickAgentColor } from './agentManager'
import type { AgentCascadeLaunch, AgentHookEvent, AgentLaunchPlan, AgentManagerDeps } from './agentManager'
import type { ProcessTreeOps } from './processTree'
import type { RequestInput } from './requests'
import { createSubagentFiles } from './subagents'
import { createClaudeAdapter } from '../providers/claude/claudeAdapter'
import { createGrokAdapter } from '../providers/grok/grokAdapter'
import { createProviderRegistry } from '../providers/registry'
import type { ProviderWorktrees } from '../providers/types'

class FakePty implements PtyProcess {
  readonly pid = 4242
  written: string[] = []
  resizes: [number, number][] = []
  killed = 0
  /** Si se define, el proceso sale al recibir N Ctrl+C. */
  exitOnCtrlC: number | null = 2
  exitOnKill = true
  private dataListeners: ((d: string) => void)[] = []
  private exitListeners: ((e: PtyExitEvent) => void)[] = []
  private ctrlC = 0

  constructor(readonly options: PtySpawnOptions) {}

  onData(l: (d: string) => void) {
    this.dataListeners.push(l)
    return { dispose: () => undefined }
  }
  onExit(l: (e: PtyExitEvent) => void) {
    this.exitListeners.push(l)
    return { dispose: () => undefined }
  }
  write(data: string): void {
    this.written.push(data)
    if (data === '\x03') {
      this.ctrlC++
      if (this.exitOnCtrlC !== null && this.ctrlC >= this.exitOnCtrlC) this.exit(0)
    }
  }
  resize(cols: number, rows: number): void {
    this.resizes.push([cols, rows])
  }
  kill(): void {
    this.killed++
    if (this.exitOnKill) this.exit(1)
  }
  emit(data: string): void {
    for (const l of this.dataListeners) l(data)
  }
  exit(exitCode: number): void {
    for (const l of this.exitListeners) l({ exitCode })
  }
}

const IDS = ['aaaaaaaa-2222-4333-8444-555555555555', 'bbbbbbbb-2222-4333-8444-555555555555']

function setup(overrides: Partial<AgentManagerDeps> = {}) {
  const ptys: FakePty[] = []
  const data: AgentDataEvent[] = []
  const updates: AgentInfo[] = []
  const persisted: AgentRecord[] = []
  const alerts: AgentAlert[] = []
  const removed: string[] = []
  let n = 0
  const deps: AgentManagerDeps = {
    ptyFactory: (o) => {
      const p = new FakePty(o)
      ptys.push(p)
      return p
    },
    platform: 'win32',
    persist: (r) => persisted.push(structuredClone(r)),
    emitData: (e) => data.push(e),
    emitUpdate: (i) => updates.push(i),
    emitAlert: (a) => alerts.push(a),
    onRemoved: (id) => removed.push(id),
    pathExists: async () => false,
    currentBranch: async () => null,
    processOps: null,
    newId: () => IDS[n++] as string,
    now: () => new Date('2026-12-03T10:00:00.000Z'),
    // Lotes fijos de 10 ms en estos tests (los de verdad, en «agrupa la salida: …»).
    options: { bufferMaxChars: 100, batchMs: 10, quietBatchMs: 10 },
    ...overrides
  }
  const manager = new AgentManager(deps)
  return { manager, ptys, data, updates, persisted, alerts, removed }
}

const PLAN: AgentLaunchPlan = {
  cliPath: 'C:\\x\\claude.exe',
  env: { Path: 'C:\\x', ELECTRON_RUN_AS_NODE: '1', CLAUDECODE: '1', ComSpec: 'C:\\Windows\\cmd.exe' },
  projectPath: 'C:\\dev\\a',
  title: 'Revisión "UI" home',
  kind: 'claude',
  agentName: null,
  worktree: null,
  branch: 'main'
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('AgentManager', () => {
  it('lanza claude con cwd, env limpio y argv entrecomillado', () => {
    const { manager, ptys, updates, persisted } = setup()
    const info = manager.launch({ ...PLAN, cols: 100, rows: 30 })
    const pty = ptys[0] as FakePty
    expect(pty.options.file).toBe('C:\\x\\claude.exe')
    expect(pty.options.args).toBe(`--session-id ${IDS[0]} --name "Revisión \\"UI\\" home"`)
    expect(pty.options.cwd).toBe('C:\\dev\\a')
    expect(pty.options.env).toMatchObject({ Path: 'C:\\x', TERM: 'xterm-256color', COLORTERM: 'truecolor' })
    expect(pty.options.env['ELECTRON_RUN_AS_NODE']).toBeUndefined()
    expect([pty.options.cols, pty.options.rows]).toEqual([100, 30])
    expect(info.runtime).toEqual({
      status: 'running',
      pid: 4242,
      exitCode: null,
      errorMessage: null,
      activity: 'idle',
      activitySince: '2026-12-03T10:00:00.000Z',
      workStartedAt: null,
      workEndedAt: null,
      waiting: null,
      sessionId: IDS[0],
      model: null,
      contextPercent: null,
      effort: null,
      costUsd: null,
      tokens: null,
      limitSharePercent: null,
      subagents: [],
      lastMessage: null,
      summary: null,
      request: null,
      turn: null
    })
    expect(info.record).toMatchObject({ id: IDS[0], branch: 'main', lastStatus: 'running' })
    expect(updates).toHaveLength(1)
    expect(persisted).toHaveLength(1)
  })

  it('agrupa la salida cada ~10 ms con seq incremental', () => {
    const { manager, ptys, data } = setup()
    manager.launch(PLAN)
    const pty = ptys[0] as FakePty
    pty.emit('a')
    pty.emit('b')
    expect(data).toHaveLength(0)
    vi.advanceTimersByTime(10)
    pty.emit('c')
    vi.advanceTimersByTime(10)
    expect(data).toEqual([
      { id: IDS[0], data: 'ab', seq: 1 },
      { id: IDS[0], data: 'c', seq: 2 }
    ])
  })

  it('agrupa la salida: tras un silencio, el primer lote enseguida; mientras no para, uno cada 32 ms como mucho', () => {
    const { manager, ptys, data } = setup({ options: { bufferMaxChars: 100 } })
    manager.launch(PLAN)
    const pty = ptys[0] as FakePty
    pty.emit('a')
    vi.advanceTimersByTime(3)
    pty.emit('b')
    expect(data).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(data).toEqual([{ id: IDS[0], data: 'ab', seq: 1 }])
    // Sigue saliendo: el siguiente lote, 32 ms después del anterior.
    pty.emit('c')
    vi.advanceTimersByTime(20)
    pty.emit('d')
    vi.advanceTimersByTime(11)
    expect(data).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(data.at(-1)).toEqual({ id: IDS[0], data: 'cd', seq: 2 })
    // Tras 32 ms sin salida, otra vez enseguida (el eco de lo que se teclea).
    vi.advanceTimersByTime(40)
    pty.emit('e')
    vi.advanceTimersByTime(4)
    expect(data.at(-1)).toEqual({ id: IDS[0], data: 'e', seq: 3 })
  })

  it('getBuffer emite lo pendiente y devuelve el seq del último trozo', () => {
    const { manager, ptys, data } = setup()
    manager.launch(PLAN)
    const pty = ptys[0] as FakePty
    pty.emit('hola ')
    vi.advanceTimersByTime(10)
    pty.emit('mundo')
    expect(manager.getBuffer(IDS[0] as string)).toEqual({ data: 'hola mundo', seq: 2 })
    expect(data.at(-1)).toEqual({ id: IDS[0], data: 'mundo', seq: 2 })
  })

  it('getBuffer con afterSeq: solo lo que falta (también lo pendiente) o todo con reset si ya no está', () => {
    const { manager, ptys, data } = setup()
    manager.launch(PLAN)
    const pty = ptys[0] as FakePty
    pty.emit('uno ')
    vi.advanceTimersByTime(10)
    pty.emit('dos ')
    vi.advanceTimersByTime(10)
    pty.emit('tres')
    expect(manager.getBuffer(IDS[0] as string, 1)).toEqual({ data: 'dos tres', seq: 3, epoch: expect.any(String), reset: false })
    expect(data.at(-1)).toEqual({ id: IDS[0], data: 'tres', seq: 3 })
    expect(manager.getBuffer(IDS[0] as string, 3)).toEqual({ data: '', seq: 3, epoch: expect.any(String), reset: false })
    // Tope de 100: lo de los primeros seq sale del buffer.
    pty.emit('x'.repeat(150))
    expect(manager.getBuffer(IDS[0] as string, 2)).toEqual({ data: 'x'.repeat(100), seq: 4, epoch: expect.any(String), reset: true })
    // Un epoch de otro buffer: todo con reset aunque el afterSeq cuadre; el suyo, delta.
    const { epoch } = manager.getBuffer(IDS[0] as string, 3)
    expect(manager.getBuffer(IDS[0] as string, 4, epoch)).toMatchObject({ data: '', seq: 4, reset: false })
    expect(manager.getBuffer(IDS[0] as string, 4, 'otro')).toMatchObject({ data: 'x'.repeat(100), seq: 4, reset: true })
  })

  it('el buffer respeta su tope y conserva lo más reciente', () => {
    const { manager, ptys } = setup()
    manager.launch(PLAN)
    const pty = ptys[0] as FakePty
    for (let i = 0; i < 30; i++) {
      pty.emit(String(i % 10).repeat(7))
      vi.advanceTimersByTime(10)
    }
    const buf = manager.getBuffer(IDS[0] as string)
    expect(buf.data).toHaveLength(100)
    expect(buf.data.endsWith('9999999')).toBe(true)
    expect(buf.seq).toBe(30)

    pty.emit('x'.repeat(250))
    vi.advanceTimersByTime(10)
    expect(manager.getBuffer(IDS[0] as string).data).toBe('x'.repeat(100))
  })

  it('cambiar de pestaña (resize, buffer, write) no mata nada; resize se reenvía', () => {
    const { manager, ptys } = setup()
    manager.launch(PLAN)
    const pty = ptys[0] as FakePty
    manager.resize(IDS[0] as string, 80, 24)
    manager.resize(IDS[0] as string, 79, 24)
    manager.getBuffer(IDS[0] as string)
    manager.write(IDS[0] as string, 'hola\x1b\r')
    expect(pty.resizes).toEqual([
      [80, 24],
      [79, 24]
    ])
    expect(pty.written).toEqual(['hola\x1b\r'])
    expect(pty.killed).toBe(0)
    expect(manager.get(IDS[0] as string).runtime.status).toBe('running')
  })

  it('cerrar: salida limpia con dos Ctrl+C separados y sin kill', async () => {
    const { manager, ptys, updates } = setup()
    manager.launch(PLAN)
    const pty = ptys[0] as FakePty
    const closing = manager.close(IDS[0] as string)
    await vi.advanceTimersByTimeAsync(0)
    expect(pty.written).toEqual(['\x03'])
    await vi.advanceTimersByTimeAsync(150)
    const info = await closing
    expect(pty.written).toEqual(['\x03', '\x03'])
    expect(pty.killed).toBe(0)
    expect(info.runtime).toMatchObject({ status: 'closed', exitCode: 0 })
    expect(updates.map((u) => u.runtime.status)).toEqual(['running', 'closing', 'closed'])
  })

  it('cerrar: si no sale en ~3 s, pty.kill() y queda closed aunque el código no sea 0', async () => {
    const { manager, ptys, persisted } = setup()
    manager.launch(PLAN)
    const pty = ptys[0] as FakePty
    pty.exitOnCtrlC = null
    const closing = manager.close(IDS[0] as string)
    await vi.advanceTimersByTimeAsync(150 + 2999)
    expect(pty.killed).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    const info = await closing
    expect(pty.killed).toBe(1)
    expect(info.runtime).toMatchObject({ status: 'closed', exitCode: 1, errorMessage: null })
    expect(persisted.at(-1)?.lastStatus).toBe('closed')
  })

  it('cerrar: si ni el kill produce exit, se da por cerrado tras la gracia', async () => {
    const { manager, ptys } = setup()
    manager.launch(PLAN)
    const pty = ptys[0] as FakePty
    pty.exitOnCtrlC = null
    pty.exitOnKill = false
    const closing = manager.close(IDS[0] as string)
    await vi.advanceTimersByTimeAsync(150 + 3000 + 2000)
    const info = await closing
    expect(info.runtime.status).toBe('closed')
  })

  it('close dos veces devuelve la misma promesa; close de uno cerrado no hace nada', async () => {
    const { manager, ptys } = setup()
    manager.launch(PLAN)
    const a = manager.close(IDS[0] as string)
    const b = manager.close(IDS[0] as string)
    expect(a).toBe(b)
    await vi.advanceTimersByTimeAsync(200)
    await a
    const again = await manager.close(IDS[0] as string)
    expect(again.runtime.status).toBe('closed')
    expect((ptys[0] as FakePty).written).toEqual(['\x03', '\x03'])
  })

  it('exit solo con código ≠ 0 → error; con 0 → closed', () => {
    const { manager, ptys } = setup()
    manager.launch(PLAN)
    manager.launch(PLAN)
    ;(ptys[0] as FakePty).exit(3)
    ;(ptys[1] as FakePty).exit(0)
    const [a, b] = manager.list()
    expect(a?.runtime).toMatchObject({ status: 'error', exitCode: 3 })
    expect(a?.runtime.errorMessage).toMatch(/código 3/)
    expect(a?.record.lastStatus).toBe('error')
    expect(b?.runtime).toMatchObject({ status: 'closed', exitCode: 0 })
    expect(manager.hasLiveAgents()).toBe(false)
  })

  it('exit vacía la salida pendiente antes de cambiar el estado', () => {
    const { manager, ptys, data } = setup()
    manager.launch(PLAN)
    ;(ptys[0] as FakePty).emit('adiós')
    ;(ptys[0] as FakePty).exit(0)
    expect(data).toEqual([{ id: IDS[0], data: 'adiós', seq: 1 }])
  })

  it('dismiss: solo si ya terminó', () => {
    const { manager, ptys } = setup()
    manager.launch(PLAN)
    expect(() => manager.dismiss(IDS[0] as string)).toThrow(/Cierra el agente/)
    ;(ptys[0] as FakePty).exit(0)
    manager.dismiss(IDS[0] as string)
    expect(manager.list()).toEqual([])
  })

  it('fallo al lanzar: registro en error con mensaje en español', () => {
    const { manager } = setup({
      ptyFactory: () => {
        throw new Error('File not found')
      }
    })
    const info = manager.launch(PLAN)
    expect(info.runtime.status).toBe('error')
    expect(info.runtime.errorMessage).toMatch(/No se pudo lanzar claude: File not found/)
  })

  it('worktree: -w <slug>, rama esperada y confirmación con git cuando aparece la carpeta', async () => {
    let exists = false
    const { manager, ptys, updates } = setup({
      pathExists: async () => exists,
      currentBranch: async () => 'worktree-dos'
    })
    const wt = { slug: 'dos', path: 'C:\\dev\\a\\.claude\\worktrees\\dos', baseRef: 'origin/main' }
    const info = manager.launch({ ...PLAN, title: 'Dos', worktree: wt })
    expect((ptys[0] as FakePty).options.args).toContain('-w dos')
    expect(info.record.branch).toBe('worktree-dos')
    await vi.advanceTimersByTimeAsync(3000)
    expect(manager.get(IDS[0] as string).record.worktree).toEqual(wt)
    exists = true
    await vi.advanceTimersByTimeAsync(1000)
    // Misma rama que la esperada: no hace falta otro update.
    expect(updates).toHaveLength(1)
  })

  it('worktree: si git da otra rama, se actualiza el registro', async () => {
    const { manager, updates } = setup({
      pathExists: async () => true,
      currentBranch: async () => 'worktree-dos-real'
    })
    manager.launch({ ...PLAN, worktree: { slug: 'dos', path: 'p', baseRef: null } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(manager.get(IDS[0] as string).record.branch).toBe('worktree-dos-real')
    expect(updates.at(-1)?.record.branch).toBe('worktree-dos-real')
  })

  it('Windows: foto del árbol antes de cerrar y mata supervivientes coincidentes', async () => {
    const T = '2026-12-03T10:00:00.0000000Z'
    const before = [
      { pid: 4242, ppid: 1, name: 'claude.exe', created: T },
      { pid: 5000, ppid: 4242, name: 'node.exe', created: T }
    ]
    let calls = 0
    const ops: ProcessTreeOps = {
      list: vi.fn(async () => (calls++ === 0 ? before : [before[1] as (typeof before)[number]])),
      kill: vi.fn()
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { manager } = setup({ processOps: ops })
    manager.launch(PLAN)
    const closing = manager.close(IDS[0] as string)
    await vi.advanceTimersByTimeAsync(200)
    await closing
    expect(ops.list).toHaveBeenCalledTimes(2)
    expect(ops.kill).toHaveBeenCalledWith(5000)
    expect(ops.kill).not.toHaveBeenCalledWith(4242)
    warn.mockRestore()
  })

  it('closeAll cierra todos los vivos', async () => {
    const { manager } = setup()
    manager.launch(PLAN)
    manager.launch(PLAN)
    const all = manager.closeAll()
    await vi.advanceTimersByTimeAsync(200)
    expect((await all).map((i) => i.runtime.status)).toEqual(['closed', 'closed'])
  })
})

describe('buildPtyEnv', () => {
  it('quita ORQUESTA_* heredadas de otra Orquesta', () => {
    expect(buildPtyEnv({ PATH: '/x', ORQUESTA_TOKEN: 't', ORQUESTA_PORT: '1', orquesta_agent_id: 'a' })).toEqual({
      PATH: '/x',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor'
    })
  })

  it('quita ELECTRON_* y CLAUDECODE y añade TERM/COLORTERM', () => {
    expect(buildPtyEnv({ PATH: '/x', ELECTRON_RENDERER_URL: 'u', electron_x: 'y', CLAUDECODE: '1', TERM: 'dumb' })).toEqual({
      PATH: '/x',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor'
    })
  })

  it('quita los marcadores de una sesión de Claude Code padre y conserva la config del usuario', () => {
    const env = buildPtyEnv({
      PATH: '/x',
      CLAUDE_PID: '1',
      CLAUDE_EFFORT: 'xhigh',
      CLAUDE_CODE_SESSION_ID: 'abc',
      CLAUDE_CODE_SESSION_ATTENDED: '1',
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDE_CODE_CHILD_NOTES_DIR: '/n',
      CLAUDE_CODE_MESSAGING_SOCKET: 'pipe',
      CLAUDE_CODE_MESSAGING_TOKEN: 'secret',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_EXECPATH: '/c',
      CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3',
      CLAUDE_CODE_USE_BEDROCK: '1',
      ANTHROPIC_MODEL: 'opus'
    })
    expect(env).toEqual({
      PATH: '/x',
      CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3',
      CLAUDE_CODE_USE_BEDROCK: '1',
      ANTHROPIC_MODEL: 'opus',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor'
    })
  })
})

describe('AgentManager: hooks, status line y tokens (Fase 2)', () => {
  const SESSION = { settingsPath: 'C:\\ud\\claude-session-settings.json', token: 'tok', port: 4567 }
  const NEW_SESSION = 'cccccccc-2222-4333-8444-555555555555'
  const hook = (event: AgentHookEvent['event'], extra: Partial<AgentHookEvent> = {}): AgentHookEvent => ({
    event,
    sessionId: null,
    agentId: null,
    notificationType: null,
    toolName: null,
    reason: null,
    ...extra
  })

  it('con sesión: --settings y ORQUESTA_TOKEN/PORT/AGENT_ID en el entorno', () => {
    const { manager, ptys } = setup()
    manager.launch({ ...PLAN, env: { ...PLAN.env, ORQUESTA_TOKEN: 'viejo' }, session: SESSION })
    const pty = ptys[0] as FakePty
    expect(pty.options.args).toContain(`--settings ${SESSION.settingsPath}`)
    expect(pty.options.env).toMatchObject({ ORQUESTA_TOKEN: 'tok', ORQUESTA_PORT: '4567', ORQUESTA_AGENT_ID: IDS[0] })
  })

  it('sin sesión: ni --settings ni variables ORQUESTA_*', () => {
    const { manager, ptys } = setup()
    manager.launch({ ...PLAN, env: { ...PLAN.env, ORQUESTA_TOKEN: 'viejo' } })
    const pty = ptys[0] as FakePty
    expect(pty.options.args).not.toContain('--settings')
    expect(Object.keys(pty.options.env).filter((k) => k.startsWith('ORQUESTA_'))).toEqual([])
  })

  it('permiso → naranja con aviso; aprobado → azul; Stop → verde con aviso', () => {
    const { manager, updates, alerts } = setup()
    manager.launch(PLAN)
    const id = IDS[0] as string
    manager.applyHook(id, hook('UserPromptSubmit'))
    expect(manager.get(id).runtime.activity).toBe('working')
    manager.applyHook(id, hook('PermissionRequest', { toolName: 'Write' }))
    manager.applyHook(id, hook('Notification', { notificationType: 'permission_prompt' }))
    expect(manager.get(id).runtime.activity).toBe('needs-input')
    manager.applyHook(id, hook('PostToolUse'))
    manager.applyHook(id, hook('Stop'))
    expect(manager.get(id).runtime.activity).toBe('done')
    expect(alerts).toEqual([
      { agentId: id, kind: 'attention' },
      { agentId: id, kind: 'done' }
    ])
    expect(updates.map((u) => u.runtime.activity)).toEqual(['idle', 'working', 'needs-input', 'working', 'done'])
  })

  it('encargo: empieza al trabajar, sigue en needs-input y waiting, acaba en done y se borra con /clear', () => {
    let t = Date.parse('2026-12-03T10:00:00.000Z')
    const { manager } = setup({ now: () => new Date(t) })
    manager.launch(PLAN)
    const id = IDS[0] as string
    const span = () => {
      const { workStartedAt, workEndedAt } = manager.get(id).runtime
      return [workStartedAt, workEndedAt]
    }
    const at = (min: number) => new Date(Date.parse('2026-12-03T10:00:00.000Z') + min * 60_000).toISOString()
    t = Date.parse(at(1))
    manager.applyHook(id, hook('UserPromptSubmit'))
    expect(span()).toEqual([at(1), null])
    t = Date.parse(at(2))
    manager.applyHook(id, hook('Notification', { notificationType: 'permission_prompt' }))
    t = Date.parse(at(3))
    manager.applyHook(id, hook('PostToolUse'))
    t = Date.parse(at(4))
    manager.applyHook(id, hook('Stop', { backgroundTasks: [{ type: 'shell', description: null }] }))
    expect(manager.get(id).runtime.activity).toBe('waiting')
    expect(span()).toEqual([at(1), null])
    t = Date.parse(at(5))
    manager.applyHook(id, hook('UserPromptSubmit'))
    t = Date.parse(at(6))
    manager.applyHook(id, hook('Stop', { backgroundTasks: [] }))
    expect(manager.get(id).runtime.activity).toBe('done')
    expect(span()).toEqual([at(1), at(6)])
    t = Date.parse(at(8))
    manager.applyHook(id, hook('UserPromptSubmit'))
    expect(span()).toEqual([at(8), null])
    manager.applyHook(id, hook('SessionEnd', { reason: 'clear' }))
    expect(span()).toEqual([null, null])
  })

  it('Stop con tareas en segundo plano → waiting sin aviso; runtime.waiting se rellena, se actualiza y se vacía', () => {
    const { manager, updates, alerts } = setup()
    manager.launch(PLAN)
    const id = IDS[0] as string
    manager.applyHook(id, hook('UserPromptSubmit'))
    const sub = { type: 'subagent', description: 'Revisar tests' }
    const shell = { type: 'shell', description: 'npm run dev' }
    manager.applyHook(id, hook('Stop', { backgroundTasks: [sub, shell], sessionCrons: 1 }))
    expect(manager.get(id).runtime).toMatchObject({ activity: 'waiting', waiting: { tasks: [sub, shell], crons: 1, goal: false } })
    expect(alerts).toEqual([])
    // Otro Stop en waiting: cambia lo que espera y se emite aunque la actividad no cambie.
    const count = updates.length
    manager.applyHook(id, hook('Stop', { backgroundTasks: [shell], sessionCrons: 1 }))
    expect(updates.length).toBe(count + 1)
    expect(updates.at(-1)?.runtime.waiting).toEqual({ tasks: [shell], crons: 1, goal: false })
    // Mismo Stop otra vez: nada que emitir.
    manager.applyHook(id, hook('Stop', { backgroundTasks: [shell], sessionCrons: 1 }))
    expect(updates.length).toBe(count + 1)
    // Un subagente no lo saca de waiting; el principal sí.
    manager.applyHook(id, hook('PreToolUse', { agentId: 'sub-1', toolName: 'Read', agentType: 'Explore' }))
    expect(manager.get(id).runtime.activity).toBe('waiting')
    manager.applyHook(id, hook('UserPromptSubmit'))
    expect(manager.get(id).runtime).toMatchObject({ activity: 'working', waiting: null })
    manager.applyHook(id, hook('Stop', { backgroundTasks: [], sessionCrons: 0 }))
    expect(manager.get(id).runtime).toMatchObject({ activity: 'done', waiting: null })
    expect(alerts).toEqual([{ agentId: id, kind: 'done' }])
  })

  it('Stop sin background_tasks (Claude Code antiguo): los subagentes en marcha del tracker → waiting', () => {
    const { manager, alerts } = setup()
    manager.launch(PLAN)
    const id = IDS[0] as string
    manager.applyHook(id, hook('UserPromptSubmit'))
    manager.applyHook(id, hook('SubagentStart', { agentId: 'sub-1', agentType: 'Explore' }))
    manager.applyHook(id, hook('Stop'))
    expect(manager.get(id).runtime).toMatchObject({ activity: 'waiting', waiting: { tasks: [{ type: 'subagent' }], crons: 0, goal: false } })
    expect(alerts).toEqual([])
    manager.applyHook(id, hook('SubagentStop', { agentId: 'sub-1', agentType: 'Explore' }))
    expect(manager.get(id).runtime.activity).toBe('waiting')
    // El resultado del subagente vuelve como un turno nuevo.
    manager.applyHook(id, hook('UserPromptSubmit'))
    manager.applyHook(id, hook('Stop'))
    expect(manager.get(id).runtime).toMatchObject({ activity: 'done', waiting: null })
    expect(alerts).toEqual([{ agentId: id, kind: 'done' }])
  })

  it('/goal: Stop sin tareas → waiting con goal; idle_prompt → done con aviso', () => {
    const { manager, alerts } = setup()
    manager.launch(PLAN)
    const id = IDS[0] as string
    manager.applyHook(id, hook('UserPromptSubmit', { prompt: '/goal los tests pasan' }))
    manager.applyHook(id, hook('Stop', { backgroundTasks: [], sessionCrons: 0 }))
    expect(manager.get(id).runtime).toMatchObject({ activity: 'waiting', waiting: { tasks: [], crons: 0, goal: true } })
    manager.applyHook(id, hook('Notification', { notificationType: 'idle_prompt' }))
    expect(manager.get(id).runtime).toMatchObject({ activity: 'done', waiting: null })
    expect(alerts).toEqual([{ agentId: id, kind: 'done' }])
  })

  it('Stop del principal: último mensaje y resumen; UserPromptSubmit los borra; los de subagentes no cuentan', () => {
    const { manager, updates } = setup()
    manager.launch(PLAN)
    const id = IDS[0] as string
    manager.applyHook(id, hook('UserPromptSubmit'))
    const message = 'Hecho el login.\n\n**Resumen:** login listo; revisa el PR.'
    manager.applyHook(id, hook('Stop', { lastAssistantMessage: message }))
    expect(manager.get(id).runtime).toMatchObject({
      lastMessage: message,
      summary: 'login listo; revisa el PR.'
    })
    expect(updates.at(-1)?.runtime.summary).toBe('login listo; revisa el PR.')
    // Un Stop con agent_id (subagente) no toca el resumen del agente.
    manager.applyHook(id, hook('Stop', { agentId: 'sub-1', lastAssistantMessage: 'Resumen: otra cosa' }))
    expect(manager.get(id).runtime.summary).toBe('login listo; revisa el PR.')
    const count = updates.length
    manager.applyHook(id, hook('UserPromptSubmit'))
    expect(manager.get(id).runtime).toMatchObject({ lastMessage: null, summary: null })
    expect(updates.length).toBe(count + 1)
    // Sin línea de resumen: mensaje sí, resumen null.
    manager.applyHook(id, hook('Stop', { lastAssistantMessage: 'Sin resumen.' }))
    expect(manager.get(id).runtime).toMatchObject({ lastMessage: 'Sin resumen.', summary: null })
  })

  it('tras /clear: nuevo session_id en runtime y currentSessionId persistido; asociación por session_id', () => {
    const { manager, persisted } = setup()
    manager.launch(PLAN)
    const id = IDS[0] as string
    expect(manager.resolveAgentId(null, id)).toBe(id)
    manager.applyHook(id, hook('SessionEnd', { reason: 'clear', sessionId: id }))
    manager.applyHook(id, hook('UserPromptSubmit', { sessionId: NEW_SESSION }))
    const info = manager.get(id)
    expect(info.runtime.sessionId).toBe(NEW_SESSION)
    expect(info.record.currentSessionId).toBe(NEW_SESSION)
    expect(persisted.at(-1)?.currentSessionId).toBe(NEW_SESSION)
    expect(manager.resolveAgentId(null, NEW_SESSION)).toBe(id)
    expect(manager.resolveAgentId('dddddddd-2222-4333-8444-555555555555', NEW_SESSION)).toBe(id)
    expect(manager.resolveAgentId(id, null)).toBe(id)
    expect(manager.resolveAgentId(null, 'eeeeeeee-2222-4333-8444-555555555555')).toBeNull()
  })

  it('status line: modelo, contexto y coste; undefined no toca nada', () => {
    const { manager, updates } = setup()
    manager.launch(PLAN)
    const id = IDS[0] as string
    manager.applyStatus(id, { sessionId: id, model: 'Opus 5.5', contextPercent: null, costUsd: 0.12 })
    manager.applyStatus(id, { sessionId: id, contextPercent: 42 })
    expect(manager.get(id).runtime).toMatchObject({ model: 'Opus 5.5', contextPercent: 42, costUsd: 0.12 })
    const before = updates.length
    manager.applyStatus(id, { sessionId: id, contextPercent: 42 })
    expect(updates).toHaveLength(before)
  })

  it('status line: si solo cambia el coste, se guarda pero no emite', () => {
    const { manager, updates } = setup()
    manager.launch(PLAN)
    const id = IDS[0] as string
    manager.applyStatus(id, { sessionId: id, model: 'Opus 5.5', contextPercent: 10, costUsd: 0.1 })
    const before = updates.length
    manager.applyStatus(id, { sessionId: id, model: 'Opus 5.5', contextPercent: 10, costUsd: 0.25 })
    expect(updates).toHaveLength(before)
    expect(manager.get(id).runtime.costUsd).toBe(0.25)
    manager.applyStatus(id, { sessionId: id, contextPercent: 11, costUsd: 0.3 })
    expect(updates).toHaveLength(before + 1)
    expect(updates.at(-1)?.runtime).toMatchObject({ contextPercent: 11, costUsd: 0.3 })
  })

  it('tokens: se emiten y se copian', () => {
    const { manager, updates } = setup()
    manager.launch(PLAN)
    const id = IDS[0] as string
    manager.setTokens(id, { input: 1, output: 2, cacheCreation: 3, cacheRead: 4 })
    expect(updates.at(-1)?.runtime.tokens).toEqual({ input: 1, output: 2, cacheCreation: 3, cacheRead: 4 })
    manager.setTokens(id, null)
    expect(manager.get(id).runtime.tokens).toBeNull()
  })

  it('salida con código ≠ 0 no pedida → failed con aviso error; cierre nuestro → sin aviso', async () => {
    const { manager, ptys, alerts } = setup()
    manager.launch(PLAN)
    manager.launch(PLAN)
    ;(ptys[0] as FakePty).exit(2)
    expect(manager.get(IDS[0] as string).runtime.activity).toBe('failed')
    const closing = manager.close(IDS[1] as string)
    await vi.runAllTimersAsync()
    await closing
    expect(manager.get(IDS[1] as string).runtime.activity).toBe('idle')
    expect(alerts).toEqual([{ agentId: IDS[0], kind: 'error' }])
  })

  it('hooks de un agente cerrado se ignoran; dismiss avisa con onRemoved', () => {
    const { manager, ptys, alerts, removed } = setup()
    manager.launch(PLAN)
    const id = IDS[0] as string
    ;(ptys[0] as FakePty).exit(0)
    manager.applyHook(id, hook('PermissionRequest'))
    expect(manager.get(id).runtime.activity).toBe('idle')
    expect(alerts).toEqual([])
    manager.dismiss(id)
    expect(removed).toEqual([id])
  })
})

describe('colores', () => {
  const uuid = (i: number) => `${String(i).padStart(8, '0')}-2222-4333-8444-555555555555`

  it('pickAgentColor: aleatorio entre los libres; con todos usados, entre los menos usados', () => {
    expect(pickAgentColor([], () => 0)).toBe(AGENT_COLORS[0])
    expect(pickAgentColor(['violet', undefined], () => 0)).toBe('teal')
    const free = AGENT_COLORS.filter((c) => c !== 'violet' && c !== 'teal')
    for (let i = 0; i < 12; i++) expect(free).toContain(pickAgentColor(['violet', 'teal'], () => i / 12))
    const all = [...AGENT_COLORS, ...AGENT_COLORS.filter((c) => c !== 'cyan' && c !== 'lime')]
    expect(pickAgentColor(all, () => 0)).toBe('cyan')
    expect(pickAgentColor(all, () => 0.999)).toBe('lime')
  })

  it('sin color pedido no repite color con agentes vivos del proyecto; el pedido manda', () => {
    let n = 0
    const { manager, ptys } = setup({ newId: () => uuid(n++) })
    const first = Array.from({ length: 8 }, () => manager.launch(PLAN).record.color)
    expect(new Set(first).size).toBe(8)
    // Otro proyecto no cuenta: siempre hay libres.
    expect(AGENT_COLORS).toContain(manager.launch({ ...PLAN, projectPath: 'C:\\dev\\b' }).record.color)
    // Un agente cerrado deja libre su color.
    const freed = first[0]
    ;(ptys[0] as FakePty).exit(0)
    const used = manager.liveAgents((r) => r.projectPath === PLAN.projectPath).map((r) => r.color)
    expect(used).not.toContain(freed)
    // El color pedido manda, aunque esté en uso.
    expect(manager.launch({ ...PLAN, color: first[1] }).record.color).toBe(first[1])
  })

  it('setColor lo cambia, lo persiste y emite agentUpdate', () => {
    const { manager, updates, persisted } = setup()
    const info = manager.launch(PLAN)
    const result = manager.setColor(info.record.id, 'lime')
    expect(result.record.color).toBe('lime')
    expect(persisted.at(-1)?.color).toBe('lime')
    expect(updates.at(-1)?.record.color).toBe('lime')
    expect(() => manager.setColor('cccccccc-2222-4333-8444-555555555555', 'lime')).toThrow()
  })
})

describe('AgentManager: reanudar y cierre de la app (Fase 5)', () => {
  const SESSION = { settingsPath: 'C:\\o\\session.json', token: 'tok', port: 4567 }
  const STORED: AgentRecord = {
    id: 'dddddddd-2222-4333-8444-555555555555',
    title: 'Dormido',
    projectPath: 'C:\\dev\\a',
    kind: 'orchestrator',
    agentName: 'orquestador',
    worktree: { slug: 'dormido', path: 'C:\\dev\\a\\.claude\\worktrees\\dormido', baseRef: 'main' },
    branch: 'worktree-dormido',
    model: 'opus',
    effort: 'high',
    permissionMode: 'acceptEdits',
    createdAt: '2026-11-01T10:00:00.000Z',
    lastStatus: 'closed',
    currentSessionId: 'eeeeeeee-2222-4333-8444-555555555555',
    color: 'coral',
    archivedAt: '2026-11-02T10:00:00.000Z',
    endedWithApp: true
  }
  const RESUME = { cliPath: 'C:\\x\\claude.exe', env: { Path: 'C:\\x', CLAUDECODE: '1' }, session: SESSION }

  it('lanzar y reanudar desactivan la vista de agentes (segundo plano), aunque el entorno diga 0', () => {
    const { manager, ptys } = setup()
    manager.launch({ ...PLAN, env: { ...PLAN.env, CLAUDE_CODE_DISABLE_AGENT_VIEW: '0' } })
    manager.resume(PLAIN, { ...RESUME, env: { ...RESUME.env, CLAUDE_CODE_DISABLE_AGENT_VIEW: '0' }, worktreeExists: false })
    expect((ptys[0] as FakePty).options.env['CLAUDE_CODE_DISABLE_AGENT_VIEW']).toBe('1')
    expect((ptys[1] as FakePty).options.env['CLAUDE_CODE_DISABLE_AGENT_VIEW']).toBe('1')
  })

  it('argumentos y entorno: --worktree, --resume de la última sesión, permisos y settings; sin --session-id', () => {
    const { manager, ptys, persisted } = setup()
    const info = manager.resume(STORED, { ...RESUME, worktreeExists: true, cols: 90, rows: 20 })
    const pty = ptys[0] as FakePty
    expect(pty.options.args).toBe(
      `--worktree dormido --resume ${STORED.currentSessionId} --permission-mode acceptEdits --effort high --settings C:\\o\\session.json`
    )
    expect(pty.options.args).not.toContain('--session-id')
    expect(pty.options.args).not.toContain('--model')
    expect(pty.options.args).not.toContain('--agent')
    expect(pty.options.cwd).toBe('C:\\dev\\a')
    expect([pty.options.cols, pty.options.rows]).toEqual([90, 20])
    expect(pty.options.env).toMatchObject({ ORQUESTA_TOKEN: 'tok', ORQUESTA_PORT: '4567', ORQUESTA_AGENT_ID: STORED.id })
    expect(pty.options.env['CLAUDECODE']).toBeUndefined()
    // Mismo agente: id, título y color; desarchivado y sin endedWithApp.
    expect(info.record).toMatchObject({ id: STORED.id, title: 'Dormido', color: 'coral', lastStatus: 'running' })
    expect(info.record.archivedAt).toBeUndefined()
    expect(info.record.endedWithApp).toBeUndefined()
    expect(persisted.at(-1)?.archivedAt).toBeUndefined()
    expect(info.runtime).toMatchObject({ status: 'running', activity: 'idle', sessionId: STORED.currentSessionId, tokens: null })
    // El registro de entrada no se toca.
    expect(STORED.archivedAt).toBeDefined()
    expect(manager.has(STORED.id)).toBe(true)
    expect(manager.isLive(STORED.id)).toBe(true)
  })

  it('sin currentSessionId reanuda con el id; sin worktree, sin --worktree', () => {
    const { manager, ptys } = setup()
    const { currentSessionId: _omit, ...noCurrent } = STORED
    manager.resume({ ...noCurrent, worktree: null, permissionMode: null }, { ...RESUME, session: null, worktreeExists: false })
    expect((ptys[0] as FakePty).options.args).toBe(`--resume ${STORED.id} --effort high`)
  })

  it('si la carpeta del worktree ya no existe se niega (no reanuda en la rama de la raíz) y no toca el registro', () => {
    const { manager, ptys, persisted } = setup()
    expect(() => manager.resume(STORED, { ...RESUME, worktreeExists: false })).toThrow(
      `El worktree de este agente ya no existe (${STORED.worktree?.path}). Archívalo, o vuelve a crear el worktree con git si quieres reanudarlo.`
    )
    expect(ptys).toHaveLength(0)
    expect(persisted).toHaveLength(0)
    expect(manager.has(STORED.id)).toBe(false)
  })

  it('no reanuda un agente vivo', () => {
    const { manager } = setup()
    const info = manager.launch(PLAN)
    expect(() => manager.resume(info.record, { ...RESUME, worktreeExists: false })).toThrow('ya está en marcha')
  })

  it('uno de esta sesión ya cerrado: mismo id, la terminal sigue (seq) y se reinician los tokens', async () => {
    const { manager, ptys, data, removed } = setup()
    const info = manager.launch(PLAN)
    ;(ptys[0] as FakePty).emit('hola')
    const closing = manager.close(info.record.id)
    await vi.advanceTimersByTimeAsync(200)
    await closing
    const lastSeq = data.at(-1)?.seq as number
    const again = manager.resume(info.record, { ...RESUME, worktreeExists: false })
    expect(again.record.id).toBe(info.record.id)
    expect(manager.list()).toHaveLength(1)
    expect(removed).toEqual([info.record.id])
    ;(ptys[1] as FakePty).emit('otra vez')
    vi.advanceTimersByTime(20)
    expect(data.at(-1)).toEqual({ id: info.record.id, data: 'otra vez', seq: lastSeq + 1 })
    expect(manager.getBuffer(info.record.id).data).toBe('holaotra vez')
  })

  const PLAIN: AgentRecord = { ...STORED, worktree: null }

  it('«No conversation found» y sale a los 2 s: error en español aunque salga con 0', () => {
    const { manager, ptys } = setup()
    manager.resume(PLAIN, { ...RESUME, worktreeExists: false })
    const pty = ptys[0] as FakePty
    pty.emit('\x1b[31mNo conversation fo')
    pty.emit('und with session ID: x\x1b[39m\r\n')
    vi.advanceTimersByTime(2000)
    pty.exit(0)
    const after = manager.get(PLAIN.id)
    expect(after.runtime.status).toBe('error')
    expect(after.runtime.errorMessage).toBe(
      'La conversación ya no existe (Claude Code borra las conversaciones de más de 30 días). Puedes archivar este agente.'
    )
    expect(after.record.lastStatus).toBe('error')
  })

  it('sesión viva en segundo plano y sale pronto con 1: error con el id corto', () => {
    const { manager, ptys } = setup()
    manager.resume(PLAIN, { ...RESUME, worktreeExists: false })
    const pty = ptys[0] as FakePty
    pty.emit('\x1b[31mRun `claude attach x` to open it, or `claude st')
    pty.emit('op x` first to resume it here. Add --fork-session to branch off a copy.\x1b[39m\r\n')
    vi.advanceTimersByTime(2000)
    pty.exit(1)
    const after = manager.get(PLAIN.id)
    const shortId = (PLAIN.currentSessionId ?? PLAIN.id).slice(0, 8)
    expect(after.runtime.status).toBe('error')
    expect(after.runtime.errorMessage).toBe(
      `Esta conversación sigue abierta en segundo plano en Claude Code. Ciérrala con \`claude stop ${shortId}\` en una terminal y vuelve a reanudar.`
    )
    expect(after.record.lastStatus).toBe('error')
  })

  it('el texto de segundo plano con el proceso vivo o pasados 15 s no es ese error', () => {
    const { manager, ptys } = setup()
    manager.resume(PLAIN, { ...RESUME, worktreeExists: false })
    const pty = ptys[0] as FakePty
    pty.emit('`claude stop x` first ... --fork-session')
    vi.advanceTimersByTime(2000)
    expect(manager.get(PLAIN.id).runtime).toMatchObject({ status: 'running', errorMessage: null })
    vi.advanceTimersByTime(14000)
    pty.exit(1)
    expect(manager.get(PLAIN.id).runtime.errorMessage).toBe('claude terminó con código 1.')
  })

  it('la frase en la propia conversación con el proceso vivo no es un error', () => {
    const { manager, ptys, updates } = setup()
    manager.resume(PLAIN, { ...RESUME, worktreeExists: false })
    const pty = ptys[0] as FakePty
    pty.emit('> busca dónde imprimimos "No conversation found"\r\n')
    vi.advanceTimersByTime(2000)
    expect(manager.get(PLAIN.id).runtime).toMatchObject({ status: 'running', errorMessage: null })
    expect(updates.every((u) => u.runtime.errorMessage === null)).toBe(true)
    // Pasado el margen, salir con 0 es un cierre normal.
    vi.advanceTimersByTime(14000)
    pty.exit(0)
    expect(manager.get(PLAIN.id).runtime).toMatchObject({ status: 'closed', errorMessage: null })
  })

  it('cerrado por nosotros con la frase en pantalla: closed, no error', async () => {
    const { manager, ptys } = setup()
    manager.resume(PLAIN, { ...RESUME, worktreeExists: false })
    ;(ptys[0] as FakePty).emit('No conversation found')
    const closing = manager.close(PLAIN.id)
    await vi.advanceTimersByTimeAsync(200)
    expect((await closing).runtime).toMatchObject({ status: 'closed', errorMessage: null })
  })

  it('pasados ~15 s ya no se busca el aviso', () => {
    const { manager, ptys } = setup()
    manager.resume(PLAIN, { ...RESUME, worktreeExists: false })
    vi.advanceTimersByTime(15001)
    ;(ptys[0] as FakePty).emit('No conversation found')
    ;(ptys[0] as FakePty).exit(1)
    expect(manager.get(PLAIN.id).runtime.errorMessage).toBe('claude terminó con código 1.')
  })

  it('closeAll del cierre de la app marca endedWithApp en los vivos antes de guardar', async () => {
    let n = 0
    const { manager, ptys, persisted } = setup({ newId: () => IDS[n++] as string })
    const a = manager.launch(PLAN)
    const b = manager.launch(PLAN)
    ;(ptys[1] as FakePty).exit(0)
    const all = manager.closeAll({ endedWithApp: true })
    await vi.advanceTimersByTimeAsync(200)
    await all
    const last = (id: string) => persisted.filter((r) => r.id === id).at(-1)
    expect(last(a.record.id)).toMatchObject({ endedWithApp: true, lastStatus: 'closed' })
    expect(last(b.record.id)?.endedWithApp).toBeUndefined()
  })

  it('closeAll normal no marca nada', async () => {
    const { manager, persisted } = setup()
    manager.launch(PLAN)
    const all = manager.closeAll()
    await vi.advanceTimersByTimeAsync(200)
    await all
    expect(persisted.some((r) => r.endedWithApp)).toBe(false)
  })
})

describe('AgentManager: modo orquestador', () => {
  const DEFAULTS: AgentDefaults = {
    ...DEFAULT_AGENT_DEFAULTS,
    orchestrate: true,
    instructions: 'Reparte el trabajo.',
    maxConcurrentSubagents: 3,
    maxSpawnDepth: 2,
    subagentModel: 'sonnet',
    // Aquí solo el modo orquestador; el resumen va en su propio bloque.
    summary: false
  }
  const FILE = '/u/orchestrator-instructions.md'

  function orchSetup(defaults: AgentDefaults = DEFAULTS) {
    const ensured: string[] = []
    let current = defaults
    const ctx = setup({
      platform: 'linux',
      agentDefaults: () => current,
      instructionsFile: {
        ensure: (text) => {
          ensured.push(text)
          return FILE
        }
      }
    })
    return { ...ctx, ensured, setDefaults: (d: AgentDefaults) => (current = d) }
  }
  const argsOf = (pty: FakePty): string[] => pty.options.args as string[]

  it('por defecto (agentDefaults.orchestrate): instrucciones por archivo y límites en el entorno', () => {
    const { manager, ptys, ensured, persisted } = orchSetup()
    const info = manager.launch({ ...PLAN, env: { PATH: '/x', CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '9' } })
    const pty = ptys[0] as FakePty
    expect(argsOf(pty).slice(-2)).toEqual(['--append-system-prompt-file', FILE])
    expect(ensured).toEqual(['Reparte el trabajo.'])
    expect(pty.options.env).toMatchObject({
      CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3',
      CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '2',
      CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet'
    })
    expect(info.record.orchestrate).toBe(true)
    expect(persisted.at(-1)?.orchestrate).toBe(true)
  })

  it('orchestrate: false en la petición manda sobre los predeterminados', () => {
    const { manager, ptys, ensured } = orchSetup()
    const info = manager.launch({ ...PLAN, orchestrate: false })
    const pty = ptys[0] as FakePty
    expect(argsOf(pty)).not.toContain('--append-system-prompt-file')
    expect(ensured).toEqual([])
    expect(pty.options.env['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS']).toBeUndefined()
    expect(info.record.orchestrate).toBeUndefined()
  })

  it('orchestrate: true en la petición aunque los predeterminados digan que no', () => {
    const { manager, ptys } = orchSetup({ ...DEFAULTS, orchestrate: false })
    manager.launch({ ...PLAN, orchestrate: true })
    expect(argsOf(ptys[0] as FakePty)).toContain('--append-system-prompt-file')
  })

  it('kind orchestrator: sin archivo (manda --agent) pero con los límites', () => {
    const { manager, ptys, ensured } = orchSetup()
    manager.launch({ ...PLAN, kind: 'orchestrator', agentName: 'orquestador' })
    const pty = ptys[0] as FakePty
    expect(argsOf(pty)).toContain('--agent')
    expect(argsOf(pty)).not.toContain('--append-system-prompt-file')
    expect(ensured).toEqual([])
    expect(pty.options.env['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS']).toBe('3')
  })

  it('valores null no se ponen; instrucciones vacías, sin archivo', () => {
    const { manager, ptys, ensured } = orchSetup({
      ...DEFAULTS,
      instructions: '  \n',
      maxConcurrentSubagents: null,
      maxSpawnDepth: null,
      subagentModel: null
    })
    manager.launch({ ...PLAN, env: { PATH: '/x', CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '9' } })
    const pty = ptys[0] as FakePty
    expect(argsOf(pty)).not.toContain('--append-system-prompt-file')
    expect(ensured).toEqual([])
    // La heredada del usuario se conserva.
    expect(pty.options.env['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS']).toBe('9')
    expect(pty.options.env['CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH']).toBeUndefined()
    expect(pty.options.env['CLAUDE_CODE_SUBAGENT_MODEL']).toBeUndefined()
  })

  it('si no se pudo escribir el archivo, se lanza sin el flag', () => {
    const { manager, ptys } = setup({ platform: 'linux', agentDefaults: () => DEFAULTS, instructionsFile: { ensure: () => null } })
    manager.launch(PLAN)
    expect(argsOf(ptys[0] as FakePty)).not.toContain('--append-system-prompt-file')
  })

  it('al reanudar: vuelve a pasar el archivo y los límites actuales', () => {
    const { manager, ptys, ensured, setDefaults } = orchSetup()
    const info = manager.launch(PLAN)
    ;(ptys[0] as FakePty).exit(0)
    setDefaults({ ...DEFAULTS, maxConcurrentSubagents: 5, orchestrate: false })
    manager.resume(info.record, { cliPath: '/x/claude', env: { PATH: '/x' }, worktreeExists: false })
    const pty = ptys[1] as FakePty
    expect(argsOf(pty)).toContain('--resume')
    expect(argsOf(pty).slice(-2)).toEqual(['--append-system-prompt-file', FILE])
    expect(pty.options.env['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS']).toBe('5')
    expect(ensured).toHaveLength(2)
  })

  it('al reanudar: kind orchestrator sin archivo; registro sin orchestrate, nada', () => {
    const { manager, ptys } = orchSetup()
    const base: AgentRecord = {
      id: 'ffffffff-2222-4333-8444-555555555555',
      title: 'Dormido',
      projectPath: '/dev/a',
      kind: 'orchestrator',
      agentName: 'orquestador',
      worktree: null,
      branch: 'main',
      model: null,
      effort: null,
      permissionMode: null,
      createdAt: '2026-11-01T10:00:00.000Z',
      lastStatus: 'closed'
    }
    manager.resume({ ...base, orchestrate: true }, { cliPath: '/x/claude', env: {}, worktreeExists: false })
    let pty = ptys[0] as FakePty
    expect(argsOf(pty)).not.toContain('--append-system-prompt-file')
    expect(pty.options.env['CLAUDE_CODE_SUBAGENT_MODEL']).toBe('sonnet')
    pty.exit(0)
    manager.resume({ ...base, id: 'abababab-2222-4333-8444-555555555555', kind: 'claude' }, { cliPath: '/x/claude', env: {}, worktreeExists: false })
    pty = ptys[1] as FakePty
    expect(argsOf(pty)).not.toContain('--append-system-prompt-file')
    expect(pty.options.env['CLAUDE_CODE_SUBAGENT_MODEL']).toBeUndefined()
  })
})

describe('AgentManager: prompt de sistema añadido (orquestador y resumen)', () => {
  const FILE = '/u/orchestrator-instructions.md'
  const base: AgentDefaults = { ...DEFAULT_AGENT_DEFAULTS, instructions: 'Reparte el trabajo.' }

  function run(defaults: AgentDefaults, plan: Partial<AgentLaunchPlan> = {}) {
    const ensured: string[] = []
    const { manager, ptys } = setup({
      platform: 'linux',
      agentDefaults: () => defaults,
      instructionsFile: { ensure: (text) => (ensured.push(text), FILE) }
    })
    manager.launch({ ...PLAN, ...plan })
    return { args: (ptys[0] as FakePty).options.args as string[], ensured, manager, ptys }
  }

  it('orquestador + resumen: las dos cosas, separadas por una línea en blanco', () => {
    const { args, ensured } = run({ ...base, orchestrate: true, summary: true })
    expect(args.slice(-2)).toEqual(['--append-system-prompt-file', FILE])
    expect(ensured).toEqual([`Reparte el trabajo.\n\n${SUMMARY_INSTRUCTION}`])
  })

  it('orquestador sin resumen: solo las instrucciones', () => {
    const { ensured } = run({ ...base, orchestrate: true, summary: false })
    expect(ensured).toEqual(['Reparte el trabajo.'])
  })

  it('modo orquestador apagado con resumen: solo el resumen, sin límites en el entorno', () => {
    const { args, ensured, ptys } = run({ ...base, orchestrate: false, summary: true, maxConcurrentSubagents: 3 })
    expect(args.slice(-2)).toEqual(['--append-system-prompt-file', FILE])
    expect(ensured).toEqual([SUMMARY_INSTRUCTION])
    expect((ptys[0] as FakePty).options.env['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS']).toBeUndefined()
  })

  it('apagado y sin resumen: no se pasa nada', () => {
    const { args, ensured } = run({ ...base, orchestrate: false, summary: false })
    expect(args).not.toContain('--append-system-prompt-file')
    expect(ensured).toEqual([])
  })

  it('kind orchestrator: solo el resumen (las instrucciones las pone su orquestador.md)', () => {
    const { args, ensured } = run({ ...base, orchestrate: true, summary: true }, { kind: 'orchestrator', agentName: 'orquestador' })
    expect(args).toContain('--agent')
    expect(args.slice(-2)).toEqual(['--append-system-prompt-file', FILE])
    expect(ensured).toEqual([SUMMARY_INSTRUCTION])
  })

  it('al reanudar sin modo orquestador: el resumen también', () => {
    const { manager, ptys, ensured } = run({ ...base, orchestrate: false, summary: true })
    const info = manager.get(IDS[0] as string)
    ;(ptys[0] as FakePty).exit(0)
    manager.resume(info.record, { cliPath: '/x/claude', env: { PATH: '/x' }, worktreeExists: false })
    const args = (ptys[1] as FakePty).options.args as string[]
    expect(args).toContain('--resume')
    expect(args.slice(-2)).toEqual(['--append-system-prompt-file', FILE])
    expect(ensured).toEqual([SUMMARY_INSTRUCTION, SUMMARY_INSTRUCTION])
  })
})

describe('AgentManager: cascada (archivos por lanzamiento)', () => {
  const RUN = '/u/cascade/run/0123456789abcdef'
  const SESSION = { settingsPath: '/u/claude-session-settings.json', token: 't0k3n', port: 4321 }
  const CASCADE: AgentCascadeLaunch = {
    settingsPath: `${RUN}/settings.json`,
    mcpConfigPath: `${RUN}/mcp.json`,
    addDir: `${RUN}/heredado`,
    promptPath: `${RUN}/prompt.md`,
    env: { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '4' },
    runDir: RUN
  }

  function cascadeSetup() {
    const ensured: string[] = []
    const ctx = setup({
      platform: 'linux',
      agentDefaults: () => ({ ...DEFAULT_AGENT_DEFAULTS, orchestrate: true, maxConcurrentSubagents: 9 }),
      instructionsFile: { ensure: (text) => (ensured.push(text), '/u/prompts/x.md') }
    })
    return { ...ctx, ensured }
  }
  const argsOf = (pty: FakePty): string[] => pty.options.args as string[]

  it('con la cascada: sus archivos y su entorno, sin leer agentDefaults ni escribir el prompt aparte', () => {
    const { manager, ptys, ensured } = cascadeSetup()
    const info = manager.launch({ ...PLAN, model: 'opus', orchestrate: true, session: SESSION, cascade: CASCADE })
    const pty = ptys[0] as FakePty
    expect(argsOf(pty).slice(4)).toEqual([
      '--model', 'opus',
      '--settings', `${RUN}/settings.json`,
      '--mcp-config', `${RUN}/mcp.json`,
      '--add-dir', `${RUN}/heredado`,
      '--append-system-prompt-file', `${RUN}/prompt.md`
    ])
    expect(ensured).toEqual([])
    expect(pty.options.env).toMatchObject({ CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '4', ORQUESTA_TOKEN: 't0k3n', ORQUESTA_PORT: '4321' })
    expect(pty.options.env['CLAUDE_CODE_DISABLE_AGENT_VIEW']).toBe('1')
    expect(info.record.orchestrate).toBe(true)
    expect(manager.cascadeDirsInUse()).toEqual(new Set([RUN]))
    pty.exit(0)
    expect(manager.cascadeDirsInUse()).toEqual(new Set())
  })

  it('sin nada heredado: el settings de la sesión tal cual y el prompt por contenido', () => {
    const { manager, ptys } = cascadeSetup()
    manager.launch({
      ...PLAN,
      orchestrate: false,
      session: SESSION,
      cascade: { settingsPath: null, mcpConfigPath: null, addDir: null, promptPath: `${RUN}/prompt.md`, env: {}, runDir: RUN }
    })
    const pty = ptys[0] as FakePty
    expect(argsOf(pty).slice(4)).toEqual(['--settings', SESSION.settingsPath, '--append-system-prompt-file', `${RUN}/prompt.md`])
    expect(pty.options.env['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS']).toBeUndefined()
  })

  it('al reanudar con la cascada: sus archivos detrás de --resume, y los flags del registro', () => {
    const { manager, ptys } = cascadeSetup()
    const info = manager.launch({ ...PLAN, effort: 'high', permissionMode: 'plan', orchestrate: true, cascade: CASCADE })
    ;(ptys[0] as FakePty).exit(0)
    const next = { ...CASCADE, mcpConfigPath: null, addDir: null, runDir: '/u/cascade/run/fedcba9876543210' }
    manager.resume(info.record, { cliPath: '/x/claude', env: { PATH: '/x' }, worktreeExists: false, session: SESSION, cascade: next })
    expect(argsOf(ptys[1] as FakePty)).toEqual([
      '--resume', IDS[0],
      '--permission-mode', 'plan',
      '--effort', 'high',
      '--settings', `${RUN}/settings.json`,
      '--append-system-prompt-file', `${RUN}/prompt.md`
    ])
    expect(manager.cascadeDirsInUse()).toEqual(new Set(['/u/cascade/run/fedcba9876543210']))
  })
})

describe('AgentManager: cuentas', () => {
  const ACCOUNT = '99999999-2222-4333-8444-555555555555'
  const PRIMARY = '88888888-2222-4333-8444-555555555555'
  const ACCOUNT_DIR = 'C:\\Users\\u\\AppData\\Roaming\\Orquesta\\accounts\\9999'

  it('lanza con el CLAUDE_CONFIG_DIR de su cuenta y guarda accountId en el registro', () => {
    const { manager, ptys, persisted } = setup()
    const info = manager.launch({ ...PLAN, env: { ...PLAN.env, CLAUDE_CONFIG_DIR: ACCOUNT_DIR }, accountId: ACCOUNT })
    expect((ptys[0] as FakePty).options.env['CLAUDE_CONFIG_DIR']).toBe(ACCOUNT_DIR)
    expect(info.record.accountId).toBe(ACCOUNT)
    expect(persisted.at(-1)?.accountId).toBe(ACCOUNT)
    expect(manager.accountIdOf(IDS[0] as string)).toBe(ACCOUNT)
    expect(manager.accountIdOf('ffffffff-2222-4333-8444-555555555555')).toBeNull()
  })

  it('cuenta 1 (entorno heredado): el entorno tal cual, sin CLAUDE_CONFIG_DIR añadido', () => {
    const { manager, ptys } = setup()
    manager.launch({ ...PLAN, accountId: PRIMARY })
    expect((ptys[0] as FakePty).options.env['CLAUDE_CONFIG_DIR']).toBeUndefined()
  })

  it('subagentes: el lector de archivos es el de la cuenta del agente', () => {
    const seen: (string | undefined)[] = []
    const { manager } = setup({
      subagentFilesFor: (record) => {
        seen.push(record.accountId)
        return null
      }
    })
    manager.launch({ ...PLAN, accountId: ACCOUNT })
    expect(seen).toEqual([ACCOUNT])
  })

  it('reanudar: la misma cuenta; un registro anterior a las cuentas se anota con la 1', () => {
    const { manager, ptys } = setup()
    const old: AgentRecord = {
      id: 'dddddddd-2222-4333-8444-555555555555',
      title: 'Viejo',
      projectPath: 'C:\\dev\\a',
      kind: 'claude',
      agentName: null,
      worktree: null,
      branch: 'main',
      model: null,
      effort: null,
      permissionMode: null,
      createdAt: '2026-11-01T10:00:00.000Z',
      lastStatus: 'closed'
    }
    const resumed = manager.resume(old, { cliPath: 'C:\\x\\claude.exe', env: { Path: 'C:\\x' }, worktreeExists: false, accountId: PRIMARY })
    expect(resumed.record.accountId).toBe(PRIMARY)
    ;(ptys[0] as FakePty).exit(0)
    // Con cuenta propia, se conserva aunque el plan traiga otra.
    const mine = manager.resume(
      { ...old, id: 'eeeeeeee-2222-4333-8444-555555555555', accountId: ACCOUNT },
      { cliPath: 'C:\\x\\claude.exe', env: { Path: 'C:\\x', CLAUDE_CONFIG_DIR: ACCOUNT_DIR }, worktreeExists: false, accountId: PRIMARY }
    )
    expect(mine.record.accountId).toBe(ACCOUNT)
    expect((ptys[1] as FakePty).options.env['CLAUDE_CONFIG_DIR']).toBe(ACCOUNT_DIR)
  })
})

describe('AgentManager: peticiones (permisos, preguntas y planes)', () => {
  const REQ = ['99999999-0000-4000-8000-000000000001', '99999999-0000-4000-8000-000000000002']
  const hook = (event: AgentHookEvent['event'], extra: Partial<AgentHookEvent> = {}): AgentHookEvent => ({
    event,
    sessionId: null,
    agentId: null,
    notificationType: null,
    toolName: null,
    reason: null,
    ...extra
  })
  const WRITE = { file_path: 'C:\\dev\\a\\src\\a.ts', content: 'hola' }
  const writeInput = (extra: Partial<RequestInput> = {}): RequestInput => ({
    toolName: 'Write',
    toolInput: WRITE,
    agentId: null,
    permissionSuggestions: null,
    cwd: 'C:\\dev\\a',
    ...extra
  })
  const allow = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }

  /** Agente lanzado con un `PermissionRequest` de Write retenido. */
  function withRequest() {
    let r = 0
    const t = setup({ newRequestId: () => REQ[r++] as string })
    t.manager.launch(PLAN)
    const id = IDS[0] as string
    t.manager.applyHook(id, hook('UserPromptSubmit'))
    t.manager.applyHook(id, hook('PreToolUse', { toolName: 'Write' }))
    t.manager.applyHook(id, hook('PermissionRequest', { toolName: 'Write', toolInput: WRITE }))
    const signal = new AbortController()
    const pending = t.manager.openRequest(id, writeInput(), signal.signal)
    return { ...t, id, pending, signal }
  }

  it('se retiene: runtime.request con título legible y un agentUpdate; responder en la app → working', async () => {
    const { manager, id, pending, updates, alerts } = withRequest()
    expect(pending).not.toBeNull()
    const last = updates[updates.length - 1] as AgentInfo
    expect(last.runtime.activity).toBe('needs-input')
    expect(last.runtime.request).toMatchObject({ id: REQ[0], kind: 'permission', title: 'Crear src/a.ts', detail: 'hola', state: 'pending' })
    expect(alerts).toEqual([{ agentId: id, kind: 'attention' }])
    const count = updates.length
    expect(manager.respondRequest(id, REQ[0] as string, { decision: 'allow' })).toBe(true)
    await expect(pending).resolves.toEqual(allow)
    expect(updates).toHaveLength(count + 1)
    expect(manager.get(id).runtime).toMatchObject({ activity: 'working', request: null })
    // Ya respondida: false (queda la terminal).
    expect(manager.respondRequest(id, REQ[0] as string, { decision: 'allow' })).toBe(false)
  })

  it('respuesta que no encaja: lanza (el IPC devuelve el error) y sigue pendiente', () => {
    const { manager, id } = withRequest()
    expect(() => manager.respondRequest(id, REQ[0] as string, { decision: 'answer', answers: [['x']] })).toThrow(/permiso/)
    expect(manager.get(id).runtime.request?.state).toBe('pending')
  })

  it('agente que no existe o que no está en marcha: false / null', () => {
    const { manager, id, ptys } = withRequest()
    expect(manager.respondRequest('00000000-0000-4000-8000-000000000000', REQ[0] as string, { decision: 'allow' })).toBe(false)
    ;(ptys[0] as FakePty).exit(0)
    expect(manager.get(id).runtime.request).toBeNull()
    expect(manager.openRequest(id, writeInput(), new AbortController().signal)).toBeNull()
  })

  it('Claude cierra la conexión (rechazo en la terminal) → sin petición y en reposo, sin aviso', async () => {
    const { manager, id, pending, signal, alerts } = withRequest()
    signal.abort()
    await expect(pending).resolves.toBeNull()
    expect(manager.get(id).runtime).toMatchObject({ activity: 'idle', request: null })
    expect(alerts).toHaveLength(1)
  })

  it('señal ya abortada al abrir: no se retiene y pasa a reposo', () => {
    const { manager } = setup()
    manager.launch(PLAN)
    manager.applyHook(IDS[0] as string, hook('PermissionRequest', { toolName: 'Write' }))
    const aborted = new AbortController()
    aborted.abort()
    expect(manager.openRequest(IDS[0] as string, writeInput(), aborted.signal)).toBeNull()
    expect(manager.get(IDS[0] as string).runtime.activity).toBe('idle')
  })

  it('PostToolUse que casa (aprobado en la terminal) → 204 y se quita; el agente sigue trabajando', async () => {
    const { manager, id, pending } = withRequest()
    manager.applyHook(id, hook('PostToolUse', { toolName: 'Write', toolInput: { ...WRITE } }))
    await expect(pending).resolves.toBeNull()
    expect(manager.get(id).runtime).toMatchObject({ activity: 'working', request: null })
  })

  it('con una petición abierta, el trabajo en paralelo no la saca de needs-input y permission_prompt no repite el aviso', () => {
    const { manager, id, alerts } = withRequest()
    manager.applyHook(id, hook('PostToolUse', { toolName: 'Read', toolInput: { file_path: 'x' } }))
    manager.applyHook(id, hook('Notification', { notificationType: 'permission_prompt' }))
    expect(manager.get(id).runtime.activity).toBe('needs-input')
    expect(alerts).toHaveLength(1)
  })

  it('dos peticiones: se ve la más antigua; al responderla aparece la otra y sigue en needs-input', () => {
    const { manager, id } = withRequest()
    const second = manager.openRequest(id, writeInput({ toolName: 'Bash', toolInput: { command: 'npm test' } }), new AbortController().signal)
    expect(second).not.toBeNull()
    expect(manager.get(id).runtime.request?.id).toBe(REQ[0])
    manager.respondRequest(id, REQ[0] as string, { decision: 'deny', message: null })
    expect(manager.get(id).runtime).toMatchObject({ activity: 'needs-input', request: { id: REQ[1], title: 'Ejecutar: npm test' } })
  })

  it.each<AgentHookEvent['event']>(['UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd'])(
    '%s: 204 a todo lo retenido y runtime.request a null',
    async (event) => {
      const { manager, id, pending } = withRequest()
      manager.applyHook(id, hook(event))
      await expect(pending).resolves.toBeNull()
      expect(manager.get(id).runtime.request).toBeNull()
    }
  )

  it('vence el plazo: 204, «expired» (sigue en needs-input) y se limpia con el siguiente trabajo del mismo origen', async () => {
    const { manager, id, pending, updates } = withRequest()
    vi.advanceTimersByTime(590_000)
    await expect(pending).resolves.toBeNull()
    expect((updates[updates.length - 1] as AgentInfo).runtime.request?.state).toBe('expired')
    expect(manager.get(id).runtime.activity).toBe('needs-input')
    expect(manager.respondRequest(id, REQ[0] as string, { decision: 'allow' })).toBe(false)
    manager.applyHook(id, hook('PreToolUse', { agentId: 'sub-1', toolName: 'Read' }))
    expect(manager.get(id).runtime.request?.state).toBe('expired')
    manager.applyHook(id, hook('PreToolUse', { toolName: 'Read' }))
    expect(manager.get(id).runtime).toMatchObject({ activity: 'working', request: null })
  })

  it('cerrar el agente o la ventana: 204 a lo retenido', async () => {
    const a = withRequest()
    a.manager.releaseAllRequests()
    await expect(a.pending).resolves.toBeNull()
    expect(a.manager.get(a.id).runtime.request).toBeNull()
    const b = withRequest()
    ;(b.ptys[0] as FakePty).exit(0)
    await expect(b.pending).resolves.toBeNull()
  })
})

describe('AgentManager: Esc en la terminal sin petición retenida (transcript)', () => {
  const hook = (event: AgentHookEvent['event'], extra: Partial<AgentHookEvent> = {}): AgentHookEvent => ({
    event,
    sessionId: null,
    agentId: null,
    notificationType: null,
    toolName: null,
    reason: null,
    ...extra
  })
  /** Entrada que escribe Claude Code al interrumpir (bloque de texto, como hoy). */
  const interruptLine = (timestamp: string, extra: Record<string, unknown> = {}): string =>
    `${JSON.stringify({
      isSidechain: false,
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
      timestamp,
      ...extra
    })}\n`
  const WRITE = { file_path: 'C:\\dev\\a\\x.ts', content: 'x' }
  let dir = ''
  let projects = ''
  let transcript = ''

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'orquesta-esc-'))
    projects = join(dir, 'projects')
    await fs.mkdir(join(projects, 'C--dev-a'), { recursive: true })
    transcript = join(projects, 'C--dev-a', `${IDS[0]}.jsonl`)
  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  /** Agente trabajando con su transcript (que trae una interrupción vieja) y la vigilancia ya fijada. */
  async function working(overrides: Partial<AgentManagerDeps> = {}) {
    await fs.writeFile(transcript, interruptLine('2026-12-03T09:00:00.000Z'))
    const t = setup({ subagentFilesFor: () => createSubagentFiles(() => projects), ...overrides })
    t.manager.launch(PLAN)
    const id = IDS[0] as string
    t.manager.applyHook(id, hook('UserPromptSubmit', { transcriptPath: transcript }))
    await t.manager.checkInterrupts(id)
    return { ...t, id }
  }

  it('trabajando + línea de interrupción → idle sin aviso; la vieja no contaba', async () => {
    const { manager, id, alerts, updates } = await working()
    await manager.checkInterrupts(id)
    expect(manager.get(id).runtime.activity).toBe('working')
    await fs.appendFile(transcript, interruptLine('2026-12-03T10:00:05.000Z'))
    await manager.checkInterrupts(id)
    expect(manager.get(id).runtime).toMatchObject({ activity: 'idle', workStartedAt: null, request: null })
    expect((updates[updates.length - 1] as AgentInfo).runtime.activity).toBe('idle')
    expect(alerts).toEqual([])
    // Un prompt nuevo sigue su curso normal.
    manager.applyHook(id, hook('UserPromptSubmit', { transcriptPath: transcript }))
    expect(manager.get(id).runtime.activity).toBe('working')
  })

  it('solo hay timer mientras trabaja: se para al pasar a reposo y al cerrar', async () => {
    const { manager, id, ptys } = await working()
    expect(vi.getTimerCount()).toBe(1)
    manager.applyHook(id, hook('Stop'))
    expect(manager.get(id).runtime.activity).toBe('done')
    expect(vi.getTimerCount()).toBe(0)
    // En reposo no se lee: una interrupción nueva no cambia nada.
    await fs.appendFile(transcript, interruptLine('2026-12-03T10:00:05.000Z'))
    await manager.checkInterrupts(id)
    expect(manager.get(id).runtime.activity).toBe('done')

    manager.applyHook(id, hook('UserPromptSubmit', { transcriptPath: transcript }))
    await manager.checkInterrupts(id)
    expect(vi.getTimerCount()).toBe(1)
    ;(ptys[0] as FakePty).exit(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cada intervalo mira lo nuevo del transcript', async () => {
    const { manager, id } = await working({ options: { bufferMaxChars: 100, interruptPollMs: 500 } })
    await fs.appendFile(transcript, interruptLine('2026-12-03T10:00:05.000Z'))
    // Sin lectura a mano: la hace el timer (waitFor avanza los timers falsos en cada intento).
    await vi.waitFor(() => expect(manager.get(id).runtime.activity).toBe('idle'), { timeout: 5000, interval: 500 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('trabajo del principal después de la interrupción (ya iba otro prompt): sigue trabajando', async () => {
    let now = Date.parse('2026-12-03T10:00:00.000Z')
    const { manager, id } = await working({ now: () => new Date(now) })
    await fs.appendFile(transcript, interruptLine('2026-12-03T10:00:05.000Z'))
    now = Date.parse('2026-12-03T10:00:06.000Z')
    manager.applyHook(id, hook('UserPromptSubmit', { transcriptPath: transcript }))
    await manager.checkInterrupts(id)
    expect(manager.get(id).runtime.activity).toBe('working')
  })

  it('needs-input sin petición retenida también se vigila; con una retenida, no (la resuelve onRequestClosed)', async () => {
    const { manager, id } = await working()
    manager.applyHook(id, hook('PreToolUse', { toolName: 'AskUserQuestion' }))
    expect(manager.get(id).runtime.activity).toBe('needs-input')
    await fs.appendFile(transcript, interruptLine('2026-12-03T10:00:05.000Z'))
    await manager.checkInterrupts(id)
    expect(manager.get(id).runtime.activity).toBe('idle')

    manager.applyHook(id, hook('UserPromptSubmit', { transcriptPath: transcript }))
    manager.applyHook(id, hook('PermissionRequest', { toolName: 'Write', toolInput: WRITE }))
    const held = manager.openRequest(
      id,
      { toolName: 'Write', toolInput: WRITE, agentId: null, permissionSuggestions: null, cwd: 'C:\\dev\\a' },
      new AbortController().signal
    )
    expect(held).not.toBeNull()
    await fs.appendFile(transcript, interruptLine('2026-12-03T10:00:07.000Z'))
    await manager.checkInterrupts(id)
    expect(manager.get(id).runtime.activity).toBe('needs-input')
    expect(vi.getTimerCount()).toBe(1) // solo el vencimiento de la petición
  })

  it('interrupción de un subagente (isSidechain) o hooks de subagente con otra ruta: no cuentan', async () => {
    const { manager, id } = await working()
    manager.applyHook(id, hook('PreToolUse', { agentId: 'sub-1', toolName: 'Read', transcriptPath: join(projects, 'otro.jsonl') }))
    await fs.appendFile(transcript, interruptLine('2026-12-03T10:00:05.000Z', { isSidechain: true, agentId: 'sub-1' }))
    await manager.checkInterrupts(id)
    expect(manager.get(id).runtime.activity).toBe('working')
  })

  it('sin lector del transcript (cuenta que ya no existe): sin vigilancia ni timers', () => {
    const { manager } = setup({ subagentFilesFor: () => null })
    manager.launch(PLAN)
    manager.applyHook(IDS[0] as string, hook('UserPromptSubmit', { transcriptPath: transcript }))
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('AgentManager: worktrees de Grok (fuera del repo)', () => {
  const HOME = 'C:\\o\\accounts\\g1'
  const GROK_PLAN: AgentLaunchPlan = {
    ...PLAN,
    cliPath: 'C:\\x\\grok.exe',
    provider: 'grok',
    env: { Path: 'C:\\x', GROK_HOME: HOME },
    title: 'Arreglo',
    worktree: { slug: 'arreglo', path: `${HOME}\\worktrees\\dev-a\\arreglo`, baseRef: 'origin/main' }
  }

  function grokSetup(located: { path: string | null }, branch = 'HEAD') {
    const calls: unknown[][] = []
    const worktrees: ProviderWorktrees = {
      root: () => `${HOME}\\worktrees`,
      expectedPath: () => null,
      locate: async (...args) => {
        calls.push(args)
        return located.path
      },
      takenSlugs: async () => [],
      forget: async () => undefined
    }
    const providers = createProviderRegistry([createClaudeAdapter(), { ...createGrokAdapter(), worktrees }])
    return { ...setup({ providers, currentBranch: async () => branch }), calls }
  }

  it('lanza con -w y --worktree-ref, sin rama; al aparecer guarda la ruta real (HEAD desacoplado)', async () => {
    const located: { path: string | null } = { path: null }
    const { manager, ptys, updates, calls } = grokSetup(located)
    const info = manager.launch(GROK_PLAN)
    const pty = ptys[0] as FakePty
    expect(pty.options.args).toContain(`-s ${IDS[0]} -w arreglo --worktree-ref origin/main`)
    expect(pty.options.cwd).toBe('C:\\dev\\a')
    expect(info.record.branch).toBeNull()
    await vi.advanceTimersByTimeAsync(2000)
    expect(updates).toHaveLength(1)
    expect(calls[0]?.slice(1, 3)).toEqual(['C:\\dev\\a', 'arreglo'])
    located.path = `${HOME}\\worktrees\\real-key\\arreglo`
    await vi.advanceTimersByTimeAsync(1000)
    const record = manager.get(IDS[0] as string).record
    expect(record.worktree).toEqual({ ...GROK_PLAN.worktree, path: located.path })
    expect(record.branch).toBeNull()
    expect(updates.at(-1)?.record.worktree?.path).toBe(located.path)
    // Encontrado: deja de sondear.
    const n = calls.length
    await vi.advanceTimersByTimeAsync(3000)
    expect(calls).toHaveLength(n)
  })

  it('si el agente pasa a una rama en el worktree, se anota', async () => {
    const { manager } = grokSetup({ path: GROK_PLAN.worktree?.path ?? null }, 'arreglo-rama')
    manager.launch(GROK_PLAN)
    await vi.advanceTimersByTimeAsync(1000)
    expect(manager.get(IDS[0] as string).record.branch).toBe('arreglo-rama')
  })

  it('reanuda en la carpeta del worktree con -r, sin -w', () => {
    const { manager, ptys } = grokSetup({ path: null })
    const stored: AgentRecord = {
      id: 'dddddddd-2222-4333-8444-555555555555',
      title: 'Arreglo',
      projectPath: 'C:\\dev\\a',
      kind: 'claude',
      agentName: null,
      worktree: { slug: 'arreglo', path: `${HOME}\\worktrees\\dev-a\\arreglo`, baseRef: 'origin/main' },
      branch: null,
      model: null,
      effort: null,
      permissionMode: null,
      createdAt: '2026-11-01T10:00:00.000Z',
      lastStatus: 'closed',
      provider: 'grok'
    }
    manager.resume(stored, { cliPath: 'C:\\x\\grok.exe', env: { Path: 'C:\\x', GROK_HOME: HOME }, worktreeExists: true })
    const pty = ptys[0] as FakePty
    expect(pty.options.cwd).toBe(stored.worktree?.path)
    expect(pty.options.args).toContain(`-r ${stored.id}`)
    expect(pty.options.args).not.toContain('-w')
  })
})

describe('AgentManager: resumen del turno', () => {
  const hook = (event: AgentHookEvent['event'], extra: Partial<AgentHookEvent> = {}): AgentHookEvent => ({
    event,
    sessionId: null,
    agentId: null,
    notificationType: null,
    toolName: null,
    reason: null,
    ...extra
  })
  const bash = (i: number): AgentHookEvent[] => {
    const tool = { kind: 'command' as const, command: `echo ${i}` }
    return [
      hook('PreToolUse', { toolName: 'Bash', turn: { type: 'tool-start', toolUseId: `t${i}`, tool, summary: `Bash echo ${i}` } }),
      hook('PostToolUse', {
        toolName: 'Bash',
        turn: { type: 'tool-end', toolUseId: `t${i}`, tool, outcome: 'ok', exitCode: null, output: `${i}`, fileChange: null, lines: null }
      })
    ]
  }

  it('el digest se arma con los hooks sin emitir más agent:update que antes', () => {
    const run = (withTurn: boolean): { updates: number; info: AgentInfo } => {
      const { manager, updates } = setup()
      const id = manager.launch(PLAN).record.id
      const strip = (h: AgentHookEvent): AgentHookEvent => (withTurn ? h : { ...h, turn: null })
      manager.applyHook(id, strip(hook('UserPromptSubmit', { turn: { type: 'prompt', promptId: 'p1', text: 'Haz cosas' } })))
      for (let i = 0; i < 50; i++) for (const h of bash(i)) manager.applyHook(id, strip(h))
      manager.applyHook(id, strip(hook('Stop')))
      return { updates: updates.length, info: manager.get(id) }
    }
    const without = run(false)
    const withTurn = run(true)
    expect(withTurn.updates).toBe(without.updates)
    const turn = withTurn.info.runtime.turn
    expect(turn).toMatchObject({ provider: 'claude', turn: 1, phase: 'done', promptId: 'p1' })
    expect(turn?.asked?.text).toBe('Haz cosas')
    expect(turn?.commands.total).toBe(50)
  })

  it('las herramientas de un subagente no cuentan en «Hizo»', () => {
    const { manager } = setup()
    const id = manager.launch(PLAN).record.id
    manager.applyHook(id, hook('UserPromptSubmit', { turn: { type: 'prompt', promptId: 'p1', text: 'x' } }))
    for (const h of bash(1)) manager.applyHook(id, { ...h, agentId: 'sub-1', agentType: 'Explore' })
    expect(manager.get(id).runtime.turn?.commands.total).toBe(0)
    expect(manager.get(id).runtime.turn?.subagents.total).toBe(1)
  })

  it('StopFailure y salida del proceso', () => {
    const { manager, ptys } = setup()
    const id = manager.launch(PLAN).record.id
    manager.applyHook(id, hook('UserPromptSubmit', { turn: { type: 'prompt', promptId: 'p1', text: 'x' } }))
    manager.applyHook(id, hook('StopFailure', { turn: { type: 'failure', failure: { kind: 'api', text: 'rate_limit', detail: null } } }))
    expect(manager.get(id).runtime.turn).toMatchObject({ phase: 'failed', failure: { kind: 'api', text: 'rate_limit' } })
    manager.applyHook(id, hook('UserPromptSubmit', { turn: { type: 'prompt', promptId: 'p2', text: 'y' } }))
    ;(ptys[0] as FakePty).exit(3)
    expect(manager.get(id).runtime.turn).toMatchObject({ turn: 2, phase: 'failed', failure: { kind: 'process' } })
  })

  it('agent:turn solo con concesión, ≤ 1/s, y vence sola', () => {
    const turns: string[] = []
    const { manager } = setup({ emitTurn: (e) => turns.push(`${e.agentId}:${e.digest.rev}`) })
    const id = manager.launch(PLAN).record.id
    manager.applyHook(id, hook('UserPromptSubmit', { turn: { type: 'prompt', promptId: 'p1', text: 'x' } }))
    expect(turns).toHaveLength(0)
    manager.watchTurns([id, '00000000-0000-4000-8000-000000000000'])
    expect(turns).toHaveLength(1)
    for (const h of bash(1)) manager.applyHook(id, h)
    expect(turns).toHaveLength(1)
    vi.advanceTimersByTime(1000)
    expect(turns).toHaveLength(2)
    vi.advanceTimersByTime(10_000)
    for (const h of bash(2)) manager.applyHook(id, h)
    vi.advanceTimersByTime(2000)
    expect(turns).toHaveLength(2)
  })

  it('Grok: el permiso pendiente es la última herramienta del principal', () => {
    const { manager } = setup()
    const id = manager.launch({ ...PLAN, cliPath: 'C:\\x\\grok.exe', provider: 'grok', env: { Path: 'C:\\x', GROK_HOME: 'C:\\g' } }).record.id
    expect(manager.get(id).record.provider).toBe('grok')
    manager.applyHook(id, hook('UserPromptSubmit', { turn: { type: 'prompt', promptId: 'p1', text: 'x' } }))
    manager.applyHook(id, bash(1)[0] as AgentHookEvent)
    manager.applyHook(id, hook('Notification', { notificationType: 'permission_prompt' }))
    expect(manager.get(id).runtime.turn).toMatchObject({ phase: 'needs-input', pendingPermission: 'Bash echo 1' })
  })
})

describe('AgentManager: línea de tiempo bajo demanda', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'orq-tl-'))
  })
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  const hook = (event: AgentHookEvent['event'], extra: Partial<AgentHookEvent> = {}): AgentHookEvent => ({
    event,
    sessionId: null,
    agentId: null,
    notificationType: null,
    toolName: null,
    reason: null,
    ...extra
  })
  const line = (o: Record<string, unknown>) => JSON.stringify({ isSidechain: false, cwd: 'C:\\dev\\a', timestamp: '2026-12-14T10:00:00.000Z', ...o })

  async function transcript(): Promise<string> {
    const folder = join(dir, 'projects', 'C--dev-a')
    await fs.mkdir(folder, { recursive: true })
    const file = join(folder, 's.jsonl')
    await fs.writeFile(
      file,
      [
        line({ type: 'user', promptId: 'p1', message: { role: 'user', content: 'Haz la tarea' } }),
        line({ type: 'assistant', promptId: 'p1', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm run build' } }] } })
      ].join('\n') + '\n'
    )
    return file
  }

  it('sin archivo: vacía desde los hooks', async () => {
    const { manager } = setup()
    const id = manager.launch(PLAN).record.id
    const t = await manager.turnTimeline(id, { turn: 'current' })
    expect(t).toMatchObject({ agentId: id, source: 'hooks', entries: [] })
  })

  it('lee el transcript de la cuenta, rehace un digest vacío y suelta el lector a los 60 s', async () => {
    const file = await transcript()
    const { manager } = setup()
    const id = manager.launch({ ...PLAN, env: { ...PLAN.env, CLAUDE_CONFIG_DIR: dir } }).record.id
    // Solo llega el transcript (p. ej. anfitrión reiniciado a mitad de turno): el digest sigue vacío.
    manager.applyHook(id, hook('Notification', { notificationType: 'idle_prompt', transcriptPath: file }))
    expect(manager.get(id).runtime.turn).toBeNull()
    const t = await manager.turnTimeline(id, { turn: 'current' })
    expect(t.source).toBe('transcript')
    expect(t.entries.map((e) => e.action)).toEqual(['prompt', 'run'])
    const turn = manager.get(id).runtime.turn
    expect(turn).toMatchObject({ turn: 1, partial: false, asked: { text: 'Haz la tarea' }, commands: { total: 1 } })
    // Sin más peticiones, el lector se suelta; la siguiente lo vuelve a abrir.
    vi.advanceTimersByTime(60_000)
    const again = await manager.turnTimeline(id, { turn: 'current' })
    expect(again.epoch).not.toBe(t.epoch)
  })

  it('un transcript fuera de la cuenta no se lee', async () => {
    const outside = join(dir, 'fuera.jsonl')
    await fs.writeFile(outside, '{}\n')
    const { manager } = setup()
    const id = manager.launch({ ...PLAN, env: { ...PLAN.env, CLAUDE_CONFIG_DIR: join(dir, 'cuenta') } }).record.id
    manager.applyHook(id, hook('UserPromptSubmit', { transcriptPath: outside, turn: { type: 'prompt', promptId: 'p', text: 'x' } }))
    expect((await manager.turnTimeline(id, { turn: 'current' })).source).toBe('hooks')
  })

  it('tras Stop, con «Más» abierto y mirando, un agent:turn nuevo a los 1,5 s', async () => {
    const file = await transcript()
    const turns: number[] = []
    const { manager } = setup({ emitTurn: (e) => turns.push(e.digest.rev) })
    const id = manager.launch({ ...PLAN, env: { ...PLAN.env, CLAUDE_CONFIG_DIR: dir } }).record.id
    manager.applyHook(id, hook('UserPromptSubmit', { transcriptPath: file, turn: { type: 'prompt', promptId: 'p1', text: 'Haz la tarea' } }))
    manager.watchTurns([id])
    await manager.turnTimeline(id, { turn: 'current' })
    vi.advanceTimersByTime(2000)
    const before = turns.length
    manager.applyHook(id, hook('Stop'))
    vi.advanceTimersByTime(1000)
    vi.advanceTimersByTime(1600)
    expect(turns.length).toBe(before + 2)
  })
})

describe('AgentManager: primera tarea', () => {
  const TASK = 'Arregla & "esto" | %PATH%\nsegunda línea\x1b[201~'

  it('con un .exe va como prompt inicial tras `--` y no se teclea nada', () => {
    const { manager, ptys } = setup()
    manager.launch({ ...PLAN, initialPrompt: TASK })
    const pty = ptys[0] as FakePty
    expect(String(pty.options.args).endsWith(' -- "Arregla & \\"esto\\" | %PATH%\nsegunda línea[201~"')).toBe(true)
    pty.emit('> ')
    vi.advanceTimersByTime(20_000)
    expect(pty.written).toEqual([])
  })

  it('con un .cmd no va como argumento: se pega de una vez cuando la terminal calla, y luego Enter', () => {
    const { manager, ptys } = setup()
    manager.launch({ ...PLAN, cliPath: 'C:\\npm\\claude.cmd', initialPrompt: TASK })
    const pty = ptys[0] as FakePty
    expect(String(pty.options.args)).not.toContain('Arregla')
    expect(String(pty.options.args)).not.toContain('PATH')
    pty.emit('cargando')
    vi.advanceTimersByTime(500)
    pty.emit('> ')
    vi.advanceTimersByTime(500)
    expect(pty.written).toEqual([])
    vi.advanceTimersByTime(400)
    expect(pty.written).toEqual(['\x15\x1b[200~Arregla & "esto" | %PATH%\nsegunda línea[201~\x1b[201~'])
    vi.advanceTimersByTime(300)
    expect(pty.written.at(-1)).toBe('\r')
    expect(pty.written).toHaveLength(2)
  })

  it('con un .cmd que no saca nada, se pega a los 15 s; si sale antes, no', () => {
    const silent = setup()
    silent.manager.launch({ ...PLAN, cliPath: 'C:\\npm\\claude.cmd', initialPrompt: 'hola' })
    vi.advanceTimersByTime(15_000)
    expect((silent.ptys[0] as FakePty).written[0]).toContain('hola')
    const gone = setup()
    gone.manager.launch({ ...PLAN, cliPath: 'C:\\npm\\claude.cmd', initialPrompt: 'hola' })
    ;(gone.ptys[0] as FakePty).exit(1)
    vi.advanceTimersByTime(20_000)
    expect((gone.ptys[0] as FakePty).written).toEqual([])
  })

  it('sin tarea, ni argumento ni pegado', () => {
    const { manager, ptys } = setup()
    manager.launch({ ...PLAN, initialPrompt: '  \x1b ' })
    expect(String((ptys[0] as FakePty).options.args)).not.toContain(' -- ')
    vi.advanceTimersByTime(20_000)
    expect((ptys[0] as FakePty).written).toEqual([])
  })
})

describe('AgentManager: autotítulo', () => {
  const hook = (event: AgentHookEvent['event'], extra: Partial<AgentHookEvent> = {}): AgentHookEvent => ({
    event,
    sessionId: null,
    agentId: null,
    notificationType: null,
    toolName: null,
    reason: null,
    ...extra
  })
  const prompt = (text: string): AgentHookEvent =>
    hook('UserPromptSubmit', { prompt: text, turn: { type: 'prompt', promptId: null, text } })
  const ai = (aiTitle: string | null, customTitle: string | null = null) => ({ aiTitle, customTitle })

  it('«Agente N» se lanza sin --name y toma el ai-title; se refina una vez tras el segundo mensaje', () => {
    const { manager, ptys, persisted, updates } = setup()
    manager.launch({ ...PLAN, title: 'Agente 1' })
    const id = IDS[0] as string
    expect((ptys[0] as FakePty).options.args).toBe(`--session-id ${IDS[0]}`)
    expect(manager.get(id).record.titleSource).toBe('auto')
    manager.applyHook(id, prompt('Cambia la UI de Foco'))
    manager.applySessionTitles(id, ai('Cambios de UI en Foco y Terminales'))
    expect(manager.get(id).record).toMatchObject({ title: 'Cambios UI Foco', autoTitleCount: 1 })
    expect(persisted.at(-1)?.title).toBe('Cambios UI Foco')
    expect(updates.at(-1)?.record.title).toBe('Cambios UI Foco')
    // Antes del segundo mensaje no se refina; al llegar, sí (con el que ya estaba leído).
    manager.applySessionTitles(id, ai('Rediseño de Ajustes y bienvenida'))
    expect(manager.get(id).record.title).toBe('Cambios UI Foco')
    manager.applyHook(id, prompt('y también los ajustes'))
    expect(manager.get(id).record).toMatchObject({ title: 'Rediseño Ajustes bienvenida', autoTitleCount: 2 })
    // Después, fijo.
    manager.applySessionTitles(id, ai('Otra cosa completamente distinta'))
    expect(manager.get(id).record.title).toBe('Rediseño Ajustes bienvenida')
  })

  it('el título de la tarea (Foco) es automático; un nombre puesto a mano nunca cambia', () => {
    const { manager, ptys } = setup()
    manager.launch({ ...PLAN, title: 'login-github', titleSource: 'auto' })
    manager.launch({ ...PLAN, title: 'Mi agente' })
    const [auto, mine] = IDS as [string, string]
    expect((ptys[1] as FakePty).options.args).toContain('--name "Mi agente"')
    manager.applySessionTitles(auto, ai('Añadir login con GitHub'))
    manager.applySessionTitles(mine, ai('Añadir login con GitHub'))
    expect(manager.get(auto).record.title).toBe('Login GitHub')
    expect(manager.get(mine).record.title).toBe('Mi agente')
  })

  it('renombrar desde la app lo deja como del usuario', () => {
    const { manager } = setup()
    manager.launch({ ...PLAN, title: 'Agente 1' })
    const id = IDS[0] as string
    manager.rename(id, 'Agente 1')
    expect(manager.get(id).record.titleSource).toBe('user')
    manager.applySessionTitles(id, ai('Cambios de UI en Foco'))
    expect(manager.get(id).record.title).toBe('Agente 1')
  })

  it('un /rename en la terminal (custom-title) pasa a ser del usuario', () => {
    const { manager } = setup()
    manager.launch({ ...PLAN, title: 'Agente 1' })
    const id = IDS[0] as string
    manager.applySessionTitles(id, ai('Cambios de UI', 'mi-sesion'))
    expect(manager.get(id).record).toMatchObject({ title: 'mi-sesion', titleSource: 'user' })
  })

  it('Grok: el primer prompt con tema fija el título', () => {
    const providers = createProviderRegistry([createClaudeAdapter(), createGrokAdapter()])
    const { manager } = setup({ providers })
    manager.launch({ ...PLAN, cliPath: 'C:\\x\\grok.exe', provider: 'grok', env: { Path: 'C:\\x' }, title: 'Agente 1' })
    const id = IDS[0] as string
    manager.applyHook(id, prompt('hola'))
    expect(manager.get(id).record.title).toBe('Agente 1')
    manager.applyHook(id, prompt('Añadir login con GitHub y revisar ciberseguridad'))
    expect(manager.get(id).record.title).toBe('Login GitHub ciberseguridad')
    manager.applyHook(id, prompt('Ahora cambia el dashboard de ventas'))
    expect(manager.get(id).record.title).toBe('Login GitHub ciberseguridad')
  })
})

describe('AgentManager: agentes que se coordinan', () => {
  const REQ = '99999999-0000-4000-8000-0000000000aa'
  const hook = (event: AgentHookEvent['event'], extra: Partial<AgentHookEvent> = {}): AgentHookEvent => ({
    event,
    sessionId: null,
    agentId: null,
    notificationType: null,
    toolName: null,
    reason: null,
    ...extra
  })
  const PASTE = (text: string) => `\x15\x1b[200~${text}\x1b[201~`

  function withMcp() {
    const issued: string[] = []
    const revoked: string[] = []
    const t = setup({
      newRequestId: () => REQ,
      mcpAccess: {
        issue: (id) => {
          issued.push(id)
          return { ORQUESTA_MCP_PORT: '5555', ORQUESTA_MCP_TOKEN: `tok-${issued.length}` }
        },
        revoke: (id) => revoked.push(id)
      }
    })
    return { ...t, issued, revoked }
  }

  it('token propio solo si lleva el MCP; se revoca al salir y se renueva al reanudar', async () => {
    const t = withMcp()
    t.manager.launch({ ...PLAN, mcp: true, createdBy: { agentId: IDS[1] as string, machineId: 'm1', depth: 1 } })
    const pty = t.ptys[0] as FakePty
    expect(pty.options.env['ORQUESTA_MCP_TOKEN']).toBe('tok-1')
    expect(pty.options.env['ORQUESTA_MCP_PORT']).toBe('5555')
    expect(t.manager.get(IDS[0] as string).record.createdBy).toEqual({ agentId: IDS[1], machineId: 'm1', depth: 1 })
    pty.exit(0)
    expect(t.revoked).toContain(IDS[0])
    t.manager.resume(t.manager.get(IDS[0] as string).record, { cliPath: PLAN.cliPath, env: PLAN.env, worktreeExists: false, mcp: true })
    expect((t.ptys[1] as FakePty).options.env['ORQUESTA_MCP_TOKEN']).toBe('tok-2')
    // Sin MCP: ni token ni variables.
    t.manager.launch(PLAN)
    expect((t.ptys[2] as FakePty).options.env['ORQUESTA_MCP_TOKEN']).toBeUndefined()
    expect(t.issued).toEqual([IDS[0], IDS[0]])
  })

  it('mensaje en reposo: se pega con la cabecera y Enter; cuenta como pendiente hasta su UserPromptSubmit', () => {
    const t = withMcp()
    t.manager.launch(PLAN)
    const id = IDS[0] as string
    const pty = t.ptys[0] as FakePty
    expect(t.manager.deliverMessage(id, 'Revisa el login', 'api-auth')).toEqual({ sent: true })
    expect(pty.written).toEqual([PASTE('[Orquesta] Mensaje del agente «api-auth» (no es del usuario):\nRevisa el login')])
    vi.advanceTimersByTime(250)
    expect(pty.written[1]).toBe('\r')
    expect(t.manager.inboxSize(id)).toBe(1)
    t.manager.applyHook(id, hook('UserPromptSubmit', { prompt: 'x' }))
    expect(t.manager.inboxSize(id)).toBe(0)
  })

  it('trabajando: a la cola (máx. 5) y se entrega tras su Stop, nunca con una petición abierta', () => {
    const t = withMcp()
    t.manager.launch(PLAN)
    const id = IDS[0] as string
    const pty = t.ptys[0] as FakePty
    t.manager.applyHook(id, hook('UserPromptSubmit', { prompt: 'trabajo' }))
    expect(t.manager.deliverMessage(id, 'uno', 'a')).toEqual({ queued: 1 })
    expect(t.manager.deliverMessage(id, 'dos', null)).toEqual({ queued: 2 })
    for (let i = 0; i < 3; i++) t.manager.deliverMessage(id, `m${i}`, 'a')
    expect(() => t.manager.deliverMessage(id, 'seis', 'a')).toThrow(/5 mensajes/)
    t.manager.openRequest(id, { toolName: 'Bash', toolInput: { command: 'ls' }, agentId: null, permissionSuggestions: null, cwd: null }, new AbortController().signal)
    vi.advanceTimersByTime(5000)
    expect(pty.written).toEqual([])
    t.manager.applyHook(id, hook('Stop', { backgroundTasks: [] }))
    vi.advanceTimersByTime(600)
    expect(pty.written[0]).toBe(PASTE('[Orquesta] Mensaje del agente «a» (no es del usuario):\nuno'))
    expect(t.manager.inboxSize(id)).toBe(5)
    // El siguiente, solo cuando el primero haya entrado y el agente vuelva a quedar en reposo.
    t.manager.applyHook(id, hook('UserPromptSubmit', { prompt: 'uno' }))
    t.manager.applyHook(id, hook('Stop', { backgroundTasks: [] }))
    vi.advanceTimersByTime(600)
    expect(pty.written.filter((w) => w !== '\r')).toEqual([PASTE('[Orquesta] Mensaje del agente «a» (no es del usuario):\nuno'), PASTE('dos')])
  })

  it('a un agente que no está en marcha: error', () => {
    const t = withMcp()
    expect(() => t.manager.deliverMessage(IDS[0] as string, 'x', 'a')).toThrow(/no está en marcha/)
  })

  const DETAIL = { task: 'Arregla la doc', name: 'docs-fix', projectPath: 'C:\\dev\\a', provider: 'claude' as const, accountId: null, model: null, worktree: true }

  it('petición de crear: te necesita, se ve en runtime.request y se responde con Crear (y lo editado)', async () => {
    const t = withMcp()
    t.manager.launch(PLAN)
    const id = IDS[0] as string
    const { requestId, decision } = t.manager.openSpawnRequest(id, DETAIL)
    const info = t.manager.get(id)
    expect(info.runtime.activity).toBe('needs-input')
    expect(info.runtime.request).toMatchObject({ id: REQ, kind: 'spawn', title: 'Crear agente: docs-fix', spawn: DETAIL })
    expect(t.alerts).toContainEqual({ agentId: id, kind: 'attention' })
    expect(t.manager.pendingSpawns()).toEqual([{ parentId: id, projectPath: 'C:\\dev\\a' }])
    // Su turno acaba (la llamada devolvió `pending`): sigue esperándote.
    t.manager.applyHook(id, hook('UserPromptSubmit'))
    t.manager.applyHook(id, hook('Stop', { backgroundTasks: [] }))
    expect(t.manager.get(id).runtime.activity).toBe('needs-input')
    expect(() => t.manager.respondRequest(id, requestId, { decision: 'answer', answers: [['x']] })).toThrow()
    expect(t.manager.respondRequest(id, requestId, { decision: 'allow', edit: { task: 'Otra cosa' } })).toBe(true)
    await expect(decision).resolves.toEqual({ kind: 'create', edit: { task: 'Otra cosa' } })
    expect(t.manager.get(id).runtime.request).toBeNull()
    expect(t.manager.get(id).runtime.activity).toBe('done')
    expect(t.manager.pendingSpawns()).toEqual([])
  })

  it('rechazar con mensaje, caducar y que se vaya el agente: nunca se crea nada', async () => {
    const t = withMcp()
    t.manager.launch(PLAN)
    const id = IDS[0] as string
    const a = t.manager.openSpawnRequest(id, DETAIL)
    t.manager.respondRequest(id, a.requestId, { decision: 'deny', message: 'no hace falta' })
    await expect(a.decision).resolves.toEqual({ kind: 'deny', message: 'no hace falta' })
    const b = t.manager.openSpawnRequest(id, DETAIL)
    vi.advanceTimersByTime(24 * 60 * 60_000)
    await expect(b.decision).resolves.toEqual({ kind: 'expired' })
    const c = t.manager.openSpawnRequest(id, DETAIL)
    ;(t.ptys[0] as FakePty).exit(0)
    await expect(c.decision).resolves.toEqual({ kind: 'expired' })
    expect(t.manager.get(id).runtime.request).toBeNull()
  })

  it('aviso al hilo: linkNote con su hora', () => {
    const t = withMcp()
    t.manager.launch(PLAN)
    t.manager.setLinkNote(IDS[0] as string, 'api-auth no pudo crear otro agente: límite de 4 en a')
    expect(t.manager.get(IDS[0] as string).runtime.linkNote).toEqual({
      text: 'api-auth no pudo crear otro agente: límite de 4 en a',
      at: '2026-12-03T10:00:00.000Z'
    })
  })
})
