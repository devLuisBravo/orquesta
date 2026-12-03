import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentInfo, DevServerInfo, Project, Space } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { displayState, mostUrgentState, STATE_STYLE, visibleState, type SeenDone, type VisibleState } from '@renderer/lib/agentState'
import { samePath, spaceOfProject } from '@renderer/lib/paths'
import { sortProjectsByUse, sortSpacesByUse } from '@renderer/lib/recent'
import { projectServerState, SERVER_STYLE, type ProjectServerState } from '@renderer/lib/servers'
import { CloseIcon, FolderIcon, PlusIcon } from '../icons'
import { Popover } from '../Popover'
import { NewProjectDialog } from '../dialogs/NewProjectDialog'
import { StatusDot } from '../StatusDot'
import { AgentsMiniList } from '../AgentsMiniList'
import { AccountFooter } from '../AccountFooter'

/** Estado más urgente de un grupo de agentes: naranja > rojo > verde > azul > verde apagado > gris. */
function groupState(agents: AgentInfo[], seenDone: SeenDone): VisibleState | null {
  return mostUrgentState(agents.map((a) => displayState(a, seenDone)))
}

interface GroupSummary {
  state: VisibleState | null
  /** Agentes que te necesitan. */
  needYou: number
}

const EMPTY_GROUP: GroupSummary = { state: null, needYou: 0 }

const summaryKey = (summary: GroupSummary): string => `${summary.state ?? ''}|${summary.needYou}`

function parseSummary(key: string | undefined): GroupSummary {
  if (!key) return EMPTY_GROUP
  const [state, needYou] = key.split('|')
  return { state: (state || null) as VisibleState | null, needYou: Number(needYou) || 0 }
}

function summarize(agents: AgentInfo[], seenDone: SeenDone): string {
  return summaryKey({
    state: groupState(agents, seenDone),
    needYou: agents.filter((a) => visibleState(a.runtime) === 'needs-input').length
  })
}

/**
 * Resumen (texto «estado|nº») de cada space (`s:<id>`) y repo (`p:<ruta>`). Con `useShallow`, la columna
 * solo se repinta cuando cambia un punto o un contador, no con cada `agentUpdate`.
 */
function groupSummaries(
  agents: AgentInfo[],
  seenDone: SeenDone,
  spaces: Space[],
  projects: Project[],
  windows: boolean
): Record<string, string> {
  const bySpace = new Map<string, AgentInfo[]>()
  for (const agent of agents) {
    // Cada agente cuenta en el space que tiene su proyecto como externo o, si no, el más interior que lo contiene.
    const space = spaceOfProject(spaces, agent.record.projectPath, windows)
    if (!space) continue
    const list = bySpace.get(space.id)
    if (list) list.push(agent)
    else bySpace.set(space.id, [agent])
  }
  const out: Record<string, string> = {}
  for (const space of spaces) out[`s:${space.id}`] = summarize(bySpace.get(space.id) ?? [], seenDone)
  for (const project of projects) {
    const inProject = agents.filter((a) => samePath(a.record.projectPath, project.path, windows))
    out[`p:${project.path}`] = summarize(inProject, seenDone)
  }
  return out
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
    <div className="flex h-8 items-center justify-between px-3">
      <span className="section-label">{label}</span>
      {action}
    </div>
  )
}

const MENU_ITEM = 'block w-full rounded-md px-2.5 py-1.5 text-left text-muted hover:bg-hover hover:text-fg'

/** «+» de Repositorios: crear uno nuevo o añadir una carpeta existente al space activo. */
function AddProjectMenu(): React.JSX.Element {
  const addExistingProject = useStore((s) => s.addExistingProject)
  const [creating, setCreating] = useState(false)
  return (
    <>
      <Popover
        label="Añadir repositorio"
        triggerTitle="Añadir repositorio al space"
        triggerAriaLabel="Añadir repositorio"
        triggerClassName="rounded p-0.5 text-dim hover:bg-hover hover:text-fg"
        panelClassName="w-52 p-1.5"
        trigger={<PlusIcon />}
      >
        {(close) => (
          <div role="menu">
            <button
              type="button"
              role="menuitem"
              className={MENU_ITEM}
              onClick={() => {
                close()
                setCreating(true)
              }}
            >
              Crear repositorio…
            </button>
            <button
              type="button"
              role="menuitem"
              className={MENU_ITEM}
              onClick={() => {
                close()
                void addExistingProject()
              }}
            >
              Añadir carpeta existente…
            </button>
          </div>
        )}
      </Popover>
      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
    </>
  )
}

function EmptyDot(): React.JSX.Element {
  return <span className="inline-block size-2 shrink-0 rounded-full border border-status-closed" />
}

/** Punto con el estado más urgente de un grupo de agentes (o vacío si no hay ninguno). */
function GroupDot({ state }: { state: VisibleState | null }): React.JSX.Element {
  return state ? (
    <StatusDot state={state} title={`Agente más urgente: ${STATE_STYLE[state].label}`} />
  ) : (
    <EmptyDot />
  )
}

/** Contador naranja de agentes que te necesitan; nada si no hay ninguno. */
function NeedsYouBadge({ count, className = '' }: { count: number; className?: string }): React.JSX.Element | null {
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
  const servers = useStore((s) => s.servers)
  const windows = useStore((s) => s.isWindows())
  const addSpace = useStore((s) => s.addSpace)
  const removeSpace = useStore((s) => s.removeSpace)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const selectProject = useStore((s) => s.selectProject)
  const removeExternalProject = useStore((s) => s.removeExternalProject)
  const projectUsedAt = useStore((s) => s.projectUsedAt)
  const summaries = useStore(
    useShallow((s) => groupSummaries(s.agents, s.seenDone, s.spaces, s.projects, s.isWindows()))
  )

  // El store guarda el orden original; aquí se pinta por último uso (más reciente arriba).
  const sortedSpaces = useMemo(
    () => sortSpacesByUse(spaces, projectUsedAt, windows),
    [spaces, projectUsedAt, windows]
  )
  const sortedProjects = useMemo(
    () => sortProjectsByUse(projects, projectUsedAt, windows),
    [projects, projectUsedAt, windows]
  )

  return (
    <aside className="surface flex w-60 shrink-0 flex-col overflow-hidden border-r border-line bg-panel">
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
            className="mx-3 mt-1 w-[calc(100%-1.5rem)] rounded-md border border-dashed border-line px-2.5 py-2.5 text-left text-muted hover:border-accent/50 hover:bg-accent/5 hover:text-fg"
          >
            Añade una carpeta con tus repos
          </button>
        ) : (
          <ul className="flex flex-col gap-px px-1.5">
            {sortedSpaces.map((space) => {
              const active = space.id === activeSpaceId
              const summary = parseSummary(summaries[`s:${space.id}`])
              return (
                <li key={space.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => void setActiveSpace(space.id)}
                    className={`flex w-full items-center gap-2 rounded-md py-1.5 pr-8 pl-2.5 text-left ${
                      active ? 'select-bar edge-lit bg-raised text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                    }`}
                    title={space.path}
                    aria-current={active ? 'true' : undefined}
                  >
                    <GroupDot state={summary.state} />
                    <FolderIcon className={`size-3.5 shrink-0 ${active ? 'text-accent' : ''}`} />
                    <span className="truncate">{space.name}</span>
                    {/* El `pr-8` del botón deja sitio a la X de quitar: no se solapan. */}
                    <NeedsYouBadge count={summary.needYou} className="ml-auto" />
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
        <SectionHeader label="Repositorios" action={activeSpaceId ? <AddProjectMenu /> : undefined} />
        {!activeSpaceId ? (
          <p className="px-3 text-dim">Sin space activo.</p>
        ) : projectsLoading && projects.length === 0 ? (
          <p className="px-3 text-dim">Buscando repos…</p>
        ) : projectsError ? (
          <p className="px-3 text-danger">{projectsError}</p>
        ) : projects.length === 0 ? (
          <p className="px-3 text-dim">No hay repos git en este space.</p>
        ) : (
          <ul className="flex flex-col gap-px px-1.5">
            {sortedProjects.map((project) => {
              const selected = project.path === selectedProjectPath
              const summary = parseSummary(summaries[`p:${project.path}`])
              const projectServers = servers.filter((s) => samePath(s.config.projectPath, project.path, windows))
              return (
                <li key={project.path} className="group relative">
                  <button
                    type="button"
                    onClick={() => selectProject(project.path)}
                    className={`flex w-full items-center gap-2 rounded-md py-1.5 pl-2.5 text-left ${
                      project.isExternal ? 'pr-8' : 'pr-2'
                    } ${selected ? 'select-bar edge-lit bg-raised text-fg' : 'text-muted hover:bg-hover hover:text-fg'}`}
                    title={project.path}
                  >
                    <GroupDot state={summary.state} />
                    <span className="truncate">{project.name}</span>
                    {project.isSpaceRoot && <span className="text-[10px] text-dim">raíz</span>}
                    {project.isExternal && (
                      <span className="text-[10px] text-dim" title="Añadido desde fuera de la carpeta del space">
                        externo
                      </span>
                    )}
                    <span className="ml-auto flex shrink-0 items-center gap-1.5">
                      <NeedsYouBadge count={summary.needYou} />
                      <ServerDot servers={projectServers} />
                    </span>
                  </button>
                  {project.isExternal && (
                    <button
                      type="button"
                      onClick={() => void removeExternalProject(project)}
                      className="absolute top-1/2 right-2 hidden -translate-y-1/2 rounded p-0.5 text-dim group-hover:block hover:bg-hover hover:text-danger"
                      title="Quitar del space (no borra nada del disco)"
                      aria-label={`Quitar ${project.name} del space`}
                    >
                      <CloseIcon className="size-3" />
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <AgentsMiniList />
      <AccountFooter />
    </aside>
  )
}
