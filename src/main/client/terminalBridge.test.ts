import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT } from '@shared/ipc'
import type { BufferMessage, StreamRef } from '@shared/protocol'
import type { MachineStatus } from './machineConnection'
import { TERMINAL_OFFLINE_MESSAGE, TERMINAL_TIMEOUT_MESSAGE, TerminalBridge } from './terminalBridge'
import type { TerminalConnection } from './terminalBridge'

/** Conexión falsa: apunta las suscripciones y deja mandar `buf` y cambios de estado. */
class FakeConnection implements TerminalConnection {
  status: MachineStatus = 'online'
  readonly subscribed: StreamRef[] = []
  readonly unsubscribed: StreamRef[] = []
  private bufferListener: ((buf: BufferMessage) => void) | null = null
  private statusListener: ((status: MachineStatus) => void) | null = null

  subscribe(stream: StreamRef): void {
    this.subscribed.push({ kind: stream.kind, id: stream.id })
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

  onStatus(listener: (status: MachineStatus) => void): () => void {
    this.statusListener = listener
    return () => {
      this.statusListener = null
    }
  }

  buf(stream: StreamRef, data: string, seq: number, reset: boolean, epoch = 'e1'): void {
    this.bufferListener?.({ t: 'buf', kind: stream.kind, id: stream.id, data, seq, epoch, reset })
  }

  setStatus(status: MachineStatus): void {
    this.status = status
    this.statusListener?.(status)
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
    await expect(buffer).resolves.toEqual({ data: 'hola', seq: 7 })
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
      { data: 'log', seq: 3 },
      { data: 'log', seq: 3 }
    ])
    // Otro más tarde vuelve a pedir el buffer entero.
    const c = bridge.getBuffer('proc', 'srv')
    expect(connection.subscribed).toEqual([PROC, PROC])
    connection.buf(PROC, 'log y más', 5, true)
    await expect(c).resolves.toEqual({ data: 'log y más', seq: 5 })
  })

  it('un buf sin reset mientras se espera es salida normal: no resuelve lo pedido', async () => {
    const { connection, emit, bridge } = setup()
    const buffer = bridge.getBuffer('agent', 'a1')
    connection.buf(AGENT, 'continuación', 4, false)
    expect(emit).toHaveBeenCalledWith(HOST_EVENT.agentData, { id: 'a1', data: 'continuación', seq: 4 })
    connection.buf(AGENT, 'todo', 4, true)
    await expect(buffer).resolves.toEqual({ data: 'todo', seq: 4 })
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
      await expect(buffer).resolves.toEqual({ data: 'hola', seq: 2 })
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
})
