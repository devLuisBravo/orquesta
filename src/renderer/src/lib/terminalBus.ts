import type { AgentDataEvent } from '@shared/types'
import { getApi } from './api'

type DataListener = (event: AgentDataEvent) => void

const listeners = new Map<string, Set<DataListener>>()
let subscribed = false

/** Una sola suscripción global a `agents.onData`, repartida por id de agente. */
function ensureSubscribed(): void {
  if (subscribed) return
  subscribed = true
  getApi().agents.onData((event) => {
    const set = listeners.get(event.id)
    if (!set) return
    for (const listener of set) listener(event)
  })
}

export function subscribeAgentData(agentId: string, listener: DataListener): () => void {
  ensureSubscribed()
  let set = listeners.get(agentId)
  if (!set) {
    set = new Set()
    listeners.set(agentId, set)
  }
  set.add(listener)
  return () => {
    const current = listeners.get(agentId)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) listeners.delete(agentId)
  }
}

/** Último tamaño del terminal visible; se usa como tamaño inicial del PTY al lanzar. */
let lastSize: { cols: number; rows: number } | null = null

export function setLastTerminalSize(cols: number, rows: number): void {
  lastSize = { cols, rows }
}

export function getLastTerminalSize(): { cols: number; rows: number } | null {
  return lastSize
}
