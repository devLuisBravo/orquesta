import { useShallow } from 'zustand/react/shallow'
import { useStore } from '@renderer/state/store'
import { lastSessionAgents } from '@renderer/lib/history'
import { agentKey, forAttention, recordKey } from '@renderer/lib/machines'
import { agentBlockedReason } from '@renderer/lib/providers'
import { StateShape } from './focus/StateShape'
import { Banner } from './ui/Banner'
import { Button } from './ui/Button'

/**
 * Al abrir: agentes que seguían vivos cuando se cerró la app (en las máquinas conectadas). Se pueden reanudar
 * todos de una vez.
 */
export function LastSessionBanner(): React.JSX.Element | null {
  const allHistory = useStore((s) => s.history)
  const machines = useStore((s) => s.machines)
  const localMachineId = useStore((s) => s.localMachineId)
  const agentIds = useStore(useShallow((s) => s.agents.map(agentKey)))
  const dismissed = useStore((s) => s.lastSessionDismissed)
  const resuming = useStore((s) => s.resuming.length > 0)
  const resumeAgents = useStore((s) => s.resumeAgents)
  const dismissLastSession = useStore((s) => s.dismissLastSession)

  const sessionIds = new Set(agentIds)
  const history = forAttention(allHistory, machines, localMachineId)
  // Los de un proveedor que esta versión no conoce no se reanudan (siguen en «Dormidos», con el motivo).
  const pending = lastSessionAgents(history).filter(
    (r) => !sessionIds.has(recordKey(r)) && agentBlockedReason(r) === null
  )
  if (dismissed || pending.length === 0) return null
  const n = pending.length

  return (
    <Banner
      icon={<StateShape shape="asleep" size={16} />}
      actions={
        <Button size="sm" variant="primary" disabled={resuming} onClick={() => void resumeAgents(pending.map(recordKey))}>
          {resuming ? 'Reanudando…' : n === 1 ? 'Reanudar' : 'Reanudar todos'}
        </Button>
      }
      onDismiss={dismissLastSession}
    >
      Tienes {n} {n === 1 ? 'agente' : 'agentes'} de la última vez.
    </Banner>
  )
}
