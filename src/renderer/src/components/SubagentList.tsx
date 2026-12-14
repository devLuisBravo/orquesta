import { useEffect, useState } from 'react'
import type { SubagentPeek, SubagentSummary } from '@shared/types'
import { apiFor, errorMessage } from '@renderer/lib/api'
import { activeSubagents, formatClock, longestRunningTime, SUBAGENT_STYLE, subagentTime } from '@renderer/lib/subagents'
import { Chevron } from './ui/UiIcons'
import { SubagentStateIcon } from './AgentStateIcon'
import { Popover } from './Popover'
import { OneLine } from './ui/OneLine'

const PEEK_REFRESH_MS = 2000
const RUNNING_TICK_MS = 1000

/** Vistazo a un subagente: acciones con su hora y último mensaje. Se refresca cada 2 s si sigue en marcha. */
function SubagentPeekPanel({
  agentId,
  subagent,
  now
}: {
  agentId: string
  subagent: SubagentSummary
  now: number
}): React.JSX.Element {
  const [peek, setPeek] = useState<SubagentPeek | null>(null)
  const [error, setError] = useState<string | null>(null)
  const running = subagent.status === 'running'

  useEffect(() => {
    let cancelled = false
    const load = (): void => {
      const { api, id } = apiFor(agentId)
      api.agents
        .peekSubagent(id, subagent.id)
        .then((result) => {
          if (cancelled) return
          setPeek(result)
          setError(null)
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(errorMessage(err))
        })
    }
    load()
    const timer = running ? setInterval(load, PEEK_REFRESH_MS) : null
    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
    }
  }, [agentId, subagent.id, running])

  const summary = peek?.subagent ?? subagent
  const time = subagentTime(subagent, now)

  return (
    <>
      <div className="shrink-0 border-b border-hairline px-4 pt-3.5 pb-2.5">
        <div className="flex items-center gap-2">
          <SubagentStateIcon status={subagent.status} className="size-3.5" />
          <span className="ui-where-b">{summary.type}</span>
          <span className="text-[12px] text-muted">
            {SUBAGENT_STYLE[subagent.status].label}
            {time && ` · ${time}`}
            {summary.model && ` · ${summary.model}`}
          </span>
        </div>
        {summary.description && <div className="mt-1.5 font-medium text-fg select-text">{summary.description}</div>}
      </div>

      {error && <div className="shrink-0 px-4 py-2 text-error select-text">{error}</div>}
      {!peek && !error && <div className="shrink-0 px-4 py-2 text-dim">Cargando…</div>}

      {peek && (
        <>
          <div className="shrink-0 px-4 pt-3 text-[12px] font-semibold text-muted">Acciones · {summary.actionCount}</div>
          {peek.actions.length === 0 ? (
            <div className="shrink-0 px-4 py-1 text-dim">Aún ninguna.</div>
          ) : (
            <ol className="max-h-36 min-h-0 shrink overflow-y-auto px-4 py-1">
              {peek.actions.map((action, i) => (
                <li key={`${action.at}-${i}`} className="flex gap-2 text-[12px] leading-5">
                  <span className="shrink-0 text-dim tabular-nums">{formatClock(action.at)}</span>
                  <OneLine className="text-muted select-text">{action.text}</OneLine>
                </li>
              ))}
            </ol>
          )}

          <div className="shrink-0 px-4 pt-3 text-[12px] font-semibold text-muted">Último mensaje</div>
          {peek.lastMessage ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-4 leading-relaxed break-words whitespace-pre-wrap text-fg select-text">
              {peek.lastMessage}
            </div>
          ) : (
            <div className="shrink-0 px-4 pt-1 pb-4 text-dim">Aún no hay.</div>
          )}
        </>
      )}
    </>
  )
}

function SubagentRow({
  agentId,
  subagent,
  now
}: {
  agentId: string
  subagent: SubagentSummary
  now: number
}): React.JSX.Element {
  const time = subagentTime(subagent, now)
  const description = subagent.description ?? 'Sin descripción'

  return (
    <Popover
      side="left"
      label={`Subagente ${subagent.type}`}
      triggerClassName="block w-full rounded-[10px] px-2 py-1.5 text-left hover:bg-fill"
      panelClassName="w-96"
      trigger={
        <>
          <span className="flex items-center gap-1.5">
            <SubagentStateIcon status={subagent.status} className="size-3.5" />
            <span className="ui-where-b max-w-[40%] shrink-0 truncate">
              {subagent.type}
            </span>
            <span className={`min-w-0 flex-1 truncate ${subagent.description ? 'text-fg' : 'text-dim'}`}>
              {description}
            </span>
            {time && (
              <span className="shrink-0 pl-1 text-[12px] whitespace-nowrap text-muted tabular-nums">{time}</span>
            )}
          </span>
          {subagent.currentAction && (
            <span className="block truncate pt-0.5 pl-5.5 text-[12px] text-dim">{subagent.currentAction}</span>
          )}
        </>
      }
    >
      <SubagentPeekPanel agentId={agentId} subagent={subagent} now={now} />
    </Popover>
  )
}

/** Hora actual cada segundo mientras `enabled`; si no, la que llega de fuera. */
function useTick(enabled: boolean, fallback: number): number {
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return
    const timer = setInterval(() => setTick(Date.now()), RUNNING_TICK_MS)
    return () => clearInterval(timer)
  }, [enabled])
  return Math.max(tick, fallback)
}

/** Subagentes en marcha bajo la tarjeta de un agente (desplegada por defecto). Sin ninguno, no se pinta. */
export function SubagentList({
  agentId,
  subagents,
  now
}: {
  /** Clave del agente (`agentKey`). */
  agentId: string
  subagents: SubagentSummary[]
  now: number
}): React.JSX.Element | null {
  const [expandedChoice, setExpandedChoice] = useState<boolean | null>(null)
  // Solo los que están en marcha: los terminados o interrumpidos no se enseñan (Claude Code tampoco).
  const rows = activeSubagents(subagents)
  const runningCount = rows.length
  const expanded = expandedChoice ?? true
  const tickNow = useTick(expanded && runningCount > 0, now)
  const longest = longestRunningTime(rows, tickNow)

  if (runningCount === 0) return null

  return (
    <div className="border-t border-hairline px-1.5 pt-1 pb-1.5 text-[12px]">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpandedChoice(!expanded)}
        className="flex h-7 w-full items-center gap-1.5 rounded-[10px] px-2 text-left text-muted hover:bg-fill hover:text-fg"
      >
        <Chevron dir={expanded ? 'down' : 'right'} />
        <span className="font-semibold">Subagentes</span>
        <span>· {runningCount} en marcha</span>
        {longest && <span className="ml-auto shrink-0 whitespace-nowrap tabular-nums">el más largo, {longest}</span>}
      </button>
      {expanded && (
        <ul className="mt-0.5">
          {rows.map((subagent) => (
            <li key={subagent.id}>
              <SubagentRow agentId={agentId} subagent={subagent} now={tickNow} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
