import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROBE_MAX_FAILURES, PROBE_RETRY_AFTER_MS, PROBE_SCRIPT_FILE, powershellPath, WindowsProbe } from './windowsProbe'

/** PowerShell falso: apunta lo que recibe por stdin y contesta lo que diga el test. */
class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly received: string[] = []
  killed = false

  constructor(private readonly reply: ((command: string) => string | null) | null) {
    super()
    this.stdin.on('data', (chunk: Buffer) => {
      for (const command of chunk.toString().split('\n').filter(Boolean)) {
        this.received.push(command)
        const line = this.reply?.(command)
        if (line !== null && line !== undefined) this.stdout.write(`${line}\n`)
      }
    })
  }

  kill(): boolean {
    this.killed = true
    this.emit('exit', 1)
    return true
  }
}

function setup(reply: ((command: string) => string | null) | null = () => '{"t":1}') {
  const children: FakeChild[] = []
  const written: { path: string; content: string }[] = []
  const probe = new WindowsProbe({
    userDataDir: 'C:\\datos',
    spawn: () => {
      const child = new FakeChild(reply)
      children.push(child)
      return child as unknown as ChildProcess
    },
    writeScript: async (path, content) => {
      written.push({ path, content })
    },
    startTimeoutMs: 1000,
    sampleTimeoutMs: 500
  })
  return { probe, children, written }
}

describe('WindowsProbe', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('escribe el script con BOM, lanza un PowerShell y le pide muestras por stdin', async () => {
    const { probe, children, written } = setup()
    expect((await probe.sample())?.t).toBe(1)
    expect((await probe.sample())?.t).toBe(1)
    expect(children).toHaveLength(1)
    expect(children[0]?.received).toEqual(['s', 's'])
    expect(written).toHaveLength(1)
    expect(written[0]?.path).toBe(join('C:\\datos', PROBE_SCRIPT_FILE))
    expect(written[0]?.content.startsWith('\uFEFF# ')).toBe(true)
    expect(written[0]?.content).toContain("$line -eq 'q'")
  })

  it('release cierra el PowerShell y la siguiente muestra lanza otro', async () => {
    const { probe, children } = setup()
    await probe.sample()
    probe.release()
    expect(children[0]?.killed).toBe(true)
    await probe.sample()
    expect(children).toHaveLength(2)
  })

  it('una línea que no es muestra da null sin cerrar el proceso', async () => {
    const { probe, children } = setup(() => '{"error":"algo","t":1}')
    expect(await probe.sample()).toBeNull()
    expect(children[0]?.killed).toBe(false)
  })

  it('sin respuesta a tiempo: null y fuera; tras varios fallos seguidos, descansa', async () => {
    vi.useFakeTimers()
    const { probe, children } = setup(null)
    for (let i = 0; i < PROBE_MAX_FAILURES; i++) {
      const result = probe.sample()
      await vi.advanceTimersByTimeAsync(1000)
      expect(await result).toBeNull()
    }
    expect(children).toHaveLength(PROBE_MAX_FAILURES)
    expect(children.every((c) => c.killed)).toBe(true)
    // Descansando: ni lo intenta.
    expect(await probe.sample()).toBeNull()
    expect(children).toHaveLength(PROBE_MAX_FAILURES)
    expect(console.warn).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + PROBE_RETRY_AFTER_MS)
    const again = probe.sample()
    await vi.advanceTimersByTimeAsync(1000)
    await again
    expect(children).toHaveLength(PROBE_MAX_FAILURES + 1)
  })

  it('sin powershell.exe (ENOENT): ya no lo vuelve a intentar', async () => {
    const children: FakeChild[] = []
    const probe = new WindowsProbe({
      userDataDir: 'C:\\datos',
      writeScript: async () => undefined,
      spawn: () => {
        const child = new FakeChild(null)
        children.push(child)
        setImmediate(() => child.emit('error', Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' })))
        return child as unknown as ChildProcess
      }
    })
    expect(await probe.sample()).toBeNull()
    expect(await probe.sample()).toBeNull()
    expect(children).toHaveLength(1)
    expect(console.warn).toHaveBeenCalledTimes(1)
  })

  it('el PowerShell de Windows por su ruta', () => {
    expect(powershellPath({ SystemRoot: 'D:\\Win' })).toMatch(/^D:\\Win[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/)
  })
})
