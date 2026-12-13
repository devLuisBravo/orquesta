import { memo } from 'react'
import { useStore } from '@renderer/state/store'
import { useAgentsViewStore } from '@renderer/state/agentsViewStore'
import { useNow } from '@renderer/lib/clock'
import { seenState, stateElapsed, waitingDetail } from '@renderer/lib/agentState'
import { cardStatus, hasDraft } from '@renderer/lib/agentsView'
import { accountChipTitle } from '@renderer/lib/account'
import { requestTileStatus, requestTileTitle } from '@renderer/lib/agentRequest'
import { baseName } from '@renderer/lib/format'
import { agentColor, agentColorVar } from '@renderer/lib/agentColors'
import { findAgent, isMachineOffline } from '@renderer/lib/machines'
import { AccountChip } from '../accounts/AccountChip'
import { openAgentTerminal } from './openTerminal'
import { useAgentAccountChip } from './useAgentAccountChip'
import { Tooltip } from '../ui/Tooltip'

/**
 * Tarjeta de un agente en la vista «Agentes»: título (y ✎ si hay borrador), punto y palabra del estado (la del
 * vocabulario único) con su tiempo y, si pide algo, qué pide en breve, y repo (con el chip de la cuenta si hay más
 * de una). Sin avatar. El color del agente es el relleno (`agent-tint`); el estado se ve por el estilo (`agent-tile
 * tone-*`: contorno de color solo en te necesita, error y listo), nunca por la posición. Clic: minimodal; doble clic:
 * su terminal.
 * Memo y selectores estrechos: solo se repinta si cambia su agente, lo suyo de la vista o el reloj.
 */
export const AgentTile = memo(function AgentTile({
  id,
  tabbable
}: {
  /** Clave del agente (`agentKey`). */
  id: string
  /** La del foco del teclado en el campo (tabindex 0; el resto, -1). */
  tabbable: boolean
}): React.JSX.Element | null {
  const agent = useStore((s) => findAgent(s.agents, id))
  // De una máquina sin conexión: su última foto, atenuada.
  const offline = useStore((s) => isMachineOffline(s.machines.find((m) => m.machineId === agent?.machineId)))
  const seenSince = useStore((s) => s.seenDone[id])
  const account = useAgentAccountChip(id)
  const draft = useAgentsViewStore((s) => hasDraft(s.drafts, id))
  const open = useAgentsViewStore((s) => s.openId === id)
  const now = useNow()
  if (!agent) return null

  const { record, runtime } = agent
  const state = seenState(runtime, seenSince)
  const request = runtime.status === 'running' ? (runtime.request ?? null) : null
  const status = cardStatus(state)
  const elapsed = stateElapsed(state, runtime, now)
  // Si pide algo, qué pide («Permiso: Ejecutar npm test») detrás de «Te necesita».
  const asks = request ? requestTileStatus(request) : null
  const detail = request ? requestTileTitle(request) : state === 'waiting' ? waitingDetail(runtime.waiting) : null
  const repo = baseName(record.projectPath)

  return (
    <Tooltip content={'Resumen y respuesta (doble clic: terminal)'}>
      <button
        type="button"
        data-card={id}
        data-agent-id={id}
        tabIndex={tabbable ? 0 : -1}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(e) => {
          // El segundo clic de un doble clic no cierra lo que abrió el primero (el doble clic va a la terminal).
          if (e.detail > 1) return
          useAgentsViewStore.getState().toggle(id)
        }}
        onDoubleClick={() => openAgentTerminal(id)}
        onFocus={() => useAgentsViewStore.getState().select(id)}
        className={`agent-tile agent-tint tone-${status.tone}${open ? ' is-open' : ''}${offline ? ' opacity-55' : ''}`}
        style={{ '--agent': agentColorVar(agentColor(record)) } as React.CSSProperties}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="agent-tile-name">{record.title}</span>
          {draft && (
            <Tooltip content={`Tienes un borrador para ${record.title}`}>
              <span className="shrink-0 text-muted">✎</span>
            </Tooltip>
          )}
          {offline && <span className="ml-auto shrink-0 text-[10px] text-dim">sin conexión</span>}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-[11.5px]">
          <span aria-hidden className={`agent-tile-dot tone-${status.tone}`} />
          <Tooltip content={detail}>
            <span className={`agent-tile-verb tone-${status.tone} min-w-0 truncate`}>
              {status.label}
              {asks && (
                <span className="font-normal text-muted">
                  {' · '}
                  {asks.label}
                  {asks.detail && `: ${asks.detail}`}
                </span>
              )}
            </span>
          </Tooltip>
          {elapsed && <span className="ml-auto shrink-0 text-[11px] text-dim tabular-nums">{elapsed}</span>}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-[11px] text-dim">
          <Tooltip content={record.projectPath}>
            <span className="min-w-0 flex-1 truncate">{repo}</span>
          </Tooltip>
          {account && (
            <Tooltip content={accountChipTitle(account)}>
              <span className="inline-flex min-w-0 shrink-0">
                <AccountChip name={account.name} provider={account.provider} size="xs" />
              </span>
            </Tooltip>
          )}
        </span>
      </button>
    </Tooltip>
  )
})
