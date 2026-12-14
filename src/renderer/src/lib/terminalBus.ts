// Terminales de agentes y procesos auxiliares de cualquier máquina. Cada terminal se identifica por la clave de lo
// que pinta (`machineId|id`, ver `machineKey`); un id sin máquina es de la de esta ventana (las terminales de la
// bienvenida y del asistente de cuentas).
//
// El main de la ventana solo sigue (y manda) la salida de las terminales que alguien escucha aquí: al irse el último
// que escucha la salida de una, se suelta (`release`); la siguiente vez que alguien la pide (`getBuffer`, con
// `since` para recibir solo lo que falta) se vuelve a seguir. Quien solo escucha sin pedir el buffer (p. ej. esperar
// a que la terminal se calme) hace que se siga al suscribirse (`follow`, por defecto).
import type { AgentBufferSnapshot, AgentDataEvent, BufferSince, TerminalSizeEvent } from '@shared/types'
import { localMachineId, machineApi } from './api'
import { machineKey, parseMachineKey } from './machineKey'

type DataListener = (event: AgentDataEvent) => void
type SizeListener = (event: TerminalSizeEvent) => void

/** La máquina y el id de lo que pinta una terminal. */
function sourceParts(key: string): { machineId: string; id: string } {
  return parseMachineKey(key) ?? { machineId: localMachineId(), id: key }
}

/** Reparte una única suscripción por máquina (`agents.onData`, `procs.onSize`…) por clave. */
class TerminalBus<E extends { id: string }> {
  private readonly listeners = new Map<string, Set<(event: E) => void>>()
  private readonly connected = new Set<string>()

  constructor(
    private readonly connect: (machineId: string, listener: (event: E) => void) => void,
    /** Se fue el último que escuchaba esa clave. */
    private readonly onIdle?: (machineId: string, id: string) => void
  ) {}

  subscribe(machineId: string, id: string, listener: (event: E) => void): () => void {
    if (!this.connected.has(machineId)) {
      this.connected.add(machineId)
      this.connect(machineId, (event) => {
        const set = this.listeners.get(machineKey(machineId, event.id))
        if (!set) return
        for (const l of set) l(event)
      })
    }
    const key = machineKey(machineId, id)
    let set = this.listeners.get(key)
    if (!set) {
      set = new Set()
      this.listeners.set(key, set)
    }
    set.add(listener)
    let done = false
    return () => {
      if (done) return
      done = true
      const current = this.listeners.get(key)
      if (!current) return
      current.delete(listener)
      if (current.size > 0) return
      this.listeners.delete(key)
      this.onIdle?.(machineId, id)
    }
  }
}

/** Terminales que el main de la ventana sigue (según lo que se le ha pedido desde aquí). */
const followed = new Set<string>()

function followKey(kind: TerminalSourceKind, machineId: string, id: string): string {
  return `${kind}:${machineKey(machineId, id)}`
}

/** Nadie escucha ya su salida: el main deja de seguirla (y de mandarla, también por la red si es de otra máquina). */
function release(kind: TerminalSourceKind, machineId: string, id: string): void {
  if (!followed.delete(followKey(kind, machineId, id))) return
  const api = machineApi(machineId)
  if (kind === 'agent') api.agents.release(id)
  else api.procs.release(id)
}

const agentBus = new TerminalBus<AgentDataEvent>(
  (machineId, listener) => {
    machineApi(machineId).agents.onData(listener)
  },
  (machineId, id) => release('agent', machineId, id)
)
const procBus = new TerminalBus<AgentDataEvent>(
  (machineId, listener) => {
    machineApi(machineId).procs.onData(listener)
  },
  (machineId, id) => release('proc', machineId, id)
)
const agentSizeBus = new TerminalBus<TerminalSizeEvent>((machineId, listener) => {
  machineApi(machineId).agents.onSize(listener)
})
const procSizeBus = new TerminalBus<TerminalSizeEvent>((machineId, listener) => {
  machineApi(machineId).procs.onSize(listener)
})

export type TerminalSourceKind = 'agent' | 'proc'

/** De dónde sale y adónde va lo que pinta una terminal: un agente o un proceso auxiliar (`procs`). */
export interface TerminalSource {
  kind: TerminalSourceKind
  /** Clave (`machineId|id`) o, para la máquina de esta ventana, también el id a secas. */
  id: string
  /**
   * Buffer entero y, desde ahí, su salida a quien escuche. Con `since`, si el main la había soltado, solo lo que falta
   * desde ahí (`reset: false`); si no puede (o otra vista la seguía), el entero.
   */
  getBuffer(since?: BufferSince): Promise<AgentBufferSnapshot>
  write(data: string): void
  resize(cols: number, rows: number): void
  /**
   * Devuelve la baja; con la última, el main suelta la terminal. `follow` (por defecto): si el main no la seguía, la
   * sigue ya (pide el buffer y lo descarta). Quien va a pedir el buffer él mismo pasa `follow: false`.
   */
  subscribe(listener: DataListener, options?: { follow?: boolean }): () => void
  /** Tamaño del PTY y quién lo marcó (`agent:size` / `proc:size`). Devuelve la baja. */
  subscribeSize(listener: SizeListener): () => void
}

/** Recibe la clave del agente. */
type AgentInputListener = (agentKey: string, data: string) => void
let agentInputListener: AgentInputListener | null = null

/** Avisa de lo que se escribe en la terminal de un agente (el micrófono lo usa para volver a reposo). */
export function setAgentInputListener(listener: AgentInputListener | null): void {
  agentInputListener = listener
}

export function terminalSource(kind: TerminalSourceKind, key: string): TerminalSource {
  const { machineId, id } = sourceParts(key)
  const api = machineApi(machineId)
  const fkey = followKey(kind, machineId, id)
  const bus = kind === 'agent' ? agentBus : procBus
  const getBuffer = (since?: BufferSince): Promise<AgentBufferSnapshot> => {
    followed.add(fkey)
    const target = kind === 'agent' ? api.agents : api.procs
    return since ? target.getBuffer(id, since) : target.getBuffer(id)
  }
  const subscribe = (listener: DataListener, options?: { follow?: boolean }): (() => void) => {
    const off = bus.subscribe(machineId, id, listener)
    if ((options?.follow ?? true) && !followed.has(fkey)) void getBuffer().catch(() => undefined)
    return off
  }
  if (kind === 'agent') {
    return {
      kind,
      id: key,
      getBuffer,
      write: (data) => {
        api.agents.write(id, data)
        agentInputListener?.(machineKey(machineId, id), data)
      },
      resize: (cols, rows) => api.agents.resize(id, cols, rows),
      subscribe,
      subscribeSize: (listener) => agentSizeBus.subscribe(machineId, id, listener)
    }
  }
  return {
    kind,
    id: key,
    getBuffer,
    write: (data) => api.procs.write(id, data),
    resize: (cols, rows) => api.procs.resize(id, cols, rows),
    subscribe,
    subscribeSize: (listener) => procSizeBus.subscribe(machineId, id, listener)
  }
}

/** Último tamaño de una terminal de agente visible; se usa como tamaño inicial del PTY al lanzar. */
let lastSize: { cols: number; rows: number } | null = null

export function setLastTerminalSize(cols: number, rows: number): void {
  lastSize = { cols, rows }
}

export function getLastTerminalSize(): { cols: number; rows: number } | null {
  return lastSize
}
