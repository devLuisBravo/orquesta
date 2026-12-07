// Mini-log de los servidores: una sola suscripción global a `procs.onData` y un búfer de líneas por servidor.
import { useEffect } from 'react'
import { create } from 'zustand'
import type { ProcDataEvent } from '@shared/types'
import { getApi } from './api'
import { appendLog, EMPTY_TAIL, visibleLines, type LogTail } from './logTail'

interface Tracked {
  /** `seq` del buffer inicial; null mientras llega (los eventos esperan en `queue`). */
  seq: number | null
  queue: ProcDataEvent[]
}

const useTails = create<Record<string, LogTail>>(() => ({}))
const tracked = new Map<string, Tracked>()
let connected = false

function apply(id: string, data: string): void {
  useTails.setState((tails) => ({ [id]: appendLog(tails[id] ?? EMPTY_TAIL, data) }))
}

function onData(event: ProcDataEvent): void {
  const entry = tracked.get(event.id)
  if (!entry) return
  if (entry.seq === null) {
    entry.queue.push(event)
    return
  }
  if (event.reset) {
    // El buffer entero (servidor reiniciado o anfitrión nuevo): sustituye las líneas.
    entry.seq = event.seq
    useTails.setState({ [event.id]: appendLog(EMPTY_TAIL, event.data) })
    return
  }
  if (event.seq <= entry.seq) return
  entry.seq = event.seq
  apply(event.id, event.data)
}

/** Empieza a guardar las últimas líneas de un servidor (una vez por id): buffer inicial y luego eventos. */
function track(id: string): void {
  if (tracked.has(id)) return
  if (!connected) {
    connected = true
    getApi().procs.onData(onData)
  }
  const entry: Tracked = { seq: null, queue: [] }
  tracked.set(id, entry)
  getApi()
    .procs.getBuffer(id)
    .then((snapshot) => {
      useTails.setState({ [id]: appendLog(EMPTY_TAIL, snapshot.data) })
      entry.seq = snapshot.seq
    })
    .catch(() => {
      // Sin buffer (p. ej. aún no ha arrancado): solo lo que llegue a partir de ahora.
      entry.seq = -1
    })
    .finally(() => {
      const queued = entry.queue
      entry.queue = []
      // Un buffer entero (`reset`) más viejo que el inicial ya está dentro de él.
      const seq = entry.seq ?? -1
      for (const event of queued) if (!event.reset || event.seq >= seq) onData(event)
    })
}

/** Últimas líneas de la salida del servidor. Con `enabled`, empieza a seguirlo si aún no lo hacía. */
export function useServerLogTail(serverId: string, enabled: boolean): string[] {
  useEffect(() => {
    if (enabled) track(serverId)
  }, [serverId, enabled])
  const tail = useTails((tails) => tails[serverId])
  return tail ? visibleLines(tail) : []
}
