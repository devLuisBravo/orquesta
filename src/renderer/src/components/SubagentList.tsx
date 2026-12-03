import { useEffect, useState } from 'react'
import type { SubagentPeek, SubagentSummary } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import {
  formatClock,
  longestRunningTime,
  SUBAGENT_STYLE,
  subagentTime,
  VISIBLE_FINISHED,
  visibleSubagents
} from '@renderer/lib/subagents'
import { ChevronIcon } from './icons'
import { Popover } from './Popover'

const PEEK_REFRESH_MS = 2000
const RUNNING_TICK_MS = 1000

function SubagentDot({ subagent }: { subagent: SubagentSummary }): React.JSX.Element {
  const style = SUBAGENT_STYLE[subagent.status]
  return (
    <span
      className={`inline-block size-1.5 shrink-0 rounded-full ${style.dot} ${style.pulse ? 'status-pulse' : ''}`}
      title={style.label}
    />
  )
}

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
      getApi()
        .agents.peekSubagent(agentId, subagent.id)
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
          <SubagentDot subagent={subagent} />
          <span className="rounded bg-hover px-1 text-[10px] text-muted">{summary.type}</span>
          <span className="text-[11px] text-dim">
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
                <li key={`${action.at}-${i}`} className="flex gap-2 text-[11px] leading-5">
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
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-3 text-[11px] leading-relaxed break-words whitespace-pre-wrap text-muted select-text">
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
            <SubagentDot subagent={subagent} />
            <span className="max-w-[40%] shrink-0 truncate rounded bg-hover px-1 text-[10px] text-muted">
              {subagent.type}
            </span>
            <span className={`min-w-0 flex-1 truncate ${subagent.description ? 'text-fg' : 'text-dim'}`}>
              {description}
            </span>
            {time && (
              <span className="shrink-0 pl-1 text-[11px] whitespace-nowrap text-muted tabular-nums">{time}</span>
            )}
          </span>
          {subagent.currentAction && (
            <span className="block truncate pl-3 text-[10px] text-dim">{subagent.currentAction}</span>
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

/** Subagentes bajo la tarjeta de un agente. Desplegada por defecto si alguno está en marcha. */
export function SubagentList({
  agentId,
  subagents,
  now
}: {
  agentId: string
  subagents: SubagentSummary[]
  now: number
}): React.JSX.Element {
  const [expandedChoice, setExpandedChoice] = useState<boolean | null>(null)
  const [showAll, setShowAll] = useState(false)
  const runningCount = subagents.filter((s) => s.status === 'running').length
  const expanded = expandedChoice ?? runningCount > 0
  const tickNow = useTick(expanded && runningCount > 0, now)
  const { rows, hiddenCount } = visibleSubagents(subagents, showAll)
  const longest = longestRunningTime(subagents, tickNow)

  return (
    <div className="border-t border-line px-1 pt-0.5 pb-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpandedChoice(!expanded)}
        className="flex w-full items-center gap-1 rounded px-1.5 py-0.5 text-left text-[11px] text-dim hover:bg-hover hover:text-fg"
      >
        <ChevronIcon className={`size-3 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`} />
        <span>Subagentes</span>
        <span className="text-dim">· {subagents.length}</span>
        {runningCount > 0 && <span className="text-status-working">· {runningCount} en marcha</span>}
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
          {hiddenCount > 0 && (
            <li>
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="w-full rounded px-1.5 py-0.5 text-left text-[11px] text-accent hover:bg-hover"
              >
                ver {hiddenCount} más
              </button>
            </li>
          )}
          {showAll && subagents.length - runningCount > VISIBLE_FINISHED && (
            <li>
              <button
                type="button"
                onClick={() => setShowAll(false)}
                className="w-full rounded px-1.5 py-0.5 text-left text-[11px] text-dim hover:bg-hover hover:text-fg"
              >
                ver menos
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
