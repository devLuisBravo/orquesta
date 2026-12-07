import { memo } from 'react'
import { useStore } from '@renderer/state/store'
import { useAgentsViewStore } from '@renderer/state/agentsViewStore'
import { useNow } from '@renderer/lib/clock'
import { seenState, stateElapsed, waitingDetail } from '@renderer/lib/agentState'
import { cardStatus, hasDraft } from '@renderer/lib/agentsView'
import { accountChipTitle } from '@renderer/lib/account'
import { requestTileStatus, requestTileTitle } from '@renderer/lib/agentRequest'
import { baseName } from '@renderer/lib/format'
import { findAgent, isMachineOffline } from '@renderer/lib/machines'
import { AccountChip } from '../accounts/AccountChip'
import { openAgentTerminal } from './openTerminal'
import { useAgentAccountChip } from './useAgentAccountChip'

/**
 * Tarjeta de un agente en la vista «Agentes»: título (y ✎ si hay borrador), punto y etiqueta del estado con
 * su tiempo (o, si pide algo, qué pide en breve), y repo (con el chip de la cuenta si hay más de una). Sin avatar. El estado se ve por el estilo
 * (`agent-tile tone-*`), nunca por la posición. Clic: minimodal; doble clic: su terminal.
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
  const status = cardStatus(state, request?.kind ?? null)
  const elapsed = stateElapsed(state, runtime, now)
  // Si pide algo, qué pide («Permiso · Ejecutar npm test») en lugar de la etiqueta del estado.
  const asks = request ? requestTileStatus(request) : null
  const detail = request ? requestTileTitle(request) : state === 'waiting' ? waitingDetail(runtime.waiting) : null
  const repo = baseName(record.projectPath)

  return (
    <button
      type="button"
      data-card={id}
      data-agent-id={id}
      tabIndex={tabbable ? 0 : -1}
      aria-haspopup="dialog"
      aria-expanded={open}
      title="Clic: resumen y responder · Doble clic: abrir su terminal"
      onClick={(e) => {
        // El segundo clic de un doble clic no cierra lo que abrió el primero (el doble clic va a la terminal).
        if (e.detail > 1) return
        useAgentsViewStore.getState().toggle(id)
      }}
      onDoubleClick={() => openAgentTerminal(id)}
      onFocus={() => useAgentsViewStore.getState().select(id)}
      className={`agent-tile tone-${status.tone}${open ? ' is-open' : ''}${offline ? ' opacity-55' : ''}`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="agent-tile-name">{record.title}</span>
        {draft && (
          <span className="shrink-0 text-muted" title={`Tienes un borrador para ${record.title}`}>
            ✎
          </span>
        )}
        {offline && <span className="ml-auto shrink-0 text-[10px] text-dim">sin conexión</span>}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-[11.5px]">
        <span aria-hidden className={`agent-tile-dot tone-${status.tone}`} />
        <span className={`agent-tile-verb tone-${status.tone} min-w-0 truncate`} title={detail ?? undefined}>
          {asks ? asks.label : status.label}
          {asks?.detail && <span className="font-normal text-muted"> · {asks.detail}</span>}
        </span>
        {elapsed && <span className="ml-auto shrink-0 text-[11px] text-dim tabular-nums">{elapsed}</span>}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-[11px] text-dim">
        <span className="min-w-0 flex-1 truncate" title={record.projectPath}>
          {repo}
        </span>
        {account && <AccountChip name={account.name} size="xs" title={accountChipTitle(account)} />}
      </span>
    </button>
  )
})
