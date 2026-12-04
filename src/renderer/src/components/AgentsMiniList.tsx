import { memo, useMemo, useState } from 'react'
import type { AgentColor } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useNow } from '@renderer/lib/clock'
import { agentPlace, agentPlaceShort, trayAgents } from '@renderer/lib/tray'
import { doneSummary } from '@renderer/lib/summary'
import { displayState, needsInputCount, stateElapsed, stateLabel, STATE_STYLE } from '@renderer/lib/agentState'
import type { VisibleState } from '@renderer/lib/agentState'
import { isMacPlatform, nextPendingKeys } from '@renderer/lib/shortcuts'
import { agentColor, agentColorVar } from '@renderer/lib/agentColors'
import { ChevronIcon, RobotSmallIcon } from './icons'
import { AgentStateIcon } from './AgentStateIcon'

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

/**
 * Una línea de la lista, con un tinte suave del color propio del agente (más intenso al pasar el ratón y
 * en la activa). Memo: con props iguales (el agente no cambió), no se repinta.
 */
const MiniRow = memo(function MiniRow({
  id,
  name,
  place,
  color,
  state,
  elapsed,
  title,
  active
}: {
  id: string
  name: string
  place: string
  color: AgentColor
  state: VisibleState
  elapsed: string | null
  title: string
  active: boolean
}): React.JSX.Element {
  const activateAgent = useStore((s) => s.activateAgent)
  return (
    <li>
      <button
        type="button"
        onClick={() => activateAgent(id)}
        className={`flex h-6 w-full items-center gap-1.5 rounded pr-2 pl-1.5 text-left ${
          active
            ? 'bg-[color-mix(in_srgb,var(--row-tint)_18%,transparent)] text-fg shadow-[inset_2px_0_0_var(--row-tint)]'
            : 'bg-[color-mix(in_srgb,var(--row-tint)_7%,transparent)] text-muted hover:bg-[color-mix(in_srgb,var(--row-tint)_13%,transparent)] hover:text-fg'
        }`}
        style={{ '--row-tint': agentColorVar(color) } as React.CSSProperties}
        title={title}
        aria-current={active ? 'true' : undefined}
      >
        <AgentStateIcon state={state} title="" />
        <span className="max-w-[60%] min-w-0 shrink-0 truncate">{name}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-dim">{place}</span>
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
        <RobotSmallIcon className="size-3 shrink-0 text-dim" />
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
          <ul className="flex min-h-0 flex-col gap-px overflow-y-auto px-1.5">
            {list.map((agent) => {
              const { record, runtime } = agent
              const state = displayState(agent, seenDone)
              const elapsed = stateElapsed(state, runtime, now)
              const summary = doneSummary(runtime)
              const place = agentPlace(record.projectPath, spaces, windows)
              const title = [
                record.title,
                place,
                stateLabel(state, runtime, now),
                summary ? `Resumen: ${summary}` : null
              ]
                .filter(Boolean)
                .join('\n')
              return (
                <MiniRow
                  key={record.id}
                  id={record.id}
                  name={record.title}
                  place={agentPlaceShort(record.projectPath, spaces, windows)}
                  color={agentColor(record)}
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
