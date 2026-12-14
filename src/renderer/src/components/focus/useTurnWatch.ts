import { useEffect } from 'react'
import { hasTurnTimeline } from '@shared/protocol'
import { MAX_TURN_WATCH_IDS, TURN_WATCH_RENEW_MS } from '@shared/turn'
import { useStore } from '@renderer/state/store'
import { useFocusStore } from '@renderer/state/focusStore'
import { machineApi } from '@renderer/lib/api'
import { machineKey, parseMachineKey } from '@renderer/lib/machines'

/** ¿El anfitrión de esa máquina da la línea de tiempo del turno (`agent:turn-watch`, `agent:turn-timeline`)? */
export function turnTimelineOn(machineId: string): boolean {
  return hasTurnTimeline(useStore.getState().machines.find((m) => m.machineId === machineId)?.hostCaps)
}

/**
 * Mientras Foco está visible, alquila `agent:turn` de los agentes que se ven (la ficha y la cola, como mucho
 * `MAX_TURN_WATCH_IDS`), renovando cada `TURN_WATCH_RENEW_MS`; al salir de Foco deja de renovar y la concesión vence
 * sola. Lo que llega va a `focusStore.digests`.
 */
export function useTurnWatch(keys: readonly string[]): void {
  const machineIds = useStore((s) => s.machines.map((m) => m.machineId).join('|'))
  const watched = keys.slice(0, MAX_TURN_WATCH_IDS).join('\n')

  // Un oyente de `agent:turn` por máquina.
  useEffect(() => {
    const offs = machineIds
      .split('|')
      .filter(Boolean)
      .map((machineId) =>
        machineApi(machineId).agents.onTurn(({ agentId, digest }) =>
          useFocusStore.getState().setDigest(machineKey(machineId, agentId), digest)
        )
      )
    return () => {
      for (const off of offs) off()
    }
  }, [machineIds])

  useEffect(() => {
    const byMachine = new Map<string, string[]>()
    for (const key of watched.split('\n').filter(Boolean)) {
      const parts = parseMachineKey(key)
      if (!parts || !turnTimelineOn(parts.machineId)) continue
      const list = byMachine.get(parts.machineId)
      if (list) list.push(parts.id)
      else byMachine.set(parts.machineId, [parts.id])
    }
    if (byMachine.size === 0) return
    const renew = (): void => {
      for (const [machineId, ids] of byMachine) machineApi(machineId).agents.watchTurn(ids).catch(() => undefined)
    }
    renew()
    const timer = setInterval(renew, TURN_WATCH_RENEW_MS)
    return () => clearInterval(timer)
  }, [watched, machineIds])
}
