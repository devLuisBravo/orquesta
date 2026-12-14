// Terminales de la ventana sobre las suscripciones del protocolo de máquinas. El renderer sigue como siempre: pide el
// buffer (`agent:buffer` / `proc:buffer`) antes de pintar y después escucha `agent:data` / `proc:data`. Pero el
// anfitrión aparte solo manda la salida de los streams suscritos, así que aquí:
//
// - `getBuffer(kind, id)` → `subscribe({ kind, id })` completo (sin `afterSeq`) y espera al `buf` de ese stream, que
//   llega con el buffer entero y `reset`. Varios a la vez del mismo id se resuelven con el mismo `buf`. Sin conexión,
//   falla enseguida (el renderer sigue sin buffer).
// - Otra petición de un stream que ya se sigue (otra vista de la misma terminal) no vuelve a suscribirse: el anfitrión
//   meterá en el `buf` nuevo lo pendiente del PTY y esa salida no llegaría a las vistas que ya la pintan. Se pide la
//   foto con `agent:buffer` / `proc:buffer`: el anfitrión emite antes lo pendiente como evento (a todas las vistas)
//   y después contesta. Si la remota se está conectando, se espera a que conecte.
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
// - Tamaño del PTY de cada terminal seguida: el último que llegó (en el `size` de un `buf` o en `agent:size` /
//   `proc:size`, que el router ya reenvía a la ventana) va con cada foto (`size` de `AgentBufferSnapshot`). Con un
//   `buf` que nadie pidió, primero va a la ventana su tamaño (como evento de tamaño) y después su salida: así la
//   terminal se pone en ese tamaño antes de pintarla.
// - `release` deja de seguir un stream: agente quitado de la sesión, servidor borrado o, sobre todo, una terminal que
//   la ventana deja de pintar (oculta o desmontada, `agent:release` / `proc:release`). Al volver a verla, la ventana
//   pide `getBuffer(kind, id, { afterSeq, epoch })`: se suscribe desde ese `seq` y el anfitrión manda solo lo que falta
//   (`reset: false`) o, si ya no lo tiene o el `epoch` cambió, el buffer entero (`reset: true`).
// - Cada foto lleva el `epoch` de su buffer (el del último `buf` de ese stream), para poder reengancharse después.
//
// No usa Electron.

import { HOST_EVENT, HOST_INVOKE } from '@shared/ipc'
import type { HostEventContract, IpcResult } from '@shared/ipc'
import { streamKey, terminalSizeOf } from '@shared/protocol'
import type { BufferMessage, StreamKind, StreamRef } from '@shared/protocol'
import type { AgentBufferSnapshot, BufferSince, TerminalSize } from '@shared/types'
import type { MachineConnection, MachineStatus } from './machineConnection'

export const TERMINAL_BUFFER_TIMEOUT_MS = 15_000
export const TERMINAL_OFFLINE_MESSAGE = 'Sin conexión con el anfitrión de este equipo.'
export const TERMINAL_TIMEOUT_MESSAGE = 'El anfitrión no mandó la salida de la terminal a tiempo.'

/** Lo que el puente usa de la conexión con el anfitrión. */
export type TerminalConnection = Pick<
  MachineConnection,
  'subscribe' | 'unsubscribe' | 'onBuffer' | 'onEvent' | 'onStatus' | 'status'
> & {
  invoke(channel: string, args: readonly unknown[]): Promise<IpcResult<unknown>>
}

/** Lo que el puente manda a la ventana por su cuenta: salida y tamaño de terminales. */
export type TerminalChannel =
  | typeof HOST_EVENT.agentData
  | typeof HOST_EVENT.procData
  | typeof HOST_EVENT.agentSize
  | typeof HOST_EVENT.procSize

export interface TerminalBridgeOptions {
  connection: TerminalConnection
  /** A la ventana: un `buf` que nadie pidió, como evento de tamaño (si lo trae) y de datos. */
  emit(channel: TerminalChannel, payload: HostEventContract[TerminalChannel]): void
  timeoutMs?: number
  /** Mantener las suscripciones si se cae la conexión (una remota: la ventana no se recarga al volver). */
  keepOnDisconnect?: boolean
}

interface Pending {
  waiters: { resolve(snapshot: AgentBufferSnapshot): void; reject(error: Error): void }[]
  timer: NodeJS.Timeout
  /** Se pidió desde un `seq` (`afterSeq`): vale también un `buf` sin `reset` (lo que faltaba). */
  delta: boolean
}

const DATA_CHANNEL: Record<StreamKind, TerminalChannel> = {
  agent: HOST_EVENT.agentData,
  proc: HOST_EVENT.procData
}

const SIZE_CHANNEL: Record<StreamKind, TerminalChannel> = {
  agent: HOST_EVENT.agentSize,
  proc: HOST_EVENT.procSize
}

const SIZE_EVENT_KIND: Partial<Record<string, StreamKind>> = {
  [HOST_EVENT.agentSize]: 'agent',
  [HOST_EVENT.procSize]: 'proc'
}

const BUFFER_CHANNEL: Record<StreamKind, string> = {
  agent: HOST_INVOKE.agentBuffer,
  proc: HOST_INVOKE.procBuffer
}

export class TerminalBridge {
  private readonly pending = new Map<string, Pending>()
  private readonly subscribed = new Map<string, StreamRef>()
  /** Último tamaño conocido del PTY de cada terminal seguida. */
  private readonly sizes = new Map<string, TerminalSize>()
  /** `epoch` del último `buf` de cada terminal seguida (va en sus fotos). */
  private readonly epochs = new Map<string, string>()
  private readonly timeoutMs: number
  private readonly disposers: (() => void)[]
  /** Peticiones de streams ya seguidos que esperan a que la remota conecte (se cancelan al soltar el puente). */
  private readonly waitingOnline = new Set<(error: Error) => void>()

  constructor(private readonly options: TerminalBridgeOptions) {
    this.timeoutMs = options.timeoutMs ?? TERMINAL_BUFFER_TIMEOUT_MS
    this.disposers = [
      options.connection.onBuffer((buf) => this.onBuffer(buf)),
      options.connection.onEvent((channel, payload) => this.onEvent(channel, payload)),
      options.connection.onStatus((status) => this.onStatus(status))
    ]
  }

  /**
   * Buffer entero de esa terminal; desde ahí, su salida llega como eventos. Con `since` (una terminal que ya pintó
   * hasta ese `seq` y se soltó), si no se sigue: solo lo que falta (`reset: false`) o, si no puede ser, el entero.
   */
  getBuffer(kind: StreamKind, id: string, since?: BufferSince): Promise<AgentBufferSnapshot> {
    const { connection, keepOnDisconnect = false } = this.options
    const stream: StreamRef = { kind, id }
    const key = streamKey(stream)
    // Ya se sigue (y no hay un `buf` entero en camino): la foto sin volver a suscribirse.
    if (this.subscribed.has(key) && !this.pending.has(key)) {
      if (connection.status === 'online') return this.snapshot(kind, id)
      if (keepOnDisconnect && connection.status === 'connecting') return this.whenOnline().then(() => this.snapshot(kind, id))
    }
    if (connection.status !== 'online') {
      if (!keepOnDisconnect) return Promise.reject(new Error(TERMINAL_OFFLINE_MESSAGE))
      // Remota sin conexión: se sigue igual (al volver llega el buffer entero como salida) y, si se está
      // conectando, se espera a su `buf`.
      if (connection.status !== 'connecting') {
        this.follow(key, stream, since)
        return Promise.reject(new Error(TERMINAL_OFFLINE_MESSAGE))
      }
    }
    return new Promise<AgentBufferSnapshot>((resolve, reject) => {
      const existing = this.pending.get(key)
      if (existing) {
        existing.waiters.push({ resolve, reject })
        return
      }
      // Desde un `seq` solo si nadie más lo sigue: si ya se sigue, la foto entera (arriba).
      const delta = since !== undefined && !this.subscribed.has(key)
      const timer = setTimeout(() => this.fail(key, new Error(TERMINAL_TIMEOUT_MESSAGE)), this.timeoutMs)
      this.pending.set(key, { waiters: [{ resolve, reject }], timer, delta })
      this.follow(key, stream, delta ? since : undefined)
    })
  }

  /**
   * Buffer entero de un stream que ya se sigue, por `agent:buffer` / `proc:buffer`. El anfitrión vacía antes lo
   * pendiente del PTY como evento de datos (llega a la ventana como siempre) y la foto ya lo lleva dentro.
   */
  private async snapshot(kind: StreamKind, id: string): Promise<AgentBufferSnapshot> {
    const result = await this.options.connection.invoke(BUFFER_CHANNEL[kind], [id])
    if (!result.ok) throw new Error(result.error)
    const value = result.value as Partial<AgentBufferSnapshot> | null
    if (!value || typeof value.data !== 'string' || typeof value.seq !== 'number') {
      throw new Error(TERMINAL_TIMEOUT_MESSAGE)
    }
    return this.withSize(streamKey({ kind, id }), { data: value.data, seq: value.seq })
  }

  /** La foto con el último tamaño conocido de esa terminal y el `epoch` de su buffer, si se saben. */
  private withSize(key: string, snapshot: AgentBufferSnapshot): AgentBufferSnapshot {
    const size = this.sizes.get(key)
    const epoch = this.epochs.get(key)
    return { ...snapshot, ...(epoch ? { epoch } : {}), ...(size ? { size: { ...size } } : {}) }
  }

  /** Espera a que la conexión (conectando) quede en línea; falla si se cae, no llega a tiempo o se suelta el puente. */
  private whenOnline(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const done = (error: Error | null): void => {
        clearTimeout(timer)
        off()
        this.waitingOnline.delete(cancel)
        if (error) reject(error)
        else resolve()
      }
      const cancel = (error: Error): void => done(error)
      const timer = setTimeout(() => done(new Error(TERMINAL_TIMEOUT_MESSAGE)), this.timeoutMs)
      const off = this.options.connection.onStatus((status) => {
        if (status === 'connecting') return
        done(status === 'online' ? null : new Error(TERMINAL_OFFLINE_MESSAGE))
      })
      this.waitingOnline.add(cancel)
    })
  }

  /**
   * Suscripción entera (sin `afterSeq`): el anfitrión contesta con el buffer entero y `reset`. Con `since`, desde ese
   * `seq`: contesta con lo que falta o, si no puede, con el entero.
   */
  private follow(key: string, stream: StreamRef, since?: BufferSince): void {
    this.subscribed.set(key, stream)
    if (since) this.options.connection.subscribe(stream, since.afterSeq, since.epoch)
    else this.options.connection.subscribe(stream)
  }

  /** Deja de seguir esa terminal (agente quitado de la sesión, servidor borrado, terminal que ya no se pinta). */
  release(kind: StreamKind, id: string): void {
    const stream: StreamRef = { kind, id }
    const key = streamKey(stream)
    this.fail(key, new Error(TERMINAL_OFFLINE_MESSAGE))
    this.sizes.delete(key)
    this.epochs.delete(key)
    if (!this.subscribed.delete(key)) return
    this.options.connection.unsubscribe(stream)
  }

  /** Streams que sigue ahora (para pruebas y diagnóstico). */
  get streams(): StreamRef[] {
    return [...this.subscribed.values()]
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose()
    for (const cancel of [...this.waitingOnline]) cancel(new Error(TERMINAL_OFFLINE_MESSAGE))
    this.dropAll()
  }

  private onBuffer(buf: BufferMessage): void {
    const key = streamKey(buf)
    const size = buf.size ? terminalSizeOf(buf.size) : null
    if (size) this.sizes.set(key, size)
    const pending = this.pending.get(key)
    if ((pending || this.subscribed.has(key)) && buf.epoch !== '') this.epochs.set(key, buf.epoch)
    // Lo que se pidió sin `afterSeq` es un buffer entero: un `buf` sin `reset` que llegue mientras es la respuesta a
    // una suscripción anterior y se trata como salida normal. Desde un `seq`, vale también lo que falta.
    if (pending && (buf.reset || pending.delta)) {
      clearTimeout(pending.timer)
      this.pending.delete(key)
      const snapshot = this.withSize(key, { data: buf.data, seq: buf.seq })
      // Ese anfitrión ya no tiene el stream: nada que añadir, y la terminal se queda con lo que pintó.
      if (pending.delta) snapshot.reset = buf.reset && !(buf.epoch === '' && buf.data === '')
      for (const waiter of pending.waiters) waiter.resolve(snapshot)
      return
    }
    if (!this.subscribed.has(key)) return
    const channel = DATA_CHANNEL[buf.kind]
    // Ese anfitrión ya no tiene el stream (se reinició y el agente no sigue): se queda lo último que se pintó.
    if (buf.reset && buf.epoch === '' && buf.data === '') return
    // Primero el tamaño (al volver puede haberlo marcado otro visor), para pintar la salida ya con él.
    if (size) this.options.emit(SIZE_CHANNEL[buf.kind], { id: buf.id, ...size })
    if (buf.reset) {
      this.options.emit(channel, { id: buf.id, data: buf.data, seq: buf.seq, reset: true })
      return
    }
    if (buf.data !== '') this.options.emit(channel, { id: buf.id, data: buf.data, seq: buf.seq })
  }

  /** Un `agent:size` / `proc:size` (el router ya lo reenvía a la ventana): se guarda para las fotos siguientes. */
  private onEvent(channel: string, payload: unknown): void {
    const kind = SIZE_EVENT_KIND[channel]
    if (!kind || typeof payload !== 'object' || payload === null) return
    const id = (payload as { id?: unknown }).id
    const size = terminalSizeOf(payload)
    if (typeof id !== 'string' || !size) return
    const key = streamKey({ kind, id })
    if (this.subscribed.has(key)) this.sizes.set(key, size)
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
    this.sizes.clear()
    this.epochs.clear()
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
