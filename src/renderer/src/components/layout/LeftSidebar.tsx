import { useMemo } from 'react'
import type { AgentInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { baseName, isAlive } from '@renderer/lib/format'
import {
  mostUrgentState,
  STATE_STYLE,
  stateLabel,
  visibleState,
  type VisibleState
} from '@renderer/lib/agentState'
import { useNow } from '@renderer/lib/clock'
import { CloseIcon, PlusIcon } from '../icons'
import { StatusDot } from '../StatusDot'

/** Estado más urgente de los agentes de un proyecto: naranja > rojo > azul > verde > gris. */
function projectState(agents: AgentInfo[]): VisibleState | null {
  return mostUrgentState(agents.map((a) => visibleState(a.runtime)))
}

function SectionHeader({
  label,
  action
}: {
  label: string
  action?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex h-7 items-center justify-between px-3">
      <span className="section-label">{label}</span>
      {action}
    </div>
  )
}

export function LeftSidebar(): React.JSX.Element {
  const spaces = useStore((s) => s.spaces)
  const activeSpaceId = useStore((s) => s.activeSpaceId)
  const projects = useStore((s) => s.projects)
  const projectsLoading = useStore((s) => s.projectsLoading)
  const projectsError = useStore((s) => s.projectsError)
  const selectedProjectPath = useStore((s) => s.selectedProjectPath)
  const agents = useStore((s) => s.agents)
  const activeAgentId = useStore((s) => s.activeAgentId)
  const addSpace = useStore((s) => s.addSpace)
  const removeSpace = useStore((s) => s.removeSpace)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const selectProject = useStore((s) => s.selectProject)
  const activateAgent = useStore((s) => s.activateAgent)
  const now = useNow()

  const agentsByProject = useMemo(() => {
    const groups = new Map<string, AgentInfo[]>()
    for (const agent of agents) {
      const list = groups.get(agent.record.projectPath) ?? []
      list.push(agent)
      groups.set(agent.record.projectPath, list)
    }
    return groups
  }, [agents])

  return (
    <aside className="flex w-60 shrink-0 flex-col overflow-hidden border-r border-line bg-panel">
      <div className="shrink-0 pt-2 pb-3">
        <SectionHeader
          label="Spaces"
          action={
            <button
              type="button"
              onClick={() => void addSpace()}
              className="rounded p-0.5 text-dim hover:bg-hover hover:text-fg"
              title="Añadir space (una carpeta con varios repos)"
            >
              <PlusIcon />
            </button>
          }
        />
        {spaces.length === 0 ? (
          <button
            type="button"
            onClick={() => void addSpace()}
            className="mx-3 mt-1 w-[calc(100%-1.5rem)] rounded border border-dashed border-line px-2 py-2 text-left text-muted hover:border-dim hover:text-fg"
          >
            Añade una carpeta con tus repos
          </button>
        ) : (
          <ul>
            {spaces.map((space) => {
              const active = space.id === activeSpaceId
              return (
                <li key={space.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => void setActiveSpace(space.id)}
                    className={`flex w-full items-center gap-2 py-1 pr-8 pl-3 text-left ${
                      active ? 'bg-raised text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                    }`}
                    title={space.path}
                  >
                    <span className={`w-2 ${active ? 'text-accent' : 'text-transparent'}`}>▸</span>
                    <span className="truncate">{space.name}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void removeSpace(space)}
                    className="absolute top-1/2 right-2 hidden -translate-y-1/2 rounded p-0.5 text-dim group-hover:block hover:bg-hover hover:text-danger"
                    title="Quitar space"
                  >
                    <CloseIcon className="size-3" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-line pt-2 pb-3">
        <SectionHeader label="Proyectos" />
        {!activeSpaceId ? (
          <p className="px-3 text-dim">Sin space activo.</p>
        ) : projectsLoading && projects.length === 0 ? (
          <p className="px-3 text-dim">Buscando repos…</p>
        ) : projectsError ? (
          <p className="px-3 text-danger">{projectsError}</p>
        ) : projects.length === 0 ? (
          <p className="px-3 text-dim">No hay repos git en este space.</p>
        ) : (
          <ul>
            {projects.map((project) => {
              const selected = project.path === selectedProjectPath
              const state = projectState(agentsByProject.get(project.path) ?? [])
              return (
                <li key={project.path}>
                  <button
                    type="button"
                    onClick={() => selectProject(project.path)}
                    className={`flex w-full items-center gap-2 px-3 py-1 text-left ${
                      selected ? 'bg-raised text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                    }`}
                    title={project.path}
                  >
                    {state ? (
                      <StatusDot state={state} title={`Agente más urgente: ${STATE_STYLE[state].label}`} />
                    ) : (
                      <span className="inline-block size-2 shrink-0 rounded-full border border-status-closed" />
                    )}
                    <span className="truncate">{project.name}</span>
                    {project.isSpaceRoot && <span className="text-[10px] text-dim">raíz</span>}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="max-h-[45%] shrink-0 overflow-y-auto border-t border-line pt-2 pb-3">
        <SectionHeader label="Agentes" />
        {agents.length === 0 ? (
          <p className="px-3 text-dim">Ningún agente abierto.</p>
        ) : (
          [...agentsByProject.entries()].map(([projectPath, group]) => (
            <div key={projectPath} className="mb-1">
              <div className="truncate px-3 pt-1 text-[10px] text-dim" title={projectPath}>
                {baseName(projectPath)}
              </div>
              <ul>
                {group.map((agent) => {
                  const active = agent.record.id === activeAgentId
                  const closed = !isAlive(agent.runtime.status)
                  const state = visibleState(agent.runtime)
                  const label = stateLabel(state, agent.runtime, now)
                  return (
                    <li key={agent.record.id}>
                      <button
                        type="button"
                        onClick={() => activateAgent(agent.record.id)}
                        className={`flex w-full items-center gap-2 py-1 pr-3 pl-4 text-left ${
                          active ? 'bg-raised text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                        } ${closed ? 'opacity-60' : ''}`}
                      >
                        <StatusDot state={state} title={label} />
                        <span className="truncate">{agent.record.title}</span>
                        {state === 'needs-input' && (
                          <span className={`ml-auto shrink-0 text-[10px] ${STATE_STYLE[state].text}`}>
                            {STATE_STYLE[state].label}
                          </span>
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))
        )}
      </div>
    </aside>
  )
}
