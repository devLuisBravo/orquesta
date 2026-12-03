import { agentsOfProject, selectedLayout, useStore } from '@renderer/state/store'
import { baseName } from '@renderer/lib/format'
import { containerOf } from '@renderer/lib/paths'
import { useNow } from '@renderer/lib/clock'
import { conversationGone } from '@renderer/lib/history'
import type { RightTab } from '@renderer/lib/uiMemory'
import { GearIcon, RobotIcon, ServerIcon } from '../icons'
import { NewAgentButton } from '../NewAgentButton'
import { AgentCard } from '../AgentCard'
import { ProjectHistory } from '../ProjectHistory'
import { ServerPanel } from '../ServerPanel'
import { SettingsSectionList } from '../settings/SettingsSectionList'

const TABS: { id: RightTab; label: string; Icon: typeof GearIcon }[] = [
  { id: 'agents', label: 'Agentes', Icon: RobotIcon },
  { id: 'server', label: 'Servidor', Icon: ServerIcon },
  { id: 'settings', label: 'Ajustes', Icon: GearIcon }
]

function PickProject(): React.JSX.Element {
  return <p className="p-3 text-dim">Elige un repositorio en la columna izquierda.</p>
}

export function RightPanel(): React.JSX.Element {
  const tab = useStore((s) => s.rightTab)
  const setTab = useStore((s) => s.setRightTab)
  const selectedProjectPath = useStore((s) => s.selectedProjectPath)
  const projects = useStore((s) => s.projects)
  const allAgents = useStore((s) => s.agents)
  const activeAgentId = useStore((s) => s.activeAgentId)
  const layout = useStore(selectedLayout)
  const showInFocused = useStore((s) => s.showInFocused)
  const openBeside = useStore((s) => s.openBeside)
  const setAgentColor = useStore((s) => s.setAgentColor)
  const renameAgent = useStore((s) => s.renameAgent)
  const requestDelete = useStore((s) => s.requestDelete)
  const windows = useStore((s) => s.isWindows())
  const spaces = useStore((s) => s.spaces)
  const now = useNow()

  const project = projects.find((p) => p.path === selectedProjectPath)
  const projectName = project?.name ?? (selectedProjectPath ? baseName(selectedProjectPath) : null)
  const agents = selectedProjectPath ? agentsOfProject(allAgents, selectedProjectPath, windows) : []
  // Space más interior que contiene el proyecto: «self / orquesta», con el space atenuado.
  const space = selectedProjectPath ? containerOf(spaces, selectedProjectPath, windows) : null

  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-line bg-panel">
      <div className="shrink-0 px-3 pt-3 pb-2">
        <div className="section-label">Repositorio</div>
        <div
          className={`mt-1 truncate ${projectName ? 'text-fg' : 'text-dim'}`}
          title={selectedProjectPath ?? undefined}
        >
          {space && projectName && (
            <>
              <span className="text-dim" title={space.path}>
                {space.name}
              </span>
              <span className="text-dim"> / </span>
            </>
          )}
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
          ) : (
            <>
              {agents.length === 0 ? (
                <p className="p-3 text-dim">Este repositorio no tiene agentes abiertos.</p>
              ) : (
                <ul className="flex flex-col gap-1.5 p-2">
                  {agents.map((agent) => (
                    <li key={agent.record.id} data-agent-id={agent.record.id}>
                      <AgentCard
                        agent={agent}
                        active={agent.record.id === activeAgentId}
                        shown={layout.panes.some((p) => p.kind === 'agent' && p.id === agent.record.id)}
                        now={now}
                        onActivate={() => showInFocused({ kind: 'agent', id: agent.record.id })}
                        onOpenBeside={
                          agents.length > 1 ? () => openBeside({ kind: 'agent', id: agent.record.id }) : undefined
                        }
                        onColorChange={(color) => void setAgentColor(agent.record.id, color)}
                        onRename={(title) => void renameAgent(agent.record.id, title)}
                        onDelete={conversationGone(agent) ? () => requestDelete(agent.record.id) : undefined}
                      />
                    </li>
                  ))}
                </ul>
              )}
              <ProjectHistory projectPath={selectedProjectPath} />
            </>
          ))}
      </div>

      <div className="shrink-0 border-t border-line p-3">
        <NewAgentButton projectPath={selectedProjectPath} wide />
      </div>
    </aside>
  )
}
