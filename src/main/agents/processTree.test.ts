import { describe, expect, it, vi } from 'vitest'
import {
  descendantsOf,
  findSurvivors,
  parseProcessList,
  parseUnixProcessList,
  reapSurvivors,
  snapshotTree,
  unixProcessOps,
  windowsProcessOps
} from './processTree'
import type { ProcInfo, ProcessTreeOps } from './processTree'

const T1 = '2026-12-03T10:00:00.0000000Z'
const T2 = '2026-12-03T10:00:01.0000000Z'
const T3 = '2026-12-03T10:00:02.0000000Z'

const ALL: ProcInfo[] = [
  { pid: 0, ppid: 0, name: 'Idle', created: '' },
  { pid: 100, ppid: 1, name: 'claude.exe', created: T1 },
  { pid: 200, ppid: 100, name: 'node.exe', created: T2 },
  { pid: 300, ppid: 200, name: 'bash.exe', created: T3 },
  { pid: 400, ppid: 100, name: 'old.exe', created: '2026-12-01T00:00:00.0000000Z' }, // PID padre reutilizado
  { pid: 500, ppid: 999, name: 'otro.exe', created: T1 }
]

describe('processTree', () => {
  it('parsea las líneas de PowerShell', () => {
    const out = `100\t1\t${T1}\tclaude.exe\r\n200\t100\t${T2}\tnode.exe\r\nbasura\r\n`
    expect(parseProcessList(out)).toEqual([
      { pid: 100, ppid: 1, created: T1, name: 'claude.exe' },
      { pid: 200, ppid: 100, created: T2, name: 'node.exe' }
    ])
  })

  it('descendientes recursivos, sin hijos más antiguos que el padre', () => {
    expect(descendantsOf(ALL, 100).map((p) => p.pid)).toEqual([100, 200, 300])
  })

  it('supervivientes: mismo PID, nombre y CreationDate', () => {
    const snapshot = descendantsOf(ALL, 100)
    const now: ProcInfo[] = [
      { pid: 200, ppid: 100, name: 'node.exe', created: T2 }, // sigue vivo
      { pid: 300, ppid: 1, name: 'bash.exe', created: '2026-12-03T11:00:00.0000000Z' } // PID reutilizado
    ]
    expect(findSurvivors(snapshot, now).map((p) => p.pid)).toEqual([200])
  })

  it('reapSurvivors mata solo los que coinciden y lo registra', async () => {
    const snapshot = descendantsOf(ALL, 100)
    const ops: ProcessTreeOps = {
      list: async () => [{ pid: 300, ppid: 1, name: 'bash.exe', created: T3 }],
      kill: vi.fn()
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const survivors = await reapSurvivors(ops, snapshot, 'x')
    expect(survivors.map((p) => p.pid)).toEqual([300])
    expect(ops.kill).toHaveBeenCalledWith(300)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('bash.exe (PID 300)'))
    warn.mockRestore()
  })

  it.runIf(process.platform === 'win32')('integración: Get-CimInstance ve este proceso con nombre y CreationDate', async () => {
    const tree = await snapshotTree(windowsProcessOps, process.pid)
    expect(tree[0]).toMatchObject({ pid: process.pid, name: expect.stringMatching(/node/i) })
    expect(tree[0]?.created).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('parsea `ps -o pid=,ppid=,lstart=,comm=` (macOS/Linux) con la fecha en ISO', () => {
    const out = [
      '    1     0 Mon Dec  1 08:00:00 2026 /sbin/launchd',
      '  100     1 Tue Dec  3 10:00:00 2026 /usr/local/bin/node',
      '  200   100 Tue Dec  3 10:00:01 2026 node server.js',
      'basura'
    ].join('\n')
    const list = parseUnixProcessList(out)
    expect(list.map((p) => [p.pid, p.ppid, p.name])).toEqual([
      [1, 0, '/sbin/launchd'],
      [100, 1, '/usr/local/bin/node'],
      [200, 100, 'node server.js']
    ])
    expect(list[1]?.created).toMatch(/^2026-12-03T\d{2}:00:00\.000Z$/)
    expect((list[1]?.created ?? '') < (list[2]?.created ?? '')).toBe(true)
    expect(descendantsOf(list, 100).map((p) => p.pid)).toEqual([100, 200])
  })

  it.runIf(process.platform !== 'win32')('integración: ps ve este proceso', async () => {
    const tree = await snapshotTree(unixProcessOps, process.pid)
    expect(tree[0]).toMatchObject({ pid: process.pid })
    expect(tree[0]?.created).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })
})
