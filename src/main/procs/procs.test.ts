import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcDataEvent, SetupTaskInfo, TerminalSizeEvent } from '@shared/types'
import type { PtyExitEvent, PtyProcess, PtySpawnOptions } from '../pty/ptyFactory'
import { ProcRunner } from './procRunner'
import { NO_CLAUDE_FOR_LOGIN, NO_COMMAND_FOR_TASK, SetupManager, setupCommand } from './setupTasks'

class FakePty implements PtyProcess {
  static nextPid = 1000
  readonly pid = FakePty.nextPid++
  written: string[] = []
  resizes: [number, number][] = []
  killed = 0
  private dataListeners: ((d: string) => void)[] = []
  private exitListeners: ((e: PtyExitEvent) => void)[] = []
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
  }
  resize(cols: number, rows: number): void {
    this.resizes.push([cols, rows])
  }
  kill(): void {
    this.killed++
  }
  emit(data: string): void {
    for (const l of this.dataListeners) l(data)
  }
  exit(exitCode: number): void {
    for (const l of this.exitListeners) l({ exitCode })
  }
}

function runner(bufferMaxChars = 100) {
  const ptys: FakePty[] = []
  const data: ProcDataEvent[] = []
  const events: (ProcDataEvent | TerminalSizeEvent)[] = []
  const procs = new ProcRunner({
    ptyFactory: (o) => {
      const p = new FakePty(o)
      ptys.push(p)
      return p
    },
    emitData: (e) => {
      data.push(e)
      events.push(e)
    },
    emitSize: (e) => events.push(e),
    options: { bufferMaxChars, batchMs: 10, quietBatchMs: 10 }
  })
  return { procs, ptys, data, events }
}

const SPAWN = { file: 'x', args: [], cwd: '/', env: {}, cols: 80, rows: 24 }
const ID = 'aaaaaaaa-2222-4333-8444-555555555555'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('ProcRunner', () => {
  it('agrupa la salida en ~10 ms con seq creciente, buffer con tope y seq que sigue tras reiniciar', () => {
    const { procs, ptys, data } = runner(10)
    const raw: string[] = []
    const exits: (number | null)[] = []
    procs.start(ID, SPAWN, { onData: (d) => raw.push(d), onExit: (c) => exits.push(c) })
    const pty = ptys[0] as FakePty
    pty.emit('hola ')
    pty.emit('mundo')
    expect(data).toEqual([])
    vi.advanceTimersByTime(10)
    expect(data).toEqual([{ id: ID, data: 'hola mundo', seq: 1 }])
    expect(raw).toEqual(['hola ', 'mundo'])
    pty.emit('123')
    // getBuffer emite antes lo pendiente: el seq cubre todo lo devuelto.
    expect(procs.getBuffer(ID)).toEqual({ data: 'a mundo123', seq: 2 })
    expect(() => procs.start(ID, SPAWN, { onExit: () => undefined })).toThrow('ya está en marcha')

    procs.write(ID, 'x')
    procs.resize(ID, 100, 30)
    expect(pty.written).toEqual(['x'])
    expect(pty.resizes).toEqual([[100, 30]])
    expect(procs.pid(ID)).toBe(pty.pid)

    pty.emit('fin')
    pty.exit(3)
    expect(exits).toEqual([3])
    expect(procs.isRunning(ID)).toBe(false)
    expect(data[data.length - 1]).toEqual({ id: ID, data: 'fin', seq: 3 })
    procs.write(ID, 'no llega')
    expect(pty.written).toEqual(['x'])

    procs.start(ID, SPAWN, { onExit: () => undefined })
    ;(ptys[1] as FakePty).emit('otra')
    vi.advanceTimersByTime(10)
    expect(data[data.length - 1]).toEqual({ id: ID, data: 'otra', seq: 4 })
    expect(procs.getBuffer('otro-id')).toEqual({ data: '', seq: 0 })
  })

  it('tamaño del PTY: el del arranque y el de cada resize aplicado, después de lo pendiente; sin PTY, ninguno', () => {
    const { procs, ptys, events } = runner()
    procs.start(ID, SPAWN, { onExit: () => undefined })
    expect(procs.size(ID)).toEqual({ cols: 80, rows: 24 })
    const pty = ptys[0] as FakePty
    pty.emit('antes')
    procs.resize(ID, 100, 30)
    expect(events).toEqual([
      { id: ID, cols: 80, rows: 24 },
      { id: ID, data: 'antes', seq: 1 },
      { id: ID, cols: 100, rows: 30 }
    ])
    expect(procs.size(ID)).toEqual({ cols: 100, rows: 30 })

    pty.resize = () => {
      throw new Error('ya cerrado')
    }
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    procs.resize(ID, 50, 10)
    warned.mockRestore()
    expect(procs.size(ID)).toEqual({ cols: 100, rows: 30 })
    expect(events).toHaveLength(3)

    pty.exit(0)
    expect(procs.size(ID)).toBeNull()
    expect(procs.size('otro-id')).toBeNull()
  })

  it('getBuffer con afterSeq: solo lo que falta, o todo con reset si ya no está', () => {
    const { procs, ptys } = runner(10)
    procs.start(ID, SPAWN, { onExit: () => undefined })
    const pty = ptys[0] as FakePty
    for (const part of ['aaaa', 'bbbb', 'cccc']) {
      pty.emit(part)
      vi.advanceTimersByTime(10)
    }
    expect(procs.getBuffer(ID)).toEqual({ data: 'aabbbbcccc', seq: 3 })
    expect(procs.getBuffer(ID, 1)).toEqual({ data: 'bbbbcccc', seq: 3, epoch: expect.any(String), reset: false })
    expect(procs.getBuffer(ID, 0)).toEqual({ data: 'aabbbbcccc', seq: 3, epoch: expect.any(String), reset: true })
    pty.emit('dd')
    expect(procs.getBuffer(ID, 3)).toEqual({ data: 'dd', seq: 4, epoch: expect.any(String), reset: false })
    // Con el epoch del buffer, delta; con el de otro, todo con reset.
    const { epoch } = procs.getBuffer(ID, 3)
    expect(procs.getBuffer(ID, 3, epoch)).toEqual({ data: 'dd', seq: 4, epoch, reset: false })
    expect(procs.getBuffer(ID, 3, 'otro')).toEqual({ data: 'bbbbccccdd', seq: 4, epoch, reset: true })
    expect(procs.getBuffer(ID, undefined)).toMatchObject({ seq: 4, epoch, reset: true })
    expect(procs.getBuffer('otro-id', 0)).toEqual({ data: '', seq: 0, epoch: '', reset: false })
    expect(procs.getBuffer('otro-id', 5)).toEqual({ data: '', seq: 0, epoch: '', reset: true })
  })

  it('waitExit, kill y abandon', async () => {
    const { procs, ptys } = runner()
    const exits: (number | null)[] = []
    procs.start(ID, SPAWN, { onExit: (c) => exits.push(c) })
    const waiting = procs.waitExit(ID, 1000)
    vi.advanceTimersByTime(1000)
    expect(await waiting).toBe(false)
    procs.kill(ID)
    expect((ptys[0] as FakePty).killed).toBe(1)
    procs.abandon(ID)
    expect(exits).toEqual([null])
    expect(await procs.waitExit(ID, 1000)).toBe(true)
    // Un exit tardío del PTY abandonado se ignora.
    ;(ptys[0] as FakePty).exit(0)
    expect(exits).toEqual([null])
  })
})

describe('tareas de la bienvenida', () => {
  it('comandos fijos por plataforma', () => {
    expect(setupCommand('install-claude', 'win32', null)).toEqual({
      file: 'powershell.exe',
      args: '-NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"'
    })
    expect(setupCommand('install-claude', 'darwin', null)).toEqual({
      file: '/bin/bash',
      args: ['-lc', 'curl -fsSL https://claude.ai/install.sh | bash']
    })
    // Grok, con su instalador oficial: PowerShell directamente en Windows (sin cmd en medio) y bash en los demás.
    expect(setupCommand('install-grok', 'win32', null)).toEqual({
      file: 'powershell.exe',
      args: '-NoProfile -ExecutionPolicy Bypass -Command "irm https://x.ai/cli/install.ps1 | iex"'
    })
    expect(setupCommand('install-grok', 'linux', '/usr/bin/claude')).toEqual({
      file: '/bin/bash',
      args: ['-lc', 'curl -fsSL https://x.ai/cli/install.sh | bash']
    })
    expect(setupCommand('login', 'linux', '/home/l/.local/bin/claude')).toEqual({
      file: '/home/l/.local/bin/claude',
      args: ['auth', 'login', '--claudeai']
    })
    expect(setupCommand('login', 'win32', 'C:\\x\\claude.exe')).toEqual({ file: 'C:\\x\\claude.exe', args: 'auth login --claudeai' })
    const cmd = setupCommand('login', 'win32', 'C:\\npm\\claude.cmd', 'C:\\Windows\\cmd.exe')
    expect(cmd.file).toBe('C:\\Windows\\cmd.exe')
    expect(cmd.args).toMatch(/^\/d \/s \/c "/)
    expect(() => setupCommand('login', 'win32', null)).toThrow(NO_CLAUDE_FOR_LOGIN)
    // Las de GitHub no tienen comando fijo aquí (lo trae `githubService.ts`): nunca caen en el de `claude`.
    expect(() => setupCommand('install-gh', 'win32', 'C:\\x\\claude.exe')).toThrow(NO_COMMAND_FOR_TASK)
    expect(() => setupCommand('gh-login', 'linux', '/usr/bin/claude')).toThrow(NO_COMMAND_FOR_TASK)
  })

  it('con su comando y su entorno (las de GitHub): `extraEnv` después de limpiar y la salida en bruto a `onData`', async () => {
    const { procs, ptys } = runner()
    const chunks: string[] = []
    const setup = new SetupManager({
      procs,
      platform: 'linux',
      homeDir: '/home/l',
      getEnv: async () => ({ PATH: '/nunca' }),
      getClaudePath: async () => {
        throw new Error('no hace falta claude')
      },
      emitUpdate: () => undefined,
      newId: () => 'id-gh'
    })
    const info = await setup.run('gh-login', 90, 30, {
      command: { file: '/usr/bin/gh', args: ['auth', 'login', '--web'] },
      env: { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1', ORQUESTA_FAKE_GH_STATE: '/x' },
      extraEnv: { ELECTRON_RUN_AS_NODE: '1', GH_BROWSER: '"/node" -e 0' },
      onData: (data) => chunks.push(data)
    })
    expect(info).toEqual({ id: 'id-gh', task: 'gh-login', status: 'running', exitCode: null })
    const pty = ptys[0] as FakePty
    expect(pty.options).toMatchObject({ file: '/usr/bin/gh', args: ['auth', 'login', '--web'], cwd: '/home/l', cols: 90, rows: 30 })
    expect(pty.options.env).toMatchObject({ PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1', GH_BROWSER: '"/node" -e 0' })
    // `buildPtyEnv` quita las `ORQUESTA_*` del entorno base; solo vuelve lo que trae `extraEnv`.
    expect(pty.options.env['ORQUESTA_FAKE_GH_STATE']).toBeUndefined()
    pty.emit('First copy your one-time code: ABCD-1234')
    expect(chunks).toEqual(['First copy your one-time code: ABCD-1234'])
    expect(setup.get('gh-login')).toEqual(info)
  })

  it('instalar Grok: su propia tarea (aparte de la de Claude), en la carpeta del usuario', async () => {
    const { procs, ptys } = runner()
    let n = 0
    const setup = new SetupManager({
      procs,
      platform: 'win32',
      homeDir: 'C:\\Users\\l',
      getEnv: async () => ({ Path: 'C:\\x' }),
      getClaudePath: async () => null,
      emitUpdate: () => undefined,
      newId: () => `id-${++n}`
    })
    const claude = await setup.run('install-claude', 80, 24)
    const grok = await setup.run('install-grok', 80, 24)
    expect(grok).toEqual({ id: 'id-2', task: 'install-grok', status: 'running', exitCode: null })
    expect(claude.id).not.toBe(grok.id)
    expect(ptys[1]?.options).toMatchObject({ file: 'powershell.exe', cwd: 'C:\\Users\\l' })
    expect(String(ptys[1]?.options.args)).toContain('https://x.ai/cli/install.ps1')
    expect(setup.isRunning('install-grok')).toBe(true)
  })

  it('una tarea de GitHub sin su comando no se lanza', async () => {
    const { procs, ptys } = runner()
    const setup = new SetupManager({
      procs,
      platform: 'win32',
      homeDir: 'C:\\Users\\l',
      getEnv: async () => ({}),
      getClaudePath: async () => 'C:\\x\\claude.exe',
      emitUpdate: () => undefined
    })
    await expect(setup.run('install-gh', 80, 24)).rejects.toThrow(NO_COMMAND_FOR_TASK)
    expect(ptys).toEqual([])
  })

  it('lanza en la carpeta del usuario con el entorno limpio, avisa al empezar y al salir, y no duplica', async () => {
    const { procs, ptys } = runner()
    const updates: SetupTaskInfo[] = []
    let n = 0
    const setup = new SetupManager({
      procs,
      platform: 'linux',
      homeDir: '/home/l',
      getEnv: async () => ({ PATH: '/usr/bin', ORQUESTA_TOKEN: 'x', CLAUDECODE: '1' }),
      getClaudePath: async () => null,
      emitUpdate: (i) => updates.push(i),
      newId: () => `id-${++n}`
    })
    const [a, b] = await Promise.all([setup.run('install-claude', 80, 24), setup.run('install-claude', 80, 24)])
    expect(a).toEqual({ id: 'id-1', task: 'install-claude', status: 'running', exitCode: null })
    expect(b).toEqual(a)
    expect(ptys).toHaveLength(1)
    const pty = ptys[0] as FakePty
    expect(pty.options).toMatchObject({ file: '/bin/bash', cwd: '/home/l', cols: 80, rows: 24 })
    expect(pty.options.env['ORQUESTA_TOKEN']).toBeUndefined()
    expect(pty.options.env['CLAUDECODE']).toBeUndefined()
    expect(await setup.run('install-claude', 80, 24)).toEqual(a)

    pty.exit(0)
    expect(updates).toEqual([a, { ...a, status: 'exited', exitCode: 0 }])
    // Terminada: otra ejecución es un proceso nuevo.
    expect((await setup.run('install-claude', 80, 24)).id).toBe('id-2')

    await expect(setup.run('login', 80, 24)).rejects.toThrow(NO_CLAUDE_FOR_LOGIN)
  })

  it('inicio de sesión por cuenta: una tarea por cuenta, con el entorno de la cuenta, y onExit al terminar', async () => {
    const { procs, ptys } = runner()
    const updates: SetupTaskInfo[] = []
    const exits: [string, number | null][] = []
    let n = 0
    const setup = new SetupManager({
      procs,
      platform: 'linux',
      homeDir: '/home/l',
      getEnv: async () => ({ PATH: '/usr/bin' }),
      getClaudePath: async () => '/usr/bin/claude',
      emitUpdate: (i) => updates.push(i),
      newId: () => `id-${++n}`
    })
    const run = (accountId: string, dir: string) =>
      setup.run('login', 80, 24, {
        accountId,
        env: { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: dir },
        onExit: (code) => exits.push([accountId, code])
      })
    const a = await run('acc-a', '/ud/accounts/a')
    const b = await run('acc-b', '/ud/accounts/b')
    expect(a).toEqual({ id: 'id-1', task: 'login', status: 'running', exitCode: null, accountId: 'acc-a' })
    expect(b.accountId).toBe('acc-b')
    expect(ptys).toHaveLength(2)
    expect(ptys[0]?.options).toMatchObject({ file: '/usr/bin/claude', args: ['auth', 'login', '--claudeai'] })
    expect(ptys[0]?.options.env['CLAUDE_CONFIG_DIR']).toBe('/ud/accounts/a')
    expect(ptys[1]?.options.env['CLAUDE_CONFIG_DIR']).toBe('/ud/accounts/b')
    // La misma cuenta otra vez: la que ya está en marcha.
    expect(await run('acc-a', '/ud/accounts/a')).toEqual(a)
    expect(setup.isRunning('login', 'acc-a')).toBe(true)
    expect(setup.get('login', 'acc-b')).toEqual(b)
    expect(setup.get('login')).toBeNull()

    ptys[1]?.exit(0)
    expect(exits).toEqual([['acc-b', 0]])
    expect(setup.isRunning('login', 'acc-b')).toBe(false)

    // Quitar la cuenta: se termina su tarea en marcha y se olvida.
    const stopping = setup.stop('login', 'acc-a', 10)
    await vi.advanceTimersByTimeAsync(20)
    await stopping
    expect((ptys[0] as FakePty).killed).toBe(1)
    expect(setup.get('login', 'acc-a')).toBeNull()
  })
})
