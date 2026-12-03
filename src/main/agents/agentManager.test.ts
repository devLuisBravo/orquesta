import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentDataEvent, AgentInfo, AgentRecord } from '@shared/types'
import type { PtyExitEvent, PtyProcess, PtySpawnOptions } from '../pty/ptyFactory'
import { AgentManager, buildPtyEnv } from './agentManager'
import type { AgentLaunchPlan, AgentManagerDeps } from './agentManager'
import type { ProcessTreeOps } from './processTree'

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
    pathExists: async () => false,
    currentBranch: async () => null,
    processOps: null,
    newId: () => IDS[n++] as string,
    now: () => new Date('2026-12-03T10:00:00.000Z'),
    options: { bufferMaxChars: 100 },
    ...overrides
  }
  const manager = new AgentManager(deps)
  return { manager, ptys, data, updates, persisted }
}

const PLAN: AgentLaunchPlan = {
  claudePath: 'C:\\x\\claude.exe',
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
    expect(info.runtime).toEqual({ status: 'running', pid: 4242, exitCode: null, errorMessage: null })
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
