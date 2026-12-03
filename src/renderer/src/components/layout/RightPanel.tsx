import { useState } from 'react'
import { agentsOfProject, selectedLayout, useStore } from '@renderer/state/store'
import { baseName } from '@renderer/lib/format'
import { useNow } from '@renderer/lib/clock'
import { GearIcon, PlusIcon, RobotIcon, ServerIcon } from '../icons'
import { AgentCard } from '../AgentCard'
import { ServerPanel } from '../ServerPanel'
import { SettingsSectionList } from '../settings/SettingsSectionList'

type PanelTab = 'agents' | 'server' | 'settings'

const TABS: { id: PanelTab; label: string; Icon: typeof GearIcon }[] = [
  { id: 'agents', label: 'Agentes', Icon: RobotIcon },
  { id: 'server', label: 'Servidor', Icon: ServerIcon },
  { id: 'settings', label: 'Ajustes', Icon: GearIcon }
]

function PickProject(): React.JSX.Element {
  return <p className="p-3 text-dim">Elige un proyecto en la columna izquierda.</p>
}

export function RightPanel(): React.JSX.Element {
  const [tab, setTab] = useState<PanelTab>('agents')
  const selectedProjectPath = useStore((s) => s.selectedProjectPath)
  const projects = useStore((s) => s.projects)
  const allAgents = useStore((s) => s.agents)
  const activeAgentId = useStore((s) => s.activeAgentId)
  const layout = useStore(selectedLayout)
  const showInFocused = useStore((s) => s.showInFocused)
  const openBeside = useStore((s) => s.openBeside)
  const setAgentColor = useStore((s) => s.setAgentColor)
  const openNewAgent = useStore((s) => s.openNewAgent)
  const windows = useStore((s) => s.isWindows())
  const now = useNow()

  const project = projects.find((p) => p.path === selectedProjectPath)
  const projectName = project?.name ?? (selectedProjectPath ? baseName(selectedProjectPath) : null)
  const agents = selectedProjectPath ? agentsOfProject(allAgents, selectedProjectPath, windows) : []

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
            className={`-mb-px flex items-center gap-1 border-b px-2 py-1.5 ${
              tab === t.id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'
            }`}
          >
            <t.Icon className="size-3" />
            {t.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'server' &&
          (selectedProjectPath ? (
            <ServerPanel
              key={selectedProjectPath}
              projectPath={selectedProjectPath}
              projectName={projectName ?? baseName(selectedProjectPath)}
            />
          ) : (
            <PickProject />
          ))}
        {tab === 'settings' &&
          (selectedProjectPath ? (
            <SettingsSectionList key={selectedProjectPath} projectPath={selectedProjectPath} />
          ) : (
            <PickProject />
          ))}
        {tab === 'agents' &&
          (!selectedProjectPath ? (
            <PickProject />
          ) : agents.length === 0 ? (
            <p className="p-3 text-dim">Este proyecto no tiene agentes abiertos.</p>
          ) : (
            <ul className="flex flex-col gap-1.5 p-2">
              {agents.map((agent) => (
                <li key={agent.record.id}>
                  <AgentCard
                    agent={agent}
                    active={agent.record.id === activeAgentId}
                    shown={layout.panes.some((p) => p.kind === 'agent' && p.id === agent.record.id)}
                    now={now}
                    onActivate={() => showInFocused({ kind: 'agent', id: agent.record.id })}
                    onOpenBeside={() => openBeside({ kind: 'agent', id: agent.record.id })}
                    onColorChange={(color) => void setAgentColor(agent.record.id, color)}
                  />
                </li>
              ))}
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
