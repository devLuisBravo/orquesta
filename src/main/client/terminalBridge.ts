// Terminales de la ventana sobre las suscripciones del protocolo de máquinas. El renderer sigue como siempre: pide el
// buffer (`agent:buffer` / `proc:buffer`) antes de pintar y después escucha `agent:data` / `proc:data`. Pero el
// anfitrión aparte solo manda la salida de los streams suscritos, así que aquí:
//
// - `getBuffer(kind, id)` → `subscribe({ kind, id })` completo (sin `afterSeq`) y espera al `buf` de ese stream, que
//   llega con el buffer entero y `reset`. Varios a la vez del mismo id se resuelven con el mismo `buf`. Sin conexión,
//   falla enseguida (el renderer sigue sin buffer).
// - La suscripción se mantiene: sus `ev` de datos los reenvía `index.ts` a la ventana tal cual.
// - Un `buf` que nadie pidió (tras un `resync`, p. ej. un agente reanudado con el mismo id o un servidor
//   reiniciado): con `reset`, va a la ventana como `agent:data`/`proc:data` con `reset: true` y el buffer entero
//   (el renderer limpia la terminal); sin `reset` y con datos, como un evento normal con el `seq` del `buf`.
// - Al caerse la conexión, lo pendiente falla. En la de esta ventana se olvidan todas las suscripciones: al volver,
//   `index.ts` recarga el renderer, que vuelve a pedir lo que pinta. En una remota (`keepOnDisconnect`) se quedan:
//   la conexión se vuelve a suscribir sola desde el último `seq` visto (`afterSeq` y `epoch`) y lo que faltó llega
//   como salida normal, sin tocar lo que ya se ve. Una que se pide sin conexión también se queda: al volver llega
//   el buffer entero (con `reset`).
// - Un `buf` con `reset` de un stream que ese anfitrión ya no tiene (vacío y sin `epoch`: se reinició y el agente
//   no sigue) no va a la ventana: la terminal se queda con lo último que pintó.
// - `release` deja de seguir un stream (agente quitado de la sesión o servidor borrado). Sin evento del anfitrión
//   para «agente quitado», el resto se queda suscrito mientras viva la ventana: un stream de un agente terminado no
//   manda nada, y hasta ahora la ventana ya recibía la salida de todos los agentes.
//
// No usa Electron.

import { HOST_EVENT } from '@shared/ipc'
import type { HostEventContract } from '@shared/ipc'
import { streamKey } from '@shared/protocol'
import type { BufferMessage, StreamKind, StreamRef } from '@shared/protocol'
import type { AgentBufferSnapshot } from '@shared/types'
import type { MachineConnection, MachineStatus } from './machineConnection'

export const TERMINAL_BUFFER_TIMEOUT_MS = 15_000
export const TERMINAL_OFFLINE_MESSAGE = 'Sin conexión con el anfitrión de este equipo.'
export const TERMINAL_TIMEOUT_MESSAGE = 'El anfitrión no mandó la salida de la terminal a tiempo.'

/** Lo que el puente usa de la conexión con el anfitrión. */
export type TerminalConnection = Pick<MachineConnection, 'subscribe' | 'unsubscribe' | 'onBuffer' | 'onStatus' | 'status'>

type DataChannel = typeof HOST_EVENT.agentData | typeof HOST_EVENT.procData

export interface TerminalBridgeOptions {
  connection: TerminalConnection
  /** A la ventana: un `buf` que nadie pidió, como evento de datos. */
  emit(channel: DataChannel, payload: HostEventContract[DataChannel]): void
  timeoutMs?: number
  /** Mantener las suscripciones si se cae la conexión (una remota: la ventana no se recarga al volver). */
  keepOnDisconnect?: boolean
}

interface Pending {
  waiters: { resolve(snapshot: AgentBufferSnapshot): void; reject(error: Error): void }[]
  timer: NodeJS.Timeout
}

const DATA_CHANNEL: Record<StreamKind, DataChannel> = {
  agent: HOST_EVENT.agentData,
  proc: HOST_EVENT.procData
}

export class TerminalBridge {
  private readonly pending = new Map<string, Pending>()
  private readonly subscribed = new Map<string, StreamRef>()
  private readonly timeoutMs: number
  private readonly disposers: (() => void)[]

  constructor(private readonly options: TerminalBridgeOptions) {
    this.timeoutMs = options.timeoutMs ?? TERMINAL_BUFFER_TIMEOUT_MS
    this.disposers = [
      options.connection.onBuffer((buf) => this.onBuffer(buf)),
      options.connection.onStatus((status) => this.onStatus(status))
    ]
  }

  /** Buffer entero de esa terminal; desde ahí, su salida llega como eventos. */
  getBuffer(kind: StreamKind, id: string): Promise<AgentBufferSnapshot> {
    const { connection, keepOnDisconnect = false } = this.options
    const stream: StreamRef = { kind, id }
    const key = streamKey(stream)
    if (connection.status !== 'online') {
      if (!keepOnDisconnect) return Promise.reject(new Error(TERMINAL_OFFLINE_MESSAGE))
      // Remota sin conexión: se sigue igual (al volver llega el buffer entero como salida) y, si se está
      // conectando, se espera a su `buf`.
      if (connection.status !== 'connecting') {
        this.follow(key, stream)
        return Promise.reject(new Error(TERMINAL_OFFLINE_MESSAGE))
      }
    }
    return new Promise<AgentBufferSnapshot>((resolve, reject) => {
      const existing = this.pending.get(key)
      if (existing) {
        existing.waiters.push({ resolve, reject })
        return
      }
      const timer = setTimeout(() => this.fail(key, new Error(TERMINAL_TIMEOUT_MESSAGE)), this.timeoutMs)
      this.pending.set(key, { waiters: [{ resolve, reject }], timer })
      this.follow(key, stream)
    })
  }

  /** Suscripción entera (sin `afterSeq`): el anfitrión contesta con el buffer entero y `reset`. */
  private follow(key: string, stream: StreamRef): void {
    this.subscribed.set(key, stream)
    this.options.connection.subscribe(stream)
  }

  /** Deja de seguir esa terminal (agente quitado de la sesión, servidor borrado). */
  release(kind: StreamKind, id: string): void {
    const stream: StreamRef = { kind, id }
    const key = streamKey(stream)
    this.fail(key, new Error(TERMINAL_OFFLINE_MESSAGE))
    if (!this.subscribed.delete(key)) return
    this.options.connection.unsubscribe(stream)
  }

  /** Streams que sigue ahora (para pruebas y diagnóstico). */
  get streams(): StreamRef[] {
    return [...this.subscribed.values()]
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose()
    this.dropAll()
  }

  private onBuffer(buf: BufferMessage): void {
    const key = streamKey(buf)
    const pending = this.pending.get(key)
    // Lo que se pidió es siempre un buffer entero (`sub` sin `afterSeq`): un `buf` sin `reset` que llegue mientras
    // es la respuesta a una suscripción anterior y se trata como salida normal.
    if (pending && buf.reset) {
      clearTimeout(pending.timer)
      this.pending.delete(key)
      const snapshot: AgentBufferSnapshot = { data: buf.data, seq: buf.seq }
      for (const waiter of pending.waiters) waiter.resolve(snapshot)
      return
    }
    if (!this.subscribed.has(key)) return
    const channel = DATA_CHANNEL[buf.kind]
    // Ese anfitrión ya no tiene el stream (se reinició y el agente no sigue): se queda lo último que se pintó.
    if (buf.reset && buf.epoch === '' && buf.data === '') return
    if (buf.reset) {
      this.options.emit(channel, { id: buf.id, data: buf.data, seq: buf.seq, reset: true })
      return
    }
    if (buf.data !== '') this.options.emit(channel, { id: buf.id, data: buf.data, seq: buf.seq })
  }

  private onStatus(status: MachineStatus): void {
    if (status === 'online' || status === 'connecting') return
    if (!this.options.keepOnDisconnect) {
      this.dropAll()
      return
    }
    // Remota: la conexión se vuelve a suscribir sola al volver, desde el último `seq` visto.
    for (const key of [...this.pending.keys()]) this.fail(key, new Error(TERMINAL_OFFLINE_MESSAGE))
  }

  /** Sin conexión: lo pendiente falla y se olvidan las suscripciones (el renderer volverá a pedirlas). */
  private dropAll(): void {
    for (const key of [...this.pending.keys()]) this.fail(key, new Error(TERMINAL_OFFLINE_MESSAGE))
    const streams = [...this.subscribed.values()]
    this.subscribed.clear()
    for (const stream of streams) this.options.connection.unsubscribe(stream)
  }

  private fail(key: string, error: Error): void {
    const pending = this.pending.get(key)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(key)
    for (const waiter of pending.waiters) waiter.reject(error)
  }
}
