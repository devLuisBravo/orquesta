import { EventEmitter } from 'node:events'
import type { SpawnOptions } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { HostLock, HostLockState } from '../host/hostLock'
import { ensureHost, HOST_START_TIMEOUT_MS, HOST_STOP_WAIT_MS, HostLaunchError } from './hostLauncher'
import type { HostLauncherDeps, LaunchedChild } from './hostLauncher'

const USER_DATA = process.platform === 'win32' ? 'C:\\Users\\ana\\AppData\\Roaming\\Orquesta' : '/home/ana/.config/Orquesta'
const EXEC = process.platform === 'win32' ? 'C:\\Orquesta\\Orquesta.exe' : '/opt/Orquesta/orquesta'
const SCRIPT = join(EXEC, '..', 'resources', 'app.asar', 'out', 'main', 'host.js')
const LOG = join(USER_DATA, 'logs', 'host.log')

function lock(pid: number): HostLock {
  return {
    pid,
    version: '1.0.0',
    protocol: 1,
    machineId: '11111111-2222-4333-8444-555555555555',
    endpoint: '\\\\.\\pipe\\orquesta-host-0123456789abcdef',
    tcp: null,
    startedAt: '2026-12-07T10:00:00.000Z'
  }
}

class FakeChild extends EventEmitter implements LaunchedChild {
  readonly pid = 4321
  unref = vi.fn()
}

interface Harness {
  deps: Partial<HostLauncherDeps>
  spawn: ReturnType<typeof vi.fn<HostLauncherDeps['spawn']>>
  child: FakeChild
  checks: () => number
  /** Hora falsa (ms): avanza con cada `sleep`. */
  clock: () => number
}

/**
 * `states`: lo que devuelve cada lectura del lock, en orden (la última se repite). `onPoll(n)` se llama antes de la
 * lectura n (desde 0), p. ej. para que el hijo salga a mitad.
 */
function harness(states: HostLockState[], onPoll?: (n: number, child: FakeChild) => void): Harness {
  let time = 1000
  let reads = 0
  const child = new FakeChild()
  const spawn = vi.fn<HostLauncherDeps['spawn']>(() => child)
  const deps: Partial<HostLauncherDeps> = {
    checkHostLock: async () => {
      onPoll?.(reads, child)
      const state = states[Math.min(reads, states.length - 1)]
      reads++
      return state
    },
    spawn,
    now: () => time,
    sleep: async (ms) => {
      time += ms
    },
    env: { Path: 'C:\\Windows', ELECTRON_RUN_AS_NODE: undefined }
  }
  return { deps, spawn, child, checks: () => reads, clock: () => time }
}

const NONE: HostLockState = { state: 'none' }

describe('ensureHost', () => {
  it('si ya hay un anfitrión escuchando, lo devuelve sin lanzar nada', async () => {
    const h = harness([{ state: 'live', lock: lock(77) }])
    await expect(ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })).resolves.toEqual({
      lock: lock(77),
      launched: false
    })
    expect(h.spawn).not.toHaveBeenCalled()
  })

  it('si no, lo lanza desacoplado en modo Node y espera a que el lock diga que escucha', async () => {
    const h = harness([NONE, NONE, NONE, { state: 'live', lock: lock(4321) }])
    const result = await ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })
    expect(result).toEqual({ lock: lock(4321), launched: true })
    expect(h.spawn).toHaveBeenCalledTimes(1)
    const [command, args, options] = h.spawn.mock.calls[0] as [string, string[], SpawnOptions]
    expect(command).toBe(EXEC)
    expect(args).toEqual([SCRIPT, 'run', '--user-data-dir', USER_DATA])
    expect(options).toEqual({
      env: { Path: 'C:\\Windows', ELECTRON_RUN_AS_NODE: '1' },
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    })
    expect(h.child.unref).toHaveBeenCalled()
    expect(h.checks()).toBe(4)
  })

  it('un lock viejo (pid muerto o endpoint mudo) no vale: se lanza otro', async () => {
    const stale: HostLockState = { state: 'stale', lock: lock(5), reason: 'pid' }
    const h = harness([stale, stale, { state: 'live', lock: lock(4321) }])
    await expect(ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })).resolves.toEqual({
      lock: lock(4321),
      launched: true
    })
    expect(h.spawn).toHaveBeenCalledTimes(1)
  })

  it('si el hijo sale con error antes de escuchar, falla con su código y la ruta del log', async () => {
    const h = harness([NONE], (n, child) => {
      if (n === 2) child.emit('exit', 2, null)
    })
    const error = await ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps }).catch(
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(HostLaunchError)
    expect(error).toMatchObject({ exitCode: 2, logPath: LOG })
    expect((error as Error).message).toBe(`El anfitrión terminó con código 2 sin llegar a escuchar. Mira ${LOG}.`)
  })

  it('si lo mata una señal, lo dice', async () => {
    const h = harness([NONE], (n, child) => {
      if (n === 1) child.emit('exit', null, 'SIGKILL')
    })
    await expect(ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })).rejects.toThrow(
      /terminó por la señal SIGKILL/
    )
  })

  it('dos visores a la vez: el hijo sale con 0 (otro anfitrión tenía la carpeta) y vale el lock del otro', async () => {
    const h = harness([NONE, NONE, NONE, NONE, { state: 'live', lock: lock(999) }], (n, child) => {
      if (n === 2) child.emit('exit', 0, null)
    })
    await expect(ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })).resolves.toEqual({
      lock: lock(999),
      launched: true
    })
  })

  it('si no llega a escuchar a tiempo, falla tras el tope (15 s por defecto)', async () => {
    const h = harness([NONE])
    const started = h.clock()
    await expect(ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })).rejects.toThrow(
      `El anfitrión no respondió en 15 s. Mira ${LOG}.`
    )
    expect(h.clock() - started).toBe(HOST_START_TIMEOUT_MS)
  })

  it('el tope y el intervalo se pueden cambiar', async () => {
    const h = harness([NONE])
    const started = h.clock()
    await expect(
      ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, timeoutMs: 2000, pollIntervalMs: 500, deps: h.deps })
    ).rejects.toThrow(/no respondió en 2 s/)
    expect(h.clock() - started).toBe(2000)
    expect(h.checks()).toBe(6) // la de antes de lanzar y una cada 500 ms (0, 500, 1000, 1500, 2000)
  })

  it('si no se puede lanzar el ejecutable, falla con el error del sistema', async () => {
    const h = harness([NONE], (n, child) => {
      if (n === 1) child.emit('error', Object.assign(new Error('spawn Orquesta.exe ENOENT'), { code: 'ENOENT' }))
    })
    await expect(ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })).rejects.toThrow(
      'No se pudo lanzar el anfitrión: spawn Orquesta.exe ENOENT'
    )
  })

  describe('con un anfitrión que se está parando', () => {
    const stopping: HostLockState = { state: 'stopping', lock: { ...lock(55), stopping: true } }

    it('espera a que salga (lock fuera o pid muerto) y solo entonces lanza otro', async () => {
      const h = harness([stopping, stopping, stopping, NONE, NONE, { state: 'live', lock: lock(4321) }], (n) => {
        // Mientras se espera, aún no se ha lanzado nada.
        if (n <= 3) expect(h.spawn).not.toHaveBeenCalled()
      })
      const started = h.clock()
      await expect(ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })).resolves.toEqual({
        lock: lock(4321),
        launched: true
      })
      expect(h.spawn).toHaveBeenCalledTimes(1)
      // Tres esperas de 100 ms hasta que dejó de estar «parando»; después, lanzar y esperar a que escuche.
      expect(h.clock() - started).toBe(400)
    })

    it('un lock viejo tras la parada (pid muerto) tampoco vale: se lanza otro', async () => {
      const dead: HostLockState = { state: 'stale', lock: { ...lock(55), stopping: true }, reason: 'pid' }
      const h = harness([stopping, dead, { state: 'live', lock: lock(4321) }])
      await expect(ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })).resolves.toEqual({
        lock: lock(4321),
        launched: true
      })
      expect(h.spawn).toHaveBeenCalledTimes(1)
    })

    it('si mientras tanto otro visor lanzó uno que ya escucha, vale ese sin lanzar nada', async () => {
      const h = harness([stopping, stopping, { state: 'live', lock: lock(999) }])
      await expect(ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })).resolves.toEqual({
        lock: lock(999),
        launched: false
      })
      expect(h.spawn).not.toHaveBeenCalled()
    })

    it('con el tope (35 s por defecto) lanza otro igualmente', async () => {
      const h = harness([stopping])
      // «Parando» hasta que se lanza el nuevo; el nuevo escucha enseguida.
      h.deps.checkHostLock = async () => (h.spawn.mock.calls.length > 0 ? { state: 'live', lock: lock(4321) } : stopping)
      const started = h.clock()
      const result = ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })
      await expect(result).resolves.toEqual({ lock: lock(4321), launched: true })
      expect(h.spawn).toHaveBeenCalledTimes(1)
      expect(h.clock() - started).toBe(HOST_STOP_WAIT_MS)
    })

    it('el tope se puede cambiar', async () => {
      const h = harness([stopping, stopping, stopping, stopping, stopping, { state: 'live', lock: lock(4321) }])
      const result = ensureHost({
        userDataDir: USER_DATA,
        execPath: EXEC,
        hostScript: SCRIPT,
        stopWaitMs: 200,
        pollIntervalMs: 100,
        deps: h.deps
      })
      await expect(result).resolves.toEqual({ lock: lock(4321), launched: true })
      // La de antes, dos esperas hasta el tope (200 ms) y, ya lanzado, hasta que escucha.
      expect(h.spawn).toHaveBeenCalledTimes(1)
      expect(h.checks()).toBe(6)
    })
  })

  it('si `spawn` lanza, también', async () => {
    const h = harness([NONE])
    h.spawn.mockImplementation(() => {
      throw new Error('EPERM')
    })
    await expect(ensureHost({ userDataDir: USER_DATA, execPath: EXEC, hostScript: SCRIPT, deps: h.deps })).rejects.toThrow(
      HostLaunchError
    )
  })
})
