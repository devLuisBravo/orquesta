import { useEffect, useState } from 'react'
import type { SubagentPeek, SubagentSummary } from '@shared/types'
import { apiFor, errorMessage } from '@renderer/lib/api'
import { activeSubagents, formatClock, longestRunningTime, SUBAGENT_STYLE, subagentTime } from '@renderer/lib/subagents'
import { ChevronIcon } from './icons'
import { SubagentStateIcon } from './AgentStateIcon'
import { Popover } from './Popover'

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
      <div className="shrink-0 border-b border-line px-3 py-2">
        <div className="flex items-center gap-2">
          <SubagentStateIcon status={subagent.status} />
          <span className="rounded-pill bg-chip px-1.5 text-[12px] text-muted">{summary.type}</span>
          <span className="text-[12px] text-dim">
            {SUBAGENT_STYLE[subagent.status].label}
            {time && ` · ${time}`}
            {summary.model && ` · ${summary.model}`}
          </span>
        </div>
        {summary.description && <div className="mt-1 text-fg select-text">{summary.description}</div>}
      </div>

      {error && <div className="shrink-0 px-3 py-2 text-danger">{error}</div>}
      {!peek && !error && <div className="shrink-0 px-3 py-2 text-dim">Cargando…</div>}

      {peek && (
        <>
          <div className="section-label shrink-0 px-3 pt-2">Acciones · {summary.actionCount}</div>
          {peek.actions.length === 0 ? (
            <div className="shrink-0 px-3 py-1 text-dim">Aún ninguna.</div>
          ) : (
            <ol className="max-h-36 min-h-0 shrink overflow-y-auto px-3 py-1">
              {peek.actions.map((action, i) => (
                <li key={`${action.at}-${i}`} className="flex gap-2 text-[12px] leading-5">
                  <span className="shrink-0 text-dim">{formatClock(action.at)}</span>
                  <span className="min-w-0 truncate text-muted select-text" title={action.text}>
                    {action.text}
                  </span>
                </li>
              ))}
            </ol>
          )}

          <div className="section-label shrink-0 px-3 pt-2">Último mensaje</div>
          {peek.lastMessage ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-3 text-[12px] leading-relaxed break-words whitespace-pre-wrap text-muted select-text">
              {peek.lastMessage}
            </div>
          ) : (
            <div className="shrink-0 px-3 pt-1 pb-3 text-dim">Aún no hay.</div>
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
      triggerTitle={`${subagent.type} · ${description}`}
      triggerClassName="block w-full rounded px-1.5 py-1 text-left hover:bg-hover"
      panelClassName="w-96"
      trigger={
        <>
          <span className="flex items-center gap-1.5">
            <SubagentStateIcon status={subagent.status} />
            <span className="max-w-[40%] shrink-0 truncate rounded-pill bg-chip px-1.5 text-[12px] text-muted">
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
            <span className="block truncate pl-3 text-[12px] text-dim">{subagent.currentAction}</span>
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
    <div className="border-t border-hairline px-1.5 pt-1 pb-1.5">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpandedChoice(!expanded)}
        className="flex w-full items-center gap-1 rounded px-1.5 py-0.5 text-left text-[12px] text-dim hover:bg-hover hover:text-fg"
      >
        <ChevronIcon className={`size-3 shrink-0 ${expanded ? 'rotate-90' : ''}`} />
        <span>Subagentes</span>
        <span className="text-muted">· {runningCount} en marcha</span>
        {longest && (
          <span className="ml-auto shrink-0 whitespace-nowrap tabular-nums" title="El que más lleva en marcha">
            {longest}
          </span>
        )}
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
