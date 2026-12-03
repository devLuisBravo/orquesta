import type { AgentInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { errorBanner, isAlive } from '@renderer/lib/format'
import { STATE_STYLE, stateLabel, visibleState, type VisibleState } from '@renderer/lib/agentState'
import { useNow } from '@renderer/lib/clock'
import { CloseIcon } from '../icons'
import { StatusDot } from '../StatusDot'
import { TerminalView } from '../terminal/TerminalView'

/** En la pestaña solo se escribe el estado cuando pide atención o ya no está vivo; el resto, solo el punto. */
const TAB_LABEL_STATES: ReadonlySet<VisibleState> = new Set(['needs-input', 'failed', 'closing', 'closed'])

function Tab({ agent, active }: { agent: AgentInfo; active: boolean }): React.JSX.Element {
  const activateAgent = useStore((s) => s.activateAgent)
  const closeOrDismissAgent = useStore((s) => s.closeOrDismissAgent)
  const now = useNow()
  const { status } = agent.runtime
  const alive = isAlive(status)
  const state = visibleState(agent.runtime)
  const label = stateLabel(state, agent.runtime, now)
  const closeTitle =
    status === 'closing' ? 'Cerrando…' : alive ? 'Cerrar agente' : 'Quitar pestaña'

  return (
    <div
      role="tab"
      aria-selected={active}
      className={`group flex h-full max-w-56 min-w-0 shrink-0 cursor-default items-center gap-2 border-r border-line pr-1.5 pl-3 ${
        active ? 'bg-bg text-fg' : 'text-muted hover:bg-hover hover:text-fg'
      }`}
      onMouseDown={(e) => {
        // Clic central: igual que la ×.
        if (e.button === 1) {
          e.preventDefault()
          void closeOrDismissAgent(agent.record.id)
        }
      }}
      onClick={() => activateAgent(agent.record.id)}
      title={agent.runtime.errorMessage ?? `${agent.record.title} · ${label}`}
    >
      <StatusDot state={state} title={label} />
      <span className={`truncate ${alive ? '' : 'opacity-70'}`}>{agent.record.title}</span>
      {TAB_LABEL_STATES.has(state) && (
        <span className={`shrink-0 text-[10px] ${STATE_STYLE[state].text}`}>{STATE_STYLE[state].label}</span>
      )}
      <button
        type="button"
        disabled={status === 'closing'}
        onClick={(e) => {
          e.stopPropagation()
          void closeOrDismissAgent(agent.record.id)
        }}
        className={`ml-0.5 shrink-0 rounded p-0.5 text-dim hover:bg-raised hover:text-fg disabled:opacity-40 ${
          active ? '' : 'opacity-0 group-hover:opacity-100'
        }`}
        title={closeTitle}
        aria-label={`${closeTitle}: ${agent.record.title}`}
      >
        <CloseIcon className="size-3" />
      </button>
    </div>
  )
}

export function CenterTabs(): React.JSX.Element {
  const agents = useStore((s) => s.agents)
  const activeAgentId = useStore((s) => s.activeAgentId)
  const notice = useStore((s) => s.notice)
  const setNotice = useStore((s) => s.setNotice)
  const active = agents.find((a) => a.record.id === activeAgentId) ?? null

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-bg">
      <div role="tablist" className="flex h-9 shrink-0 overflow-x-auto border-b border-line bg-panel">
        {agents.map((agent) => (
          <Tab key={agent.record.id} agent={agent} active={agent.record.id === activeAgentId} />
        ))}
      </div>

      {notice && (
        <div className="flex shrink-0 items-start gap-3 border-b border-danger/30 bg-danger/10 px-4 py-2 text-danger">
          <span className="flex-1 select-text">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded p-0.5 hover:bg-danger/20"
            aria-label="Cerrar aviso"
          >
            <CloseIcon className="size-3" />
          </button>
        </div>
      )}

      {active && !isAlive(active.runtime.status) && (
        <div
          className={`shrink-0 border-b border-line px-4 py-1.5 text-[11px] ${
            active.runtime.status === 'error' ? 'text-status-error' : 'text-dim'
          }`}
        >
          {active.runtime.status === 'error'
            ? errorBanner(active.runtime.exitCode, active.runtime.errorMessage)
            : 'El agente está cerrado. La salida sigue aquí para consultarla.'}
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {agents.map((agent) => (
          <TerminalView
            key={agent.record.id}
            agentId={agent.record.id}
            visible={agent.record.id === activeAgentId}
            alive={agent.runtime.status === 'running'}
            closing={agent.runtime.status === 'closing'}
          />
        ))}
        {agents.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-dim">
            <span className="text-muted">Ningún agente abierto</span>
            <span>Elige un proyecto y pulsa «+ Nuevo agente» en el panel derecho.</span>
          </div>
        )}
      </div>
    </main>
  )
}
