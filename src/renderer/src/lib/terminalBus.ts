import type { AgentBufferSnapshot, AgentDataEvent } from '@shared/types'
import { getApi } from './api'

type DataListener = (event: AgentDataEvent) => void

/** Reparte una única suscripción global (`agents.onData` o `procs.onData`) por id. */
class DataBus {
  private readonly listeners = new Map<string, Set<DataListener>>()
  private subscribed = false

  constructor(private readonly connect: (listener: DataListener) => void) {}

  subscribe(id: string, listener: DataListener): () => void {
    if (!this.subscribed) {
      this.subscribed = true
      this.connect((event) => {
        const set = this.listeners.get(event.id)
        if (!set) return
        for (const l of set) l(event)
      })
    }
    let set = this.listeners.get(id)
    if (!set) {
      set = new Set()
      this.listeners.set(id, set)
    }
    set.add(listener)
    return () => {
      const current = this.listeners.get(id)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.listeners.delete(id)
    }
  }
}

const agentBus = new DataBus((listener) => {
  getApi().agents.onData(listener)
})
const procBus = new DataBus((listener) => {
  getApi().procs.onData(listener)
})

export type TerminalSourceKind = 'agent' | 'proc'

/** De dónde sale y adónde va lo que pinta una terminal: un agente o un proceso auxiliar (`procs`). */
export interface TerminalSource {
  kind: TerminalSourceKind
  id: string
  getBuffer(): Promise<AgentBufferSnapshot>
  write(data: string): void
  resize(cols: number, rows: number): void
  /** Devuelve la baja. */
  subscribe(listener: DataListener): () => void
}

type AgentInputListener = (agentId: string, data: string) => void
let agentInputListener: AgentInputListener | null = null

/** Avisa de lo que se escribe en la terminal de un agente (el micrófono lo usa para volver a reposo). */
export function setAgentInputListener(listener: AgentInputListener | null): void {
  agentInputListener = listener
}

export function terminalSource(kind: TerminalSourceKind, id: string): TerminalSource {
  const api = getApi()
  if (kind === 'agent') {
    return {
      kind,
      id,
      getBuffer: () => api.agents.getBuffer(id),
      write: (data) => {
        api.agents.write(id, data)
        agentInputListener?.(id, data)
      },
      resize: (cols, rows) => api.agents.resize(id, cols, rows),
      subscribe: (listener) => agentBus.subscribe(id, listener)
    }
  }
  return {
    kind,
    id,
    getBuffer: () => api.procs.getBuffer(id),
    write: (data) => api.procs.write(id, data),
    resize: (cols, rows) => api.procs.resize(id, cols, rows),
    subscribe: (listener) => procBus.subscribe(id, listener)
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
