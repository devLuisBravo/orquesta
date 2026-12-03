import { memo, useMemo, useState } from 'react'
import type { AgentInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useNow } from '@renderer/lib/clock'
import { baseName } from '@renderer/lib/format'
import { agentPlace, trayAgents } from '@renderer/lib/tray'
import { doneSummary } from '@renderer/lib/summary'
import { displayState, needsInputCount, stateElapsed, stateLabel, STATE_STYLE } from '@renderer/lib/agentState'
import type { VisibleState } from '@renderer/lib/agentState'
import { isMacPlatform, nextPendingKeys } from '@renderer/lib/shortcuts'
import { agentColor, agentColorVar } from '@renderer/lib/agentColors'
import { ChevronIcon } from './icons'
import { StatusDot } from './StatusDot'

const COLLAPSED_KEY = 'orquesta.agentsList.collapsed'

function readCollapsed(): boolean {
  try {
    return globalThis.localStorage?.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function saveCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch {
    // Sin localStorage solo se recuerda durante esta sesión.
  }
}

/** Una línea de la lista. Memo: con props iguales (el agente no cambió), no se repinta. */
const MiniRow = memo(function MiniRow({
  agent,
  state,
  elapsed,
  title,
  active
}: {
  agent: AgentInfo
  state: VisibleState
  elapsed: string | null
  title: string
  active: boolean
}): React.JSX.Element {
  const activateAgent = useStore((s) => s.activateAgent)
  const { record } = agent
  return (
    <li>
      <button
        type="button"
        onClick={() => activateAgent(record.id)}
        className={`flex h-6 w-full items-center gap-2 pr-3 pl-2 text-left ${
          active ? 'bg-raised text-fg' : 'text-muted hover:bg-hover hover:text-fg'
        }`}
        title={title}
        aria-current={active ? 'true' : undefined}
      >
        <span
          className="h-3.5 w-0.5 shrink-0 rounded-full"
          style={{ backgroundColor: agentColorVar(agentColor(record)) }}
          aria-hidden
        />
        <StatusDot state={state} />
        <span className="min-w-0 truncate">{record.title}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-dim">{baseName(record.projectPath)}</span>
        {elapsed && <span className={`shrink-0 text-[10px] tabular-nums ${STATE_STYLE[state].text}`}>{elapsed}</span>}
      </button>
    </li>
  )
})

/**
 * Todos los agentes vivos de todos los spaces y proyectos, una línea cada uno y del más urgente al
 * menos, para ver de un vistazo cómo van y saltar a cualquiera.
 */
export function AgentsMiniList(): React.JSX.Element {
  const agents = useStore((s) => s.agents)
  const spaces = useStore((s) => s.spaces)
  const windows = useStore((s) => s.isWindows())
  const activeAgentId = useStore((s) => s.activeAgentId)
  const seenDone = useStore((s) => s.seenDone)
  const mac = useStore((s) => (s.appInfo ? s.appInfo.platform === 'darwin' : isMacPlatform()))
  const now = useNow()
  const [collapsed, setCollapsed] = useState(readCollapsed)

  const list = useMemo(() => trayAgents(agents, seenDone), [agents, seenDone])
  const needYou = needsInputCount(list.map((a) => a.runtime))

  const toggle = (): void => {
    setCollapsed((prev) => {
      saveCollapsed(!prev)
      return !prev
    })
  }

  return (
    <section className="flex max-h-[38%] shrink-0 flex-col border-t border-line pt-2 pb-2">
      <button
        type="button"
        onClick={toggle}
        className="flex h-7 shrink-0 items-center gap-1.5 px-3 text-left hover:text-muted"
        aria-expanded={!collapsed}
        title={collapsed ? 'Mostrar agentes' : 'Ocultar agentes'}
      >
        <ChevronIcon className={`size-2.5 shrink-0 text-dim transition-transform ${collapsed ? '' : 'rotate-90'}`} />
        <span className="section-label">Agentes</span>
        {list.length > 0 && <span className="text-[10px] text-dim tabular-nums">{list.length}</span>}
        {needYou > 0 && (
          <span
            className="ml-auto shrink-0 rounded-full bg-status-needs-input/15 px-1.5 text-[10px] leading-4 text-status-needs-input tabular-nums"
            title={`${needYou} ${needYou === 1 ? 'agente te necesita' : 'agentes te necesitan'} · ${nextPendingKeys(mac)} para ir`}
          >
            {needYou}
          </span>
        )}
      </button>

      {!collapsed &&
        (list.length === 0 ? (
          <p className="px-3 text-dim">Sin agentes abiertos.</p>
        ) : (
          <ul className="min-h-0 overflow-y-auto">
            {list.map((agent) => {
              const { record, runtime } = agent
              const state = displayState(agent, seenDone)
              const elapsed = stateElapsed(state, runtime, now)
              const summary = doneSummary(runtime)
              const title = [
                record.title,
                agentPlace(record.projectPath, spaces, windows),
                stateLabel(state, runtime, now),
                summary ? `Resumen: ${summary}` : null
              ]
                .filter(Boolean)
                .join('\n')
              return (
                <MiniRow
                  key={record.id}
                  agent={agent}
                  state={state}
                  elapsed={elapsed}
                  title={title}
                  active={record.id === activeAgentId}
                />
              )
            })}
          </ul>
        ))}
    </section>
  )
}
