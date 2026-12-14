import { describe, expect, it, vi } from 'vitest'
import type { ProcInfo } from '../agents/processTree'
import { conptyHandlesOf, releaseWhenUnused, sharedProcessList, survivorsOf } from './conptyRelease'

const SPAWNED = Date.parse('2026-12-14T10:00:00.000Z')
const at = (iso: string): string => new Date(iso).toISOString()

function proc(pid: number, ppid: number, created: string, name = 'node.exe'): ProcInfo {
  return { pid, ppid, name, created: at(created) }
}

describe('survivorsOf', () => {
  it('descendientes del PTY creados después de arrancarlo; ni la raíz ni un PID reutilizado más viejo', () => {
    const all = [
      { pid: 0, ppid: 0, name: 'System Idle Process', created: '' },
      proc(1, 0, '2026-12-14T09:00:00Z', 'explorer.exe'),
      // Hijo y nieto del proceso del PTY (100, ya muerto).
      proc(200, 100, '2026-12-14T10:00:05Z'),
      proc(300, 200, '2026-12-14T10:00:06Z', 'ping.exe'),
      // Con el PID del padre por casualidad, pero de antes del PTY.
      proc(400, 100, '2026-12-14T08:00:00Z')
    ]
    expect(survivorsOf(all, 100, SPAWNED).map((p) => p.pid)).toEqual([200, 300])
    expect(survivorsOf([proc(1, 0, '2026-12-14T09:00:00Z')], 100, SPAWNED)).toEqual([])
  })

  it('también los huérfanos recientes (su padre intermedio ya salió), pero no los viejos ni los conhost', () => {
    const all = [
      proc(1, 0, '2026-12-14T09:00:00Z', 'explorer.exe'),
      proc(50, 1, '2026-12-14T09:00:01Z', 'Orquesta.exe'),
      // `start /b`: su padre (un cmd, 210) ya no existe.
      proc(220, 210, '2026-12-14T10:00:07Z'),
      // Huérfano de antes del PTY y una consola del anfitrión.
      proc(230, 999, '2026-12-14T08:00:00Z'),
      proc(240, 999, '2026-12-14T10:00:08Z', 'conhost.exe'),
      // Hijo de un proceso vivo: no es huérfano.
      proc(250, 50, '2026-12-14T10:00:09Z', 'powershell.exe')
    ]
    expect(survivorsOf(all, 100, SPAWNED).map((p) => p.pid)).toEqual([220])
  })

  it('si el PID raíz ya es de otro proceso, no cuenta como superviviente', () => {
    const all = [proc(100, 1, '2026-12-14T10:30:00Z', 'otro.exe')]
    expect(survivorsOf(all, 100, SPAWNED)).toEqual([])
  })
})

describe('releaseWhenUnused', () => {
  function handles() {
    return { exited: () => true, release: vi.fn() }
  }

  it('sin supervivientes, cierra la consola enseguida', async () => {
    const h = handles()
    const waits: number[] = []
    await releaseWhenUnused(h, 100, SPAWNED, {
      listProcesses: async () => [],
      schedule: (run, ms) => {
        waits.push(ms)
        run()
      }
    })
    expect(h.release).toHaveBeenCalledTimes(1)
    // Solo la espera inicial (para no competir con quien esté parando el árbol).
    expect(waits).toEqual([10_000])
  })

  it('con un hijo vivo espera, y la cierra cuando ya no está', async () => {
    const h = handles()
    const lists: ProcInfo[][] = [[proc(200, 100, '2026-12-14T10:00:05Z')], [proc(200, 100, '2026-12-14T10:00:05Z')], []]
    const waits: number[] = []
    const log = vi.fn()
    await releaseWhenUnused(h, 100, SPAWNED, {
      listProcesses: async () => lists.shift() ?? [],
      schedule: (run, ms) => {
        waits.push(ms)
        expect(h.release).not.toHaveBeenCalled()
        run()
      },
      firstCheckMs: 0,
      retryMs: [10, 20, 30],
      log
    })
    expect(waits).toEqual([10, 20])
    expect(h.release).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('si no se pueden listar los procesos, no cierra; agotados los intentos (si hay tope), la deja abierta', async () => {
    const h = handles()
    const log = vi.fn()
    await releaseWhenUnused(h, 100, SPAWNED, {
      listProcesses: async () => {
        throw new Error('powershell')
      },
      schedule: (run) => run(),
      firstCheckMs: 0,
      retryMs: [1, 1],
      maxAttempts: 3,
      log
    })
    expect(h.release).not.toHaveBeenCalled()
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining('se queda abierta'))
  })
})

describe('conptyHandlesOf', () => {
  it('solo con la forma de node-pty 1.1 y ConPTY; suelta la entrada y para la salida', () => {
    const input = { destroy: vi.fn() }
    const output = { dispose: vi.fn() }
    const agent: Record<string, unknown> = { _useConpty: true, _useConptyDll: false, _inSocket: input, _conoutSocketWorker: output }
    const h = conptyHandlesOf({ _agent: agent })
    expect(h).not.toBeNull()
    expect(h?.exited()).toBe(false)
    agent['_exitCode'] = 0
    expect(h?.exited()).toBe(true)
    h?.release()
    expect(input.destroy).toHaveBeenCalled()
    expect(output.dispose).toHaveBeenCalled()

    expect(conptyHandlesOf({})).toBeNull()
    expect(conptyHandlesOf({ _agent: { ...agent, _useConpty: false } })).toBeNull()
    expect(conptyHandlesOf({ _agent: { ...agent, _useConptyDll: true } })).toBeNull()
    expect(conptyHandlesOf({ _agent: { ...agent, _inSocket: {} } })).toBeNull()
  })

  it('release no lanza aunque ya estén cerradas', () => {
    const agent = {
      _useConpty: true,
      _inSocket: { destroy: () => { throw new Error('cerrada') } },
      _conoutSocketWorker: { dispose: () => { throw new Error('parado') } }
    }
    expect(() => conptyHandlesOf({ _agent: agent })?.release()).not.toThrow()
  })
})

describe('sharedProcessList', () => {
  it('una lista sirve a las comprobaciones que coinciden en 3 s; después, o si falla, se lanza otra', async () => {
    let t = 0
    let calls = 0
    let fail = false
    const list = sharedProcessList(async () => {
      calls++
      if (fail) throw new Error('powershell')
      return []
    }, () => t)
    await Promise.all([list(), list()])
    t = 2_999
    await list()
    expect(calls).toBe(1)
    t = 3_000
    fail = true
    await expect(list()).rejects.toThrow('powershell')
    fail = false
    await list()
    expect(calls).toBe(3)
  })
})
