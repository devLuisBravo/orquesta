import type { AgentInfo } from '@shared/types'
import { STATE_STYLE, stateLabel, visibleState } from '@renderer/lib/agentState'
import { formatTokens, isAlive, tokensTooltip, visibleTokens } from '@renderer/lib/format'
import {
  clampPercent,
  CONTEXT_BAR_CLASS,
  CONTEXT_TOOLTIP,
  contextLevel,
  formatLimitShare,
  LIMIT_SHARE_TOOLTIP
} from '@renderer/lib/metrics'
import { BranchIcon } from './icons'
import { StatusDot } from './StatusDot'
import { SubagentList } from './SubagentList'

interface AgentCardProps {
  agent: AgentInfo
  active: boolean
  now: number
  onActivate(): void
}

function ContextBar({ percent }: { percent: number }): React.JSX.Element {
  const value = clampPercent(percent)
  return (
    <span className="flex shrink-0 items-center gap-1.5" title={CONTEXT_TOOLTIP}>
      <span className="text-dim">ctx</span>
      <span className="h-1 w-14 overflow-hidden rounded-full bg-hover">
        <span
          className={`block h-full rounded-full ${CONTEXT_BAR_CLASS[contextLevel(value)]}`}
          style={{ width: `${value}%` }}
        />
      </span>
      <span className="text-muted">{Math.round(value)}%</span>
    </span>
  )
}

/**
 * Tarjeta de un agente en el panel derecho: estado, tokens, modelo, contexto, parte del límite de 5 h
 * y subagentes. La parte de arriba es el botón que muestra el agente; los subagentes van aparte.
 */
export function AgentCard({ agent, active, now, onActivate }: AgentCardProps): React.JSX.Element {
  const { runtime, record } = agent
  const state = visibleState(runtime)
  const label = stateLabel(state, runtime, now)
  const limitShare = formatLimitShare(runtime.limitSharePercent)
  const hasMetrics = runtime.model !== null || runtime.contextPercent !== null || limitShare !== null

  return (
    <div
      className={`overflow-hidden rounded border ${
        active ? 'border-accent/40 bg-raised' : 'border-line hover:border-dim'
      } ${isAlive(runtime.status) ? '' : 'opacity-60'}`}
    >
      <button
        type="button"
        onClick={onActivate}
        aria-current={active ? 'true' : undefined}
        className={`block w-full px-2.5 py-2 text-left ${active ? '' : 'hover:bg-hover'}`}
      >
        <span className="flex items-center gap-2">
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
        </span>

        <span className="mt-1 flex items-center gap-2 pl-4 text-[11px] text-dim">
          <span className={`shrink-0 ${STATE_STYLE[state].text}`}>{label}</span>
          {record.branch && (
            <span className="flex min-w-0 items-center gap-1" title={record.branch}>
              <BranchIcon className="size-3 shrink-0" />
              <span className="truncate">{record.branch}</span>
            </span>
          )}
        </span>

        {hasMetrics && (
          <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-4 text-[11px] text-dim">
            {runtime.model && (
              <span className="max-w-full min-w-0 truncate" title={runtime.model}>
                {runtime.model}
              </span>
            )}
            {runtime.contextPercent !== null && <ContextBar percent={runtime.contextPercent} />}
            {limitShare && (
              <span className="shrink-0" title={LIMIT_SHARE_TOOLTIP}>
                {limitShare}
              </span>
            )}
          </span>
        )}
      </button>

      {runtime.subagents.length > 0 && (
        <SubagentList agentId={record.id} subagents={runtime.subagents} now={now} />
      )}
    </div>
  )
}
