import { useState } from 'react'
import { useStore } from '@renderer/state/store'
import { baseName, isAlive, STATUS_STYLE } from '@renderer/lib/format'
import { BranchIcon, GearIcon, PlusIcon } from '../icons'
import { StatusDot } from '../StatusDot'

type PanelTab = 'agents' | 'server' | 'settings'

const TABS: { id: PanelTab; label: React.ReactNode }[] = [
  { id: 'agents', label: 'Agentes' },
  { id: 'server', label: 'Servidor' },
  {
    id: 'settings',
    label: (
      <span className="flex items-center gap-1">
        <GearIcon className="size-3" />
        Ajustes
      </span>
    )
  }
]

function Placeholder({ phase, text }: { phase: number; text: string }): React.JSX.Element {
  return (
    <div className="m-3 rounded border border-dashed border-line px-3 py-4 text-center text-dim">
      <div className="text-muted">Llega en la Fase {phase}</div>
      <div className="mt-1">{text}</div>
    </div>
  )
}

export function RightPanel(): React.JSX.Element {
  const [tab, setTab] = useState<PanelTab>('agents')
  const selectedProjectPath = useStore((s) => s.selectedProjectPath)
  const projects = useStore((s) => s.projects)
  const allAgents = useStore((s) => s.agents)
  const activeAgentId = useStore((s) => s.activeAgentId)
  const activateAgent = useStore((s) => s.activateAgent)
  const openNewAgent = useStore((s) => s.openNewAgent)

  const project = projects.find((p) => p.path === selectedProjectPath)
  const projectName = project?.name ?? (selectedProjectPath ? baseName(selectedProjectPath) : null)
  const agents = allAgents.filter((a) => a.record.projectPath === selectedProjectPath)

  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-line bg-panel">
      <div className="shrink-0 px-3 pt-3 pb-2">
        <div className="section-label">Proyecto</div>
        <div
          className={`mt-1 truncate ${projectName ? 'text-fg' : 'text-dim'}`}
          title={selectedProjectPath ?? undefined}
        >
          {projectName ?? 'Ninguno seleccionado'}
        </div>
      </div>

      <div role="tablist" className="flex shrink-0 gap-1 border-b border-line px-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b px-2 py-1.5 ${
              tab === t.id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'server' && (
          <Placeholder phase={3} text="Arrancar y parar el servidor de desarrollo del proyecto." />
        )}
        {tab === 'settings' && (
          <Placeholder phase={4} text="CLAUDE.md, settings, agentes, skills y MCP del repo." />
        )}
        {tab === 'agents' &&
          (!selectedProjectPath ? (
            <p className="p-3 text-dim">Elige un proyecto en la columna izquierda.</p>
          ) : agents.length === 0 ? (
            <p className="p-3 text-dim">Este proyecto no tiene agentes abiertos.</p>
          ) : (
            <ul className="flex flex-col gap-1.5 p-2">
              {agents.map((agent) => {
                const active = agent.record.id === activeAgentId
                const { status } = agent.runtime
                return (
                  <li key={agent.record.id}>
                    <button
                      type="button"
                      onClick={() => activateAgent(agent.record.id)}
                      className={`w-full rounded border px-2.5 py-2 text-left ${
                        active
                          ? 'border-accent/40 bg-raised'
                          : 'border-line hover:border-dim hover:bg-hover'
                      } ${isAlive(status) ? '' : 'opacity-60'}`}
                    >
                      <div className="flex items-center gap-2">
                        <StatusDot status={status} />
                        <span className="truncate text-fg">{agent.record.title}</span>
                        {agent.record.kind === 'orchestrator' && (
                          <span className="ml-auto shrink-0 rounded bg-hover px-1 text-[10px] text-muted">
                            orquestador
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-2 pl-4 text-[11px] text-dim">
                        <span className={STATUS_STYLE[status].text}>{STATUS_STYLE[status].label}</span>
                        {agent.record.branch && (
                          <span className="flex min-w-0 items-center gap-1" title={agent.record.branch}>
                            <BranchIcon className="size-3 shrink-0" />
                            <span className="truncate">{agent.record.branch}</span>
                          </span>
                        )}
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          ))}
      </div>

      <div className="shrink-0 border-t border-line p-3">
        <button
          type="button"
          disabled={!selectedProjectPath}
          onClick={() => selectedProjectPath && openNewAgent(selectedProjectPath)}
          className="flex w-full items-center justify-center gap-2 rounded border border-accent/40 bg-accent/10 py-2 text-accent hover:bg-accent/20 disabled:cursor-not-allowed disabled:border-line disabled:bg-transparent disabled:text-dim"
        >
          <PlusIcon />
          Nuevo agente
        </button>
      </div>
    </aside>
  )
}
