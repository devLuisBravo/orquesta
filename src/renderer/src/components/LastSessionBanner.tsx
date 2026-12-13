import { useShallow } from 'zustand/react/shallow'
import { useStore } from '@renderer/state/store'
import { lastSessionAgents } from '@renderer/lib/history'
import { agentKey, forAttention, recordKey } from '@renderer/lib/machines'
import { agentBlockedReason } from '@renderer/lib/providers'
import { CloseIcon } from './icons'
import { Tooltip } from './ui/Tooltip'

const bannerButton = 'rounded border border-accent/40 px-2 py-0.5 hover:bg-accent/15 disabled:opacity-50'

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
    <div className="flex shrink-0 items-center gap-3 border-b border-accent/30 bg-accent/10 px-4 py-2 text-accent">
      <span className="min-w-0 flex-1 truncate">
        Tienes {n} {n === 1 ? 'agente' : 'agentes'} de la última vez.
      </span>
      <button
        type="button"
        className={bannerButton}
        disabled={resuming}
        onClick={() => void resumeAgents(pending.map(recordKey))}
      >
        {resuming ? 'Reanudando…' : n === 1 ? 'Reanudar' : 'Reanudar todos'}
      </button>
      <Tooltip content="Cerrar aviso" side="left">
        <button
          type="button"
          onClick={dismissLastSession}
          className="rounded p-0.5 hover:bg-accent/20"
          aria-label="Cerrar aviso"
        >
          <CloseIcon className="size-3" />
        </button>
      </Tooltip>
    </div>
  )
}
