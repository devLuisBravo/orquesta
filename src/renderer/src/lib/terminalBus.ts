// Terminales de agentes y procesos auxiliares de cualquier máquina. Cada terminal se identifica por la clave de lo
// que pinta (`machineId|id`, ver `machineKey`); un id sin máquina es de la de esta ventana (las terminales de la
// bienvenida y del asistente de cuentas).
import type { AgentBufferSnapshot, AgentDataEvent, TerminalSizeEvent } from '@shared/types'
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

  constructor(private readonly connect: (machineId: string, listener: (event: E) => void) => void) {}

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
    return () => {
      const current = this.listeners.get(key)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.listeners.delete(key)
    }
  }
}

const agentBus = new TerminalBus<AgentDataEvent>((machineId, listener) => {
  machineApi(machineId).agents.onData(listener)
})
const procBus = new TerminalBus<AgentDataEvent>((machineId, listener) => {
  machineApi(machineId).procs.onData(listener)
})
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
  getBuffer(): Promise<AgentBufferSnapshot>
  write(data: string): void
  resize(cols: number, rows: number): void
  /** Devuelve la baja. */
  subscribe(listener: DataListener): () => void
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
  if (kind === 'agent') {
    return {
      kind,
      id: key,
      getBuffer: () => api.agents.getBuffer(id),
      write: (data) => {
        api.agents.write(id, data)
        agentInputListener?.(machineKey(machineId, id), data)
      },
      resize: (cols, rows) => api.agents.resize(id, cols, rows),
      subscribe: (listener) => agentBus.subscribe(machineId, id, listener),
      subscribeSize: (listener) => agentSizeBus.subscribe(machineId, id, listener)
    }
  }
  return {
    kind,
    id: key,
    getBuffer: () => api.procs.getBuffer(id),
    write: (data) => api.procs.write(id, data),
    resize: (cols, rows) => api.procs.resize(id, cols, rows),
    subscribe: (listener) => procBus.subscribe(machineId, id, listener),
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
