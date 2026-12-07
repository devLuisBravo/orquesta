// Mini-log de los servidores: una suscripción a `procs.onData` por máquina y un búfer de líneas por servidor
// (por su clave, `serverKey`).
import { useEffect } from 'react'
import { create } from 'zustand'
import type { ProcDataEvent } from '@shared/types'
import { machineApi } from './api'
import { appendLog, EMPTY_TAIL, visibleLines, type LogTail } from './logTail'
import { machineKey, parseMachineKey } from './machineKey'

interface Tracked {
  /** `seq` del buffer inicial; null mientras llega (los eventos esperan en `queue`). */
  seq: number | null
  queue: ProcDataEvent[]
}

const useTails = create<Record<string, LogTail>>(() => ({}))
const tracked = new Map<string, Tracked>()
/** Máquinas cuya salida de procesos ya se sigue. */
const connected = new Set<string>()

function apply(id: string, data: string): void {
  useTails.setState((tails) => ({ [id]: appendLog(tails[id] ?? EMPTY_TAIL, data) }))
}

function onData(key: string, event: ProcDataEvent): void {
  const entry = tracked.get(key)
  if (!entry) return
  if (entry.seq === null) {
    entry.queue.push(event)
    return
  }
  if (event.reset) {
    // El buffer entero (servidor reiniciado o anfitrión nuevo): sustituye las líneas.
    entry.seq = event.seq
    useTails.setState({ [key]: appendLog(EMPTY_TAIL, event.data) })
    return
  }
  if (event.seq <= entry.seq) return
  entry.seq = event.seq
  apply(key, event.data)
}

/** Empieza a guardar las últimas líneas de un servidor (una vez por clave): buffer inicial y luego eventos. */
function track(key: string): void {
  if (tracked.has(key)) return
  const parts = parseMachineKey(key)
  if (!parts) return
  const { machineId, id } = parts
  const api = machineApi(machineId)
  if (!connected.has(machineId)) {
    connected.add(machineId)
    api.procs.onData((event) => onData(machineKey(machineId, event.id), event))
  }
  const entry: Tracked = { seq: null, queue: [] }
  tracked.set(key, entry)
  api.procs
    .getBuffer(id)
    .then((snapshot) => {
      useTails.setState({ [key]: appendLog(EMPTY_TAIL, snapshot.data) })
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
      for (const event of queued) if (!event.reset || event.seq >= seq) onData(key, event)
    })
}

/** Últimas líneas de la salida del servidor (por su clave). Con `enabled`, empieza a seguirlo si aún no lo hacía. */
export function useServerLogTail(serverKey: string, enabled: boolean): string[] {
  useEffect(() => {
    if (enabled) track(serverKey)
  }, [serverKey, enabled])
  const tail = useTails((tails) => tails[serverKey])
  return tail ? visibleLines(tail) : []
}
