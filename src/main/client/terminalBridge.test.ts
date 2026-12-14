import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE } from '@shared/ipc'
import type { HostEventChannel, IpcResult } from '@shared/ipc'
import type { BufferMessage, StreamRef } from '@shared/protocol'
import type { TerminalSize } from '@shared/types'
import type { MachineStatus } from './machineConnection'
import { TERMINAL_OFFLINE_MESSAGE, TERMINAL_TIMEOUT_MESSAGE, TerminalBridge } from './terminalBridge'
import type { TerminalConnection } from './terminalBridge'

/** Conexión falsa: apunta las suscripciones y las peticiones, y deja mandar `buf` y cambios de estado. */
class FakeConnection implements TerminalConnection {
  status: MachineStatus = 'online'
  readonly subscribed: StreamRef[] = []
  readonly unsubscribed: StreamRef[] = []
  readonly invoked: { channel: string; args: readonly unknown[] }[] = []
  /** Lo que contesta `invoke` (por defecto, un error). */
  answer: (channel: string, args: readonly unknown[]) => IpcResult<unknown> = () => ({ ok: false, error: 'sin respuesta' })
  private bufferListener: ((buf: BufferMessage) => void) | null = null
  private eventListener: ((channel: HostEventChannel, payload: unknown) => void) | null = null
  private readonly statusListeners = new Set<(status: MachineStatus) => void>()

  invoke(channel: string, args: readonly unknown[]): Promise<IpcResult<unknown>> {
    this.invoked.push({ channel, args })
    return Promise.resolve(this.answer(channel, args))
  }

  /** `afterSeq` y `epoch` de cada suscripción (undefined, entera). */
  readonly since: ({ afterSeq: number; epoch: string | undefined } | undefined)[] = []

  subscribe(stream: StreamRef, afterSeq?: number, epoch?: string): void {
    this.subscribed.push({ kind: stream.kind, id: stream.id })
    this.since.push(afterSeq === undefined ? undefined : { afterSeq, epoch })
  }

  unsubscribe(stream: StreamRef): void {
    this.unsubscribed.push({ kind: stream.kind, id: stream.id })
  }

  onBuffer(listener: (buf: BufferMessage) => void): () => void {
    this.bufferListener = listener
    return () => {
      this.bufferListener = null
    }
  }

  onEvent(listener: (channel: HostEventChannel, payload: unknown) => void): () => void {
    this.eventListener = listener
    return () => {
      this.eventListener = null
    }
  }

  onStatus(listener: (status: MachineStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  buf(stream: StreamRef, data: string, seq: number, reset: boolean, epoch = 'e1', size?: TerminalSize): void {
    this.bufferListener?.({ t: 'buf', kind: stream.kind, id: stream.id, data, seq, epoch, reset, ...(size ? { size } : {}) })
  }

  event(channel: HostEventChannel, payload: unknown): void {
    this.eventListener?.(channel, payload)
  }

  setStatus(status: MachineStatus): void {
    this.status = status
    for (const listener of [...this.statusListeners]) listener(status)
  }

  get statusListenerCount(): number {
    return this.statusListeners.size
  }
}

/**
 * Lo que hace el anfitrión con un stream (`hostServer.ts` + `agentManager.getBuffer`): antes de cualquier foto vacía
 * lo pendiente del PTY. Con `sub`, la conexión sale de los suscritos antes de la foto (lo pendiente va dentro del
 * `buf` y no como evento); con `agent:buffer`, lo pendiente sale como evento a los suscritos y después la foto.
 */
class FakeHostStream {
  data = ''
  seq = 0
  pending = ''
  /** Lo que llega a la ventana por eventos de datos (`ev`, que el router reenvía tal cual). */
  readonly events: { data: string; seq: number }[] = []

  constructor(private readonly connection: FakeConnection) {
    const subscribe = connection.subscribe.bind(connection)
    connection.subscribe = (stream) => {
      subscribe(stream)
      this.flush(false)
      connection.buf(stream, this.data, this.seq, true)
    }
    connection.answer = (channel) => {
      if (channel !== HOST_INVOKE.agentBuffer) return { ok: false, error: 'canal' }
      this.flush(true)
      return { ok: true, value: { data: this.data, seq: this.seq } }
    }
  }

  private flush(toSubscribers: boolean): void {
    if (this.pending === '') return
    this.seq += 1
    this.data += this.pending
    if (toSubscribers) this.events.push({ data: this.pending, seq: this.seq })
    this.pending = ''
  }
}

function setup(timeoutMs?: number, keepOnDisconnect?: boolean) {
  const connection = new FakeConnection()
  const emit = vi.fn()
  const bridge = new TerminalBridge({
    connection,
    emit,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(keepOnDisconnect !== undefined ? { keepOnDisconnect } : {})
  })
  return { connection, emit, bridge }
}

const AGENT: StreamRef = { kind: 'agent', id: 'a1' }
const PROC: StreamRef = { kind: 'proc', id: 'srv' }

afterEach(() => {
  vi.useRealTimers()
})

describe('TerminalBridge', () => {
  it('getBuffer se suscribe al stream entero y resuelve con su buf (sin reenviarlo a la ventana)', async () => {
    const { connection, emit, bridge } = setup()
    const buffer = bridge.getBuffer('agent', 'a1')
    expect(connection.subscribed).toEqual([AGENT])
    connection.buf(AGENT, 'hola', 7, true)
    await expect(buffer).resolves.toEqual({ data: 'hola', seq: 7, epoch: 'e1' })
    expect(emit).not.toHaveBeenCalled()
    expect(bridge.streams).toEqual([AGENT])
  })

  it('varios getBuffer del mismo id a la vez: una sola suscripción y el mismo buf para todos', async () => {
    const { connection, bridge } = setup()
    const a = bridge.getBuffer('proc', 'srv')
    const b = bridge.getBuffer('proc', 'srv')
    expect(connection.subscribed).toEqual([PROC])
    connection.buf(PROC, 'log', 3, true)
    await expect(Promise.all([a, b])).resolves.toEqual([
      { data: 'log', seq: 3, epoch: 'e1' },
      { data: 'log', seq: 3, epoch: 'e1' }
    ])
    // Otro más tarde pide la foto sin volver a suscribirse.
    connection.answer = () => ({ ok: true, value: { data: 'log y más', seq: 5 } })
    const c = bridge.getBuffer('proc', 'srv')
    expect(connection.subscribed).toEqual([PROC])
    await expect(c).resolves.toEqual({ data: 'log y más', seq: 5, epoch: 'e1' })
    expect(connection.invoked).toEqual([{ channel: HOST_INVOKE.procBuffer, args: ['srv'] }])
  })

  it('pedir otra vez el buffer de un stream que ya se sigue: lo pendiente llega también a la ventana', async () => {
    const { connection, emit, bridge } = setup()
    const host = new FakeHostStream(connection)
    host.pending = 'hola'
    await expect(bridge.getBuffer('agent', 'a1')).resolves.toEqual({ data: 'hola', seq: 1, epoch: 'e1' })
    // Otra vista de la misma terminal, con salida aún sin vaciar en el PTY.
    host.pending = ' y lo pendiente'
    await expect(bridge.getBuffer('agent', 'a1')).resolves.toEqual({ data: 'hola y lo pendiente', seq: 2, epoch: 'e1' })
    // La vista que ya la pintaba también lo recibe (como evento de datos), no solo la segunda petición.
    const delivered = [...host.events, ...emit.mock.calls.map(([, payload]) => payload as { data: string; seq: number })]
    expect(delivered).toContainEqual(expect.objectContaining({ data: ' y lo pendiente', seq: 2 }))
    expect(connection.subscribed).toEqual([AGENT])
  })

  it('la foto de un stream que ya se sigue falla si el anfitrión no la da', async () => {
    const { connection, bridge } = setup()
    const first = bridge.getBuffer('agent', 'a1')
    connection.buf(AGENT, 'hola', 1, true)
    await first
    connection.answer = () => ({ ok: false, error: 'Ese agente no existe.' })
    await expect(bridge.getBuffer('agent', 'a1')).rejects.toThrow('Ese agente no existe.')
    expect(bridge.streams).toEqual([AGENT])
  })

  describe('soltar y reengancharse desde un seq', () => {
    it('suelta el stream y, al volver, se suscribe desde ese seq y recibe solo lo que faltaba', async () => {
      const { connection, emit, bridge } = setup()
      const first = bridge.getBuffer('agent', 'a1')
      connection.buf(AGENT, 'hola', 3, true, 'e7')
      await expect(first).resolves.toEqual({ data: 'hola', seq: 3, epoch: 'e7' })
      bridge.release('agent', 'a1')
      expect(connection.unsubscribed).toEqual([AGENT])
      expect(bridge.streams).toEqual([])
      const again = bridge.getBuffer('agent', 'a1', { afterSeq: 3, epoch: 'e7' })
      expect(connection.since).toEqual([undefined, { afterSeq: 3, epoch: 'e7' }])
      connection.buf(AGENT, ' y más', 5, false, 'e7')
      await expect(again).resolves.toEqual({ data: ' y más', seq: 5, epoch: 'e7', reset: false })
      expect(emit).not.toHaveBeenCalled()
      expect(bridge.streams).toEqual([AGENT])
    })

    it('si el anfitrión ya no tiene lo que faltaba, llega el buffer entero con reset', async () => {
      const { connection, bridge } = setup()
      const again = bridge.getBuffer('agent', 'a1', { afterSeq: 3, epoch: 'viejo' })
      connection.buf(AGENT, 'todo', 9, true, 'e8')
      await expect(again).resolves.toEqual({ data: 'todo', seq: 9, epoch: 'e8', reset: true })
    })

    it('si el anfitrión ya no tiene el stream, nada que añadir (sin reset: se queda lo pintado)', async () => {
      const { connection, bridge } = setup()
      const again = bridge.getBuffer('agent', 'a1', { afterSeq: 3, epoch: 'e7' })
      connection.buf(AGENT, '', 0, true, '')
      await expect(again).resolves.toEqual({ data: '', seq: 0, reset: false })
    })

    it('un stream que ya se sigue (otra vista) da la foto entera, sin volver a suscribirse', async () => {
      const { connection, bridge } = setup()
      const first = bridge.getBuffer('agent', 'a1')
      connection.buf(AGENT, 'hola', 1, true)
      await first
      connection.answer = () => ({ ok: true, value: { data: 'hola y más', seq: 2 } })
      const again = await bridge.getBuffer('agent', 'a1', { afterSeq: 1, epoch: 'e1' })
      expect(again).toEqual({ data: 'hola y más', seq: 2, epoch: 'e1' })
      expect(again.reset).toBeUndefined()
      expect(connection.subscribed).toEqual([AGENT])
    })
  })

  it('un buf sin reset mientras se espera es salida normal: no resuelve lo pedido', async () => {
    const { connection, emit, bridge } = setup()
    const buffer = bridge.getBuffer('agent', 'a1')
    connection.buf(AGENT, 'continuación', 4, false)
    expect(emit).toHaveBeenCalledWith(HOST_EVENT.agentData, { id: 'a1', data: 'continuación', seq: 4 })
    connection.buf(AGENT, 'todo', 4, true)
    await expect(buffer).resolves.toEqual({ data: 'todo', seq: 4, epoch: 'e1' })
  })

  it('un buf que nadie pidió va a la ventana: con reset, como datos con reset; sin datos ni reset, nada', async () => {
    const { connection, emit, bridge } = setup()
    const buffer = bridge.getBuffer('proc', 'srv')
    connection.buf(PROC, 'inicio', 2, true)
    await buffer
    // Servidor reiniciado: el anfitrión mandó `resync` y la conexión volvió a suscribirse sola.
    connection.buf(PROC, 'arranque nuevo', 1, true)
    expect(emit).toHaveBeenLastCalledWith(HOST_EVENT.procData, { id: 'srv', data: 'arranque nuevo', seq: 1, reset: true })
    connection.buf(PROC, '', 1, false)
    expect(emit).toHaveBeenCalledTimes(1)
    connection.buf(PROC, ' y más', 2, false)
    expect(emit).toHaveBeenLastCalledWith(HOST_EVENT.procData, { id: 'srv', data: ' y más', seq: 2 })
  })

  it('ignora los buf de streams que no sigue', () => {
    const { connection, emit } = setup()
    connection.buf(AGENT, 'x', 1, true)
    expect(emit).not.toHaveBeenCalled()
  })

  it('sin conexión, getBuffer falla enseguida y no se suscribe', async () => {
    const { connection, bridge } = setup()
    connection.status = 'offline'
    await expect(bridge.getBuffer('agent', 'a1')).rejects.toThrow(TERMINAL_OFFLINE_MESSAGE)
    expect(connection.subscribed).toEqual([])
  })

  it('si la conexión se cae: lo pendiente falla y se olvidan las suscripciones', async () => {
    const { connection, bridge } = setup()
    const done = bridge.getBuffer('proc', 'srv')
    connection.buf(PROC, 'x', 1, true)
    await done
    const pending = bridge.getBuffer('agent', 'a1')
    connection.setStatus('offline')
    await expect(pending).rejects.toThrow(TERMINAL_OFFLINE_MESSAGE)
    expect(connection.unsubscribed).toEqual(expect.arrayContaining([AGENT, PROC]))
    expect(bridge.streams).toEqual([])
  })

  it('si el buf no llega a tiempo, falla (la suscripción sigue)', async () => {
    vi.useFakeTimers()
    const { bridge } = setup(1000)
    const pending = bridge.getBuffer('agent', 'a1')
    const assertion = expect(pending).rejects.toThrow(TERMINAL_TIMEOUT_MESSAGE)
    await vi.advanceTimersByTimeAsync(1000)
    await assertion
    expect(bridge.streams).toEqual([AGENT])
  })

  it('release deja de seguir el stream (y falla lo pendiente)', async () => {
    const { connection, emit, bridge } = setup()
    const pending = bridge.getBuffer('agent', 'a1')
    bridge.release('agent', 'a1')
    await expect(pending).rejects.toThrow()
    expect(connection.unsubscribed).toEqual([AGENT])
    connection.buf(AGENT, 'tarde', 1, true)
    expect(emit).not.toHaveBeenCalled()
    // Soltar uno que no se sigue no hace nada.
    bridge.release('proc', 'nada')
    expect(connection.unsubscribed).toEqual([AGENT])
  })

  it('un buf con reset de un stream que el anfitrión ya no tiene (vacío, sin epoch) no borra la terminal', async () => {
    const { connection, emit, bridge } = setup()
    const buffer = bridge.getBuffer('agent', 'a1')
    connection.buf(AGENT, 'hola', 3, true)
    await buffer
    connection.buf(AGENT, '', 0, true, '')
    expect(emit).not.toHaveBeenCalled()
    // Un buffer nuevo de verdad (agente reanudado) sí.
    connection.buf(AGENT, 'otra vez', 1, true, 'e2')
    expect(emit).toHaveBeenLastCalledWith(HOST_EVENT.agentData, { id: 'a1', data: 'otra vez', seq: 1, reset: true })
  })

  describe('en una remota (keepOnDisconnect)', () => {
    it('si la conexión se cae, lo pendiente falla pero las suscripciones siguen (la conexión las reanuda)', async () => {
      const { connection, emit, bridge } = setup(undefined, true)
      const done = bridge.getBuffer('proc', 'srv')
      connection.buf(PROC, 'x', 1, true)
      await done
      const pending = bridge.getBuffer('agent', 'a1')
      connection.setStatus('offline')
      await expect(pending).rejects.toThrow(TERMINAL_OFFLINE_MESSAGE)
      expect(connection.unsubscribed).toEqual([])
      expect(bridge.streams).toEqual([PROC, AGENT])
      // Al volver, lo que faltó desde el último `seq` llega como salida normal.
      connection.setStatus('online')
      connection.buf(PROC, ' y lo de mientras', 4, false)
      expect(emit).toHaveBeenLastCalledWith(HOST_EVENT.procData, { id: 'srv', data: ' y lo de mientras', seq: 4 })
      // Y la que se pidió sin respuesta, entera.
      connection.buf(AGENT, 'todo', 2, true)
      expect(emit).toHaveBeenLastCalledWith(HOST_EVENT.agentData, { id: 'a1', data: 'todo', seq: 2, reset: true })
    })

    it('conectando, getBuffer espera a su buf', async () => {
      const { connection, bridge } = setup(undefined, true)
      connection.status = 'connecting'
      const buffer = bridge.getBuffer('agent', 'a1')
      expect(connection.subscribed).toEqual([AGENT])
      connection.setStatus('online')
      connection.buf(AGENT, 'hola', 2, true)
      await expect(buffer).resolves.toEqual({ data: 'hola', seq: 2, epoch: 'e1' })
    })

    it('conectando, otra petición de un stream que ya sigue espera a conectar y pide la foto sin volver a suscribirse', async () => {
      const { connection, emit, bridge } = setup(undefined, true)
      const first = bridge.getBuffer('agent', 'a1')
      connection.buf(AGENT, 'hola', 1, true)
      await first
      connection.setStatus('offline')
      connection.setStatus('connecting')
      const second = bridge.getBuffer('agent', 'a1')
      expect(connection.subscribed).toEqual([AGENT])
      connection.answer = () => ({ ok: true, value: { data: 'hola y lo del corte', seq: 2 } })
      connection.setStatus('online')
      // Al volver, la conexión se suscribe sola desde el último `seq`: lo que faltó llega a la ventana.
      connection.buf(AGENT, ' y lo del corte', 2, false)
      await expect(second).resolves.toEqual({ data: 'hola y lo del corte', seq: 2, epoch: 'e1' })
      expect(emit).toHaveBeenCalledWith(HOST_EVENT.agentData, { id: 'a1', data: ' y lo del corte', seq: 2 })
      expect(connection.invoked).toEqual([{ channel: HOST_INVOKE.agentBuffer, args: ['a1'] }])
    })

    it('conectando, si se cae antes de conectar, la petición de un stream que ya sigue falla', async () => {
      const { connection, bridge } = setup(undefined, true)
      const first = bridge.getBuffer('agent', 'a1')
      connection.buf(AGENT, 'hola', 1, true)
      await first
      connection.setStatus('connecting')
      const second = bridge.getBuffer('agent', 'a1')
      connection.setStatus('offline')
      await expect(second).rejects.toThrow(TERMINAL_OFFLINE_MESSAGE)
      expect(connection.invoked).toEqual([])
      // No deja oyentes colgados: solo el del puente.
      expect(connection.statusListenerCount).toBe(1)
    })

    it('conectando, soltar el puente falla lo que esperaba a conectar', async () => {
      const { connection, bridge } = setup(undefined, true)
      const first = bridge.getBuffer('agent', 'a1')
      connection.buf(AGENT, 'hola', 1, true)
      await first
      connection.setStatus('connecting')
      const second = bridge.getBuffer('agent', 'a1')
      bridge.dispose()
      await expect(second).rejects.toThrow(TERMINAL_OFFLINE_MESSAGE)
      expect(connection.statusListenerCount).toBe(0)
    })

    it('sin conexión, getBuffer falla enseguida pero se queda suscrito: al volver llega el buffer entero', async () => {
      const { connection, emit, bridge } = setup(undefined, true)
      connection.status = 'offline'
      await expect(bridge.getBuffer('agent', 'a1')).rejects.toThrow(TERMINAL_OFFLINE_MESSAGE)
      expect(connection.subscribed).toEqual([AGENT])
      connection.setStatus('online')
      connection.buf(AGENT, 'todo', 5, true)
      expect(emit).toHaveBeenCalledWith(HOST_EVENT.agentData, { id: 'a1', data: 'todo', seq: 5, reset: true })
    })
  })

  describe('tamaño del PTY', () => {
    it('la foto lleva el tamaño del buf (sin él, un anfitrión anterior, no)', async () => {
      const { connection, bridge } = setup()
      const first = bridge.getBuffer('agent', 'a1')
      connection.buf(AGENT, 'hola', 1, true, 'e1', { cols: 120, rows: 40, owner: 'other' })
      await expect(first).resolves.toEqual({ data: 'hola', seq: 1, epoch: 'e1', size: { cols: 120, rows: 40, owner: 'other' } })
      const other = bridge.getBuffer('proc', 'srv')
      connection.buf(PROC, 'log', 1, true)
      await expect(other).resolves.toEqual({ data: 'log', seq: 1, epoch: 'e1' })
    })

    it('la foto de un stream que ya se sigue lleva el último tamaño que llegó por evento', async () => {
      const { connection, bridge } = setup()
      const first = bridge.getBuffer('agent', 'a1')
      connection.buf(AGENT, 'hola', 1, true, 'e1', { cols: 120, rows: 40, owner: 'none' })
      await first
      connection.event(HOST_EVENT.agentSize, { id: 'a1', cols: 90, rows: 30, owner: 'you' })
      // De una terminal que no se sigue, o con otra forma: no cuenta.
      connection.event(HOST_EVENT.agentSize, { id: 'otro', cols: 10, rows: 10, owner: 'you' })
      connection.event(HOST_EVENT.agentSize, { id: 'a1', cols: 'mucho', rows: 30 })
      connection.answer = () => ({ ok: true, value: { data: 'hola y más', seq: 2 } })
      await expect(bridge.getBuffer('agent', 'a1')).resolves.toEqual({
        data: 'hola y más',
        seq: 2,
        epoch: 'e1',
        size: { cols: 90, rows: 30, owner: 'you' }
      })
    })

    it('un buf que nadie pidió manda antes su tamaño a la ventana y después su salida', async () => {
      const { connection, emit, bridge } = setup(undefined, true)
      const first = bridge.getBuffer('agent', 'a1')
      connection.buf(AGENT, 'hola', 1, true, 'e1', { cols: 120, rows: 40, owner: 'you' })
      await first
      // Al volver la conexión, otro visor había marcado el tamaño mientras.
      connection.buf(AGENT, ' y más', 2, false, 'e1', { cols: 80, rows: 24, owner: 'other' })
      expect(emit.mock.calls).toEqual([
        [HOST_EVENT.agentSize, { id: 'a1', cols: 80, rows: 24, owner: 'other' }],
        [HOST_EVENT.agentData, { id: 'a1', data: ' y más', seq: 2 }]
      ])
    })

    it('soltar la terminal olvida su tamaño', async () => {
      const { connection, bridge } = setup()
      const first = bridge.getBuffer('agent', 'a1')
      connection.buf(AGENT, 'hola', 1, true, 'e1', { cols: 120, rows: 40, owner: 'you' })
      await first
      bridge.release('agent', 'a1')
      const again = bridge.getBuffer('agent', 'a1')
      connection.buf(AGENT, 'hola', 1, true)
      await expect(again).resolves.toEqual({ data: 'hola', seq: 1, epoch: 'e1' })
    })
  })
})
