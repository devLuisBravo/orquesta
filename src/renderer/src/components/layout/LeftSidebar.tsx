import { useMemo } from 'react'
import type { AgentInfo, DevServerInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { displayState, mostUrgentState, STATE_STYLE, visibleState, type SeenDone, type VisibleState } from '@renderer/lib/agentState'
import { containerOf, samePath } from '@renderer/lib/paths'
import { sortProjectsByUse, sortSpacesByUse } from '@renderer/lib/recent'
import { projectServerState, SERVER_STYLE, type ProjectServerState } from '@renderer/lib/servers'
import { CloseIcon, FolderIcon, PlusIcon } from '../icons'
import { StatusDot } from '../StatusDot'
import { AgentsMiniList } from '../AgentsMiniList'

/** Estado más urgente de un grupo de agentes: naranja > rojo > verde > azul > verde apagado > gris. */
function groupState(agents: AgentInfo[], seenDone: SeenDone): VisibleState | null {
  return mostUrgentState(agents.map((a) => displayState(a, seenDone)))
}

const SERVER_DOT_TITLE: Record<ProjectServerState, string> = {
  up: 'Servidor en marcha',
  starting: 'Servidor arrancando',
  error: 'Servidor con error'
}

function ServerDot({ servers }: { servers: DevServerInfo[] }): React.JSX.Element | null {
  const state = projectServerState(servers.map((s) => s.runtime.status))
  if (!state) return null
  const style = SERVER_STYLE[state]
  return (
    <span
      className={`inline-block size-1.5 shrink-0 rounded-full ${style.dot}`}
      title={SERVER_DOT_TITLE[state]}
      aria-label={SERVER_DOT_TITLE[state]}
      role="img"
    />
  )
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

function EmptyDot(): React.JSX.Element {
  return <span className="inline-block size-2 shrink-0 rounded-full border border-status-closed" />
}

/** Punto con el estado más urgente de un grupo de agentes (o vacío si no hay ninguno). */
function GroupDot({ agents }: { agents: AgentInfo[] }): React.JSX.Element {
  const seenDone = useStore((s) => s.seenDone)
  const state = groupState(agents, seenDone)
  return state ? (
    <StatusDot state={state} title={`Agente más urgente: ${STATE_STYLE[state].label}`} />
  ) : (
    <EmptyDot />
  )
}

/** Contador naranja de agentes que te necesitan; nada si no hay ninguno. */
function NeedsYouBadge({ agents, className = '' }: { agents: AgentInfo[]; className?: string }): React.JSX.Element | null {
  const count = agents.filter((a) => visibleState(a.runtime) === 'needs-input').length
  if (count === 0) return null
  return (
    <span
      className={`shrink-0 rounded-full bg-status-needs-input/15 px-1.5 text-[10px] leading-4 text-status-needs-input ${className}`}
      title={`${count} ${count === 1 ? 'agente te necesita' : 'agentes te necesitan'}`}
    >
      {count}
    </span>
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
  const servers = useStore((s) => s.servers)
  const windows = useStore((s) => s.isWindows())
  const addSpace = useStore((s) => s.addSpace)
  const removeSpace = useStore((s) => s.removeSpace)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const selectProject = useStore((s) => s.selectProject)
  const projectUsedAt = useStore((s) => s.projectUsedAt)

  // El store guarda el orden original; aquí se pinta por último uso (más reciente arriba).
  const sortedSpaces = useMemo(
    () => sortSpacesByUse(spaces, projectUsedAt, windows),
    [spaces, projectUsedAt, windows]
  )
  const sortedProjects = useMemo(
    () => sortProjectsByUse(projects, projectUsedAt, windows),
    [projects, projectUsedAt, windows]
  )
  /** Agentes de cada space: cada uno en el space más interior que contiene su proyecto. */
  const agentsBySpace = useMemo(() => {
    const bySpace = new Map<string, AgentInfo[]>()
    for (const agent of agents) {
      const space = containerOf(spaces, agent.record.projectPath, windows)
      if (!space) continue
      const list = bySpace.get(space.id)
      if (list) list.push(agent)
      else bySpace.set(space.id, [agent])
    }
    return bySpace
  }, [agents, spaces, windows])

  return (
    <aside className="flex w-60 shrink-0 flex-col overflow-hidden border-r border-line bg-panel">
      <div className="max-h-[40%] shrink-0 overflow-y-auto pt-2 pb-3">
        <SectionHeader
          label="Spaces"
          action={
            <button
              type="button"
              onClick={() => void addSpace()}
              className="rounded p-0.5 text-dim hover:bg-hover hover:text-fg"
              title="Añadir space (una carpeta con varios repos)"
              aria-label="Añadir space"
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
            {sortedSpaces.map((space) => {
              const active = space.id === activeSpaceId
              const spaceAgents = agentsBySpace.get(space.id) ?? []
              return (
                <li key={space.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => void setActiveSpace(space.id)}
                    className={`flex w-full items-center gap-2 py-1 pr-8 pl-3 text-left ${
                      active ? 'bg-raised text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                    }`}
                    title={space.path}
                    aria-current={active ? 'true' : undefined}
                  >
                    <GroupDot agents={spaceAgents} />
                    <FolderIcon className={`size-3.5 shrink-0 ${active ? 'text-accent' : ''}`} />
                    <span className="truncate">{space.name}</span>
                    {/* El `pr-8` del botón deja sitio a la X de quitar: no se solapan. */}
                    <NeedsYouBadge agents={spaceAgents} className="ml-auto" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void removeSpace(space)}
                    className="absolute top-1/2 right-2 hidden -translate-y-1/2 rounded p-0.5 text-dim group-hover:block hover:bg-hover hover:text-danger"
                    title="Quitar space"
                    aria-label={`Quitar space ${space.name}`}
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
        <SectionHeader label="Repositorios" />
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
            {sortedProjects.map((project) => {
              const selected = project.path === selectedProjectPath
              const projectAgents = agents.filter((a) => samePath(a.record.projectPath, project.path, windows))
              const projectServers = servers.filter((s) => samePath(s.config.projectPath, project.path, windows))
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
                    <GroupDot agents={projectAgents} />
                    <span className="truncate">{project.name}</span>
                    {project.isSpaceRoot && <span className="text-[10px] text-dim">raíz</span>}
                    <span className="ml-auto flex shrink-0 items-center gap-1.5">
                      <NeedsYouBadge agents={projectAgents} />
                      <ServerDot servers={projectServers} />
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <AgentsMiniList />
    </aside>
  )
}
