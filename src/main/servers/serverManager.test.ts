import { promises as fs } from 'node:fs'
import { createServer } from 'node:net'
import type { Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import treeKill from 'tree-kill'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DevServerConfig, DevServerConfigInput, DevServerInfo } from '@shared/types'
import { buildPtyEnv } from '../agents/agentManager'
import { findSurvivors, snapshotTree, windowsProcessOps } from '../agents/processTree'
import type { ProcInfo, ProcessTreeOps } from '../agents/processTree'
import type { Env } from '../env/shellEnv'
import { ProcRunner } from '../procs/procRunner'
import { nodePtyFactory } from '../pty/ptyFactory'
import type { PtyExitEvent, PtyFactory, PtyProcess, PtySpawnOptions } from '../pty/ptyFactory'
import { samePath } from '../spaces/scanRepos'
import { lastOutputLine, portFromOutput, ServerManager, shellCommand } from './serverManager'
import type { ServerManagerDeps } from './serverManager'

class FakePty implements PtyProcess {
  readonly pid = 5150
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
  write(): void {}
  resize(): void {}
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

let root = ''
let repo = ''

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'orquesta srv-')))
  repo = join(root, 'repo')
  await fs.mkdir(join(repo, 'web'), { recursive: true })
})

afterEach(async () => {
  vi.useRealTimers()
  await fs.rm(root, { recursive: true, force: true }).catch(() => undefined)
})

const env: Env = {}
for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v

function setup(overrides: Partial<ServerManagerDeps> = {}, factory?: PtyFactory) {
  let servers: DevServerConfig[] = []
  const ptys: FakePty[] = []
  const updates: DevServerInfo[] = []
  const removed: string[] = []
  const killed: number[] = []
  const procs = new ProcRunner({
    ptyFactory:
      factory ??
      ((o) => {
        const p = new FakePty(o)
        ptys.push(p)
        return p
      }),
    emitData: () => undefined
  })
  let n = 0
  const deps: ServerManagerDeps = {
    procs,
    platform: process.platform,
    getServers: () => servers.map((s) => structuredClone(s)),
    setServers: (list) => {
      servers = list.map((s) => structuredClone(s))
    },
    findRepo: async (p) => (samePath(p, repo) ? repo : null),
    getEnv: async () => env,
    emitUpdate: (i) => updates.push(i),
    emitRemoved: (id) => removed.push(id),
    processOps: null,
    treeKill: async (pid) => {
      killed.push(pid)
    },
    probePort: async () => false,
    newId: () => `cccccccc-2222-4333-8444-55555555555${n++}`,
    ...overrides
  }
  const manager = new ServerManager(deps)
  return { manager, procs, ptys, updates, removed, killed, getServers: () => servers }
}

const input = (over: Partial<DevServerConfigInput> = {}): DevServerConfigInput => ({
  projectPath: repo,
  name: 'web · dev',
  command: 'pnpm dev',
  cwd: 'web',
  port: null,
  env: { FOO: 'bar' },
  ...over
})

describe('utilidades', () => {
  it('puerto de la primera URL local, aunque venga con ANSI', () => {
    const out = '\x1b[32m  ➜  Local:\x1b[39m   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\r\n  ➜  Network: http://192.168.1.2:5173/'
    expect(portFromOutput(out)).toBe(5173)
    expect(portFromOutput('ready on http://0.0.0.0:8000')).toBe(8000)
    expect(portFromOutput('listening at http://[::1]:4321/')).toBe(4321)
    expect(portFromOutput('https://127.0.0.1:8443')).toBe(8443)
    expect(portFromOutput('see https://example.com:443/docs')).toBeNull()
    expect(lastOutputLine('uno\r\n\x1b[31mError: EADDRINUSE\x1b[0m\r\n\r\n')).toBe('Error: EADDRINUSE')
    expect(lastOutputLine('')).toBeNull()
  })

  it('shell por plataforma', () => {
    expect(shellCommand('npm run dev && echo "x"', 'win32', { ComSpec: 'C:\\Windows\\system32\\cmd.exe' })).toEqual({
      file: 'C:\\Windows\\system32\\cmd.exe',
      args: '/d /s /c "npm run dev && echo "x""'
    })
    expect(shellCommand('npm run dev', 'darwin', { SHELL: '/bin/zsh' })).toEqual({ file: '/bin/zsh', args: ['-lc', 'npm run dev'] })
    expect(shellCommand('npm run dev', 'linux', {})).toEqual({ file: '/bin/sh', args: ['-lc', 'npm run dev'] })
  })
})

describe('ServerManager', () => {
  it('CRUD: alta con UUID, edición, borrado (parando si está en marcha) y rutas validadas', async () => {
    const t = setup()
    const created = await t.manager.save(input())
    expect(created.config).toMatchObject({ id: 'cccccccc-2222-4333-8444-555555555550', projectPath: repo, cwd: 'web' })
    expect(created.runtime.status).toBe('stopped')
    const edited = await t.manager.save(input({ id: created.config.id, name: 'Web', port: 3000 }))
    expect(edited.config).toMatchObject({ name: 'Web', port: 3000 })
    expect(t.manager.list()).toHaveLength(1)
    await expect(t.manager.save(input({ id: 'dddddddd-2222-4333-8444-555555555555' }))).rejects.toThrow('no existe')
    await expect(t.manager.save(input({ projectPath: root }))).rejects.toThrow('no es un repo')
    await expect(t.manager.save(input({ cwd: 'no-existe' }))).rejects.toThrow('no existe')

    await t.manager.start(created.config.id, true, 80, 24)
    const pty = t.ptys[0] as FakePty
    // Al parar, tree-kill y el PTY sale.
    t.manager.delete(created.config.id).catch(() => undefined)
    await vi.waitFor(() => expect(t.killed).toEqual([pty.pid]))
    pty.exit(1)
    await vi.waitFor(() => expect(t.removed).toEqual([created.config.id]))
    expect(t.getServers()).toEqual([])
  })

  it('cwd que sale del proyecto por un enlace: rechazado', async () => {
    const outside = join(root, 'fuera')
    await fs.mkdir(outside)
    await fs.symlink(outside, join(repo, 'enlace'), 'junction')
    const t = setup()
    await expect(t.manager.save(input({ cwd: 'enlace' }))).rejects.toThrow('dentro del proyecto')
    // Si el enlace aparece después de guardarlo, tampoco arranca.
    const ok = await t.manager.save(input({ cwd: 'web' }))
    await fs.rm(join(repo, 'web'), { recursive: true })
    await fs.symlink(outside, join(repo, 'web'), 'junction')
    await expect(t.manager.start(ok.config.id, false, 80, 24)).rejects.toThrow('dentro del proyecto')
    expect(t.ptys).toHaveLength(0)
  })

  it('puerto ocupado (servidor TCP real): port-busy salvo con force', async () => {
    const busy: Server = createServer()
    await new Promise<void>((r) => busy.listen(0, '127.0.0.1', () => r()))
    const port = (busy.address() as { port: number }).port
    try {
      const t = setup({ probePort: undefined })
      const { config } = await t.manager.save(input({ port }))
      expect(await t.manager.start(config.id, false, 80, 24)).toEqual({ started: false, reason: 'port-busy', port })
      expect(t.ptys).toHaveLength(0)
      const forced = await t.manager.start(config.id, true, 80, 24)
      expect(forced.started).toBe(true)
      ;(t.ptys[0] as FakePty).exit(0)
    } finally {
      await new Promise<void>((r) => busy.close(() => r()))
    }
  })

  it('estados con PTY falso: starting → puerto en la salida → up; salida con error y mensaje', async () => {
    vi.useFakeTimers()
    let listening = false
    const t = setup({ probePort: async () => listening })
    const { config } = await t.manager.save(input())
    const result = await t.manager.start(config.id, false, 100, 30)
    expect(result.started && result.info.runtime).toMatchObject({ status: 'starting', pid: 5150, port: null, url: null })
    const pty = t.ptys[0] as FakePty
    expect(() => t.manager.openTarget(config.id)).toThrow('Este servidor aún no tiene puerto.')
    expect(pty.options.cwd).toBe(join(repo, 'web'))
    expect(pty.options.env).toMatchObject({ FOO: 'bar', TERM: 'xterm-256color' })
    if (process.platform === 'win32') expect(pty.options.args).toBe('/d /s /c "pnpm dev"')

    pty.emit('  ➜  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\r\n')
    expect(t.manager.get(config.id).runtime).toMatchObject({ status: 'starting', port: 5173, url: 'http://localhost:5173' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.manager.get(config.id).runtime.status).toBe('starting')
    listening = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.manager.get(config.id).runtime.status).toBe('up')
    expect(t.manager.openTarget(config.id)).toEqual({ port: 5173, url: 'http://localhost:5173' })

    pty.emit('Error: algo falló\r\n\r\n')
    pty.exit(1)
    expect(t.manager.get(config.id).runtime).toMatchObject({
      status: 'error',
      pid: null,
      exitCode: 1,
      errorMessage: 'El servidor terminó con código 1: Error: algo falló'
    })
    expect(t.updates.map((u) => u.runtime.status)).toEqual(['stopped', 'starting', 'starting', 'up', 'error'])
  })

  it('stop: stopping → tree-kill → stopped; si no sale, pty.kill() y se da por parado', async () => {
    const t = setup({ options: { stopTimeoutMs: 20, killGraceMs: 20 } })
    const { config } = await t.manager.save(input({ port: 3000 }))
    await t.manager.start(config.id, false, 80, 24)
    const pty = t.ptys[0] as FakePty
    const stopping = t.manager.stop(config.id)
    expect(t.manager.get(config.id).runtime.status).toBe('stopping')
    await vi.waitFor(() => expect(t.killed).toEqual([pty.pid]))
    pty.exit(1) // código ≠ 0, pero lo paramos nosotros
    expect((await stopping).runtime).toMatchObject({ status: 'stopped', errorMessage: null })

    await t.manager.start(config.id, false, 80, 24)
    const stubborn = t.ptys[1] as FakePty
    const info = await t.manager.stop(config.id)
    expect(stubborn.killed).toBe(1)
    expect(info.runtime.status).toBe('stopped')
    expect(t.procs.isRunning(config.id)).toBe(false)
    // Parado, se abre el puerto configurado.
    expect(t.manager.openTarget(config.id)).toEqual({ port: 3000, url: 'http://localhost:3000' })
  })

  it('restart = parar + levantar con force; liveCount y stopAll', async () => {
    let busy = true
    const t = setup({ probePort: async () => busy })
    const { config } = await t.manager.save(input({ port: 3000 }))
    expect(await t.manager.start(config.id, false, 80, 24)).toMatchObject({ started: false })
    busy = false
    await t.manager.start(config.id, false, 80, 24)
    expect(t.manager.liveCount()).toBe(1)
    busy = true
    const restarting = t.manager.restart(config.id, 80, 24)
    await vi.waitFor(() => expect(t.killed).toHaveLength(1))
    ;(t.ptys[0] as FakePty).exit(0)
    expect((await restarting).runtime.status).toBe('starting')
    expect(t.ptys).toHaveLength(2)

    const all = t.manager.stopAll(5000)
    await vi.waitFor(() => expect(t.killed).toHaveLength(2))
    ;(t.ptys[1] as FakePty).exit(0)
    await all
    expect(t.manager.liveCount()).toBe(0)
  })

  it('parar o borrar mientras se prepara el arranque: espera al PTY y lo para', async () => {
    for (const action of ['stop', 'delete'] as const) {
      let release: ((busy: boolean) => void) | null = null
      const t = setup({ probePort: () => new Promise<boolean>((r) => (release = r)) })
      const { config } = await t.manager.save(input({ port: 3000 }))
      const starting = t.manager.start(config.id, false, 80, 24)
      const ending = action === 'stop' ? t.manager.stop(config.id) : t.manager.delete(config.id)
      await vi.waitFor(() => expect(release).not.toBeNull()) // el arranque está comprobando el puerto
      release!(false) // estaba libre: se lanza el PTY
      await starting
      await vi.waitFor(() => expect(t.killed).toHaveLength(1))
      ;(t.ptys[0] as FakePty).exit(0)
      await ending
      expect(t.procs.isRunning(config.id)).toBe(false)
      expect(t.manager.liveCount()).toBe(0)
      if (action === 'delete') expect(t.getServers()).toEqual([])
      else expect(t.manager.get(config.id).runtime.status).toBe('stopped')
    }
  })

  it('un sondeo en vuelo de un arranque anterior no deja una segunda cadena de sondeo', async () => {
    vi.useFakeTimers()
    let calls = 0
    let hold = true
    let release: (up: boolean) => void = () => undefined
    const t = setup({
      probePort: () => {
        calls++
        if (hold) {
          hold = false
          return new Promise<boolean>((r) => (release = r))
        }
        return Promise.resolve(false)
      },
      options: { pollMs: 100 }
    })
    const { config } = await t.manager.save(input({ port: 3000 }))
    await t.manager.start(config.id, true, 80, 24)
    await vi.advanceTimersByTimeAsync(100) // primer sondeo, que se queda colgado
    expect(calls).toBe(1)
    const stopping = t.manager.stop(config.id)
    await vi.waitFor(() => expect(t.killed).toHaveLength(1))
    ;(t.ptys[0] as FakePty).exit(0)
    await stopping
    await t.manager.start(config.id, true, 80, 24)
    release(false) // el sondeo viejo termina ahora, con el arranque nuevo ya en 'starting'
    await vi.advanceTimersByTimeAsync(0)
    calls = 0
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toBe(10) // una sola cadena: un sondeo cada 100 ms
  })

  it('stop con foto del árbol: reapSurvivors mata los supervivientes', async () => {
    const tree: ProcInfo[] = [
      { pid: 5150, ppid: 1, name: 'cmd.exe', created: 'a' },
      { pid: 5151, ppid: 5150, name: 'node.exe', created: 'b' }
    ]
    const kill = vi.fn()
    let lists = 0
    const ops: ProcessTreeOps = { list: async () => (lists++ === 0 ? tree : [tree[1] as ProcInfo]), kill }
    const info = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const t = setup({ processOps: ops })
    const { config } = await t.manager.save(input())
    await t.manager.start(config.id, false, 80, 24)
    const stopping = t.manager.stop(config.id)
    await vi.waitFor(() => expect(t.killed).toHaveLength(1))
    ;(t.ptys[0] as FakePty).exit(0)
    await stopping
    expect(kill).toHaveBeenCalledWith(5151)
    info.mockRestore()
  })
})

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  const port = (s.address() as { port: number }).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

describe.runIf(process.platform === 'win32')('integración real en Windows (node-pty + cmd.exe + taskkill)', () => {
  function realSetup() {
    let servers: DevServerConfig[] = []
    const output: string[] = []
    const procs = new ProcRunner({ ptyFactory: nodePtyFactory, emitData: (e) => output.push(e.data) })
    const manager = new ServerManager({
      procs,
      platform: 'win32',
      getServers: () => servers.map((s) => structuredClone(s)),
      setServers: (list) => {
        servers = list.map((s) => structuredClone(s))
      },
      findRepo: async (p) => (samePath(p, repo) ? repo : null),
      getEnv: async () => buildPtyEnv(env),
      emitUpdate: () => undefined,
      emitRemoved: () => undefined,
      processOps: windowsProcessOps,
      treeKill: (pid) => new Promise<void>((resolve, reject) => treeKill(pid, (e) => (e ? reject(e) : resolve()))),
      options: { pollMs: 200 }
    })
    return { manager, output: () => output.join('') }
  }

  it('comillas y && llegan intactos a cmd.exe', async () => {
    const t = realSetup()
    const { config } = await t.manager.save(
      input({ cwd: '', command: `node -e "console.log('a b' + ' c')" && echo "ok y fin"`, env: {} })
    )
    await t.manager.start(config.id, false, 120, 30)
    await vi.waitFor(() => expect(t.manager.get(config.id).runtime.status).toBe('stopped'), { timeout: 15_000, interval: 100 })
    const out = t.output()
    expect(out).toContain('a b c')
    expect(out).toContain('"ok y fin"')
    expect(t.manager.get(config.id).runtime.exitCode).toBe(0)
  })

  it('hijo y nieto escuchando: se pone up y, tras parar, no queda vivo ningún PID de la foto', async () => {
    const port = await freePort()
    const dir = join(repo, 'scripts con espacio')
    await fs.mkdir(dir)
    const spawnChild = (file: string) =>
      `const { spawn } = require('child_process'); spawn(process.execPath, [require('path').join(__dirname, '${file}'), process.argv[2]], { stdio: 'inherit' }); setInterval(() => {}, 1000)\n`
    await fs.writeFile(join(dir, 'parent.js'), spawnChild('child.js'))
    await fs.writeFile(join(dir, 'child.js'), spawnChild('grandchild.js'))
    await fs.writeFile(
      join(dir, 'grandchild.js'),
      "const port = Number(process.argv[2]); require('net').createServer().listen(port, '127.0.0.1', () => console.log('escuchando en http://localhost:' + port))\n"
    )
    const t = realSetup()
    const { config } = await t.manager.save(
      input({ cwd: 'scripts con espacio', command: `node "${join(dir, 'parent.js')}" ${port}`, port, env: {} })
    )
    const started = await t.manager.start(config.id, false, 120, 30)
    expect(started.started).toBe(true)
    let snapshot: ProcInfo[] = []
    try {
      await vi.waitFor(() => expect(t.manager.get(config.id).runtime.status).toBe('up'), { timeout: 20_000, interval: 200 })
      const pid = t.manager.get(config.id).runtime.pid as number
      snapshot = await snapshotTree(windowsProcessOps, pid)
      // cmd.exe + parent + child + grandchild (puede haber un conhost más).
      expect(snapshot.filter((p) => /node/i.test(p.name)).length).toBeGreaterThanOrEqual(3)

      const t0 = Date.now()
      const info = await t.manager.stop(config.id)
      expect(info.runtime.status).toBe('stopped')
      // El PTY sale por taskkill, sin agotar la espera de 5 s.
      expect(Date.now() - t0).toBeLessThan(5000)
      const survivors = findSurvivors(snapshot, await windowsProcessOps.list())
      // Mismo PID, nombre y CreationDate: un PID reutilizado por otro proceso no cuenta como superviviente.
      expect(survivors).toEqual([])
    } finally {
      // Por si el test falla a medias: no dejar procesos.
      for (const p of findSurvivors(snapshot, await windowsProcessOps.list().catch(() => []))) {
        try {
          process.kill(p.pid)
        } catch {
          // ya no existe
        }
      }
    }
  }, 60_000)
})
