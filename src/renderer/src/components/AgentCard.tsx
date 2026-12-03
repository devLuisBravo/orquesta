import type { AgentInfo } from '@shared/types'
import { STATE_STYLE, stateLabel, visibleState } from '@renderer/lib/agentState'
import {
  COST_TOOLTIP,
  formatContext,
  formatCost,
  formatTokens,
  isAlive,
  tokensTooltip,
  visibleTokens
} from '@renderer/lib/format'
import { BranchIcon } from './icons'
import { StatusDot } from './StatusDot'

interface AgentCardProps {
  agent: AgentInfo
  active: boolean
  now: number
  showCost: boolean
  onActivate(): void
}

/** Tarjeta de un agente en el panel derecho: estado, tokens, modelo, contexto y coste estimado. */
export function AgentCard({ agent, active, now, showCost, onActivate }: AgentCardProps): React.JSX.Element {
  const { runtime, record } = agent
  const state = visibleState(runtime)
  const label = stateLabel(state, runtime, now)
  const hasMetrics =
    runtime.model !== null || runtime.contextPercent !== null || (showCost && runtime.costUsd !== null)

  return (
    <button
      type="button"
      onClick={onActivate}
      className={`w-full rounded border px-2.5 py-2 text-left ${
        active ? 'border-accent/40 bg-raised' : 'border-line hover:border-dim hover:bg-hover'
      } ${isAlive(runtime.status) ? '' : 'opacity-60'}`}
    >
      <div className="flex items-center gap-2">
        <StatusDot state={state} title={label} />
        <span className="truncate text-fg">{record.title}</span>
        {record.kind === 'orchestrator' && (
          <span className="shrink-0 rounded bg-hover px-1 text-[10px] text-muted">orquestador</span>
        )}
        {runtime.tokens && (
          <span className="ml-auto shrink-0 text-[11px] text-muted" title={tokensTooltip(runtime.tokens)}>
            {formatTokens(visibleTokens(runtime.tokens))}
          </span>
        )}
      </div>

      <div className="mt-1 flex items-center gap-2 pl-4 text-[11px] text-dim">
        <span className={`shrink-0 ${STATE_STYLE[state].text}`}>{label}</span>
        {record.branch && (
          <span className="flex min-w-0 items-center gap-1" title={record.branch}>
            <BranchIcon className="size-3 shrink-0" />
            <span className="truncate">{record.branch}</span>
          </span>
        )}
      </div>

      {hasMetrics && (
        <div className="mt-0.5 flex items-center gap-2 pl-4 text-[11px] text-dim">
          {runtime.model && (
            <span className="min-w-0 truncate" title={runtime.model}>
              {runtime.model}
            </span>
          )}
          {runtime.contextPercent !== null && (
            <span className="shrink-0" title="Uso de la ventana de contexto">
              {formatContext(runtime.contextPercent)}
            </span>
          )}
          {showCost && runtime.costUsd !== null && (
            <span className="ml-auto shrink-0" title={COST_TOOLTIP}>
              {formatCost(runtime.costUsd)}
            </span>
          )}
        </div>
      )}
    </button>
  )
}
