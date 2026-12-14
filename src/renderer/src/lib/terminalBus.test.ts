import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentBufferSnapshot } from '@shared/types'

/** API falsa de una máquina: apunta lo que se pide y deja emitir salida. */
const calls: string[] = []
let emitData: ((event: { id: string; data: string; seq: number }) => void) | null = null
const fakeApi = {
  agents: {
    getBuffer: vi.fn((id: string, since?: { afterSeq: number }): Promise<AgentBufferSnapshot> => {
      calls.push(since ? `buffer:${id}:${since.afterSeq}` : `buffer:${id}`)
      return Promise.resolve({ data: '', seq: 0 })
    }),
    release: vi.fn((id: string) => calls.push(`release:${id}`)),
    write: vi.fn(),
    resize: vi.fn(),
    onData: (listener: (event: { id: string; data: string; seq: number }) => void) => {
      emitData = listener
      return () => undefined
    },
    onSize: () => () => undefined
  },
  procs: {
    getBuffer: vi.fn(() => Promise.resolve({ data: '', seq: 0 })),
    release: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    onData: () => () => undefined,
    onSize: () => () => undefined
  }
}

vi.mock('./api', () => ({
  localMachineId: () => 'm1',
  machineApi: () => fakeApi
}))

const { terminalSource } = await import('./terminalBus')

describe('terminalBus', () => {
  beforeEach(() => {
    calls.length = 0
  })

  it('con el último que escucha, el main suelta la terminal; con otro aún escuchando, no', async () => {
    const source = terminalSource('agent', 'm1|a1')
    const a = source.subscribe(() => undefined, { follow: false })
    await source.getBuffer()
    const b = source.subscribe(() => undefined, { follow: false })
    a()
    expect(calls).toEqual(['buffer:a1'])
    b()
    b()
    expect(calls).toEqual(['buffer:a1', 'release:a1'])
  })

  it('quien solo escucha hace que el main la siga; quien pide el buffer él mismo, no lo pide dos veces', () => {
    const passive = terminalSource('agent', 'm1|a2').subscribe(() => undefined)
    expect(calls).toEqual(['buffer:a2'])
    const own = terminalSource('agent', 'm1|a2').subscribe(() => undefined)
    expect(calls).toEqual(['buffer:a2'])
    passive()
    own()
    expect(calls).toEqual(['buffer:a2', 'release:a2'])
  })

  it('reenganche: pide desde el último seq y la salida llega a quien escucha', async () => {
    const source = terminalSource('agent', 'm1|a3')
    const seen: string[] = []
    const off = source.subscribe((event) => seen.push(event.data), { follow: false })
    await source.getBuffer({ afterSeq: 7, epoch: 'e1' })
    emitData?.({ id: 'a3', data: 'hola', seq: 8 })
    emitData?.({ id: 'otro', data: 'no', seq: 1 })
    expect(calls).toEqual(['buffer:a3:7'])
    expect(seen).toEqual(['hola'])
    off()
    expect(calls).toEqual(['buffer:a3:7', 'release:a3'])
  })

  it('una terminal que nunca se pidió no se suelta (el main no la seguía)', () => {
    const off = terminalSource('agent', 'm1|a4').subscribe(() => undefined, { follow: false })
    off()
    expect(calls).toEqual([])
  })
})
