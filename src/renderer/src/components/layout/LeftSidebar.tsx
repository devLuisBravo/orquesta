import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { DevServerInfo, MachineInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { toggleMachineCollapsed } from '@renderer/state/remoteMachines'
import { displayState, mostUrgentState, STATE_STYLE, type SeenDone, type VisibleState } from '@renderer/lib/agentState'
import { needsYou } from '@renderer/lib/agentsView'
import { samePath, spaceOfProject } from '@renderer/lib/paths'
import { sortProjectsByUse, sortSpacesByUse, type UsedAt } from '@renderer/lib/recent'
import { projectServerState, SERVER_STYLE, type ProjectServerState } from '@renderer/lib/servers'
import { useNow } from '@renderer/lib/clock'
import {
  forAttention,
  groupByMachine,
  isMachineOffline,
  machineKey,
  machineTitle,
  orderMachines,
  showMachineGroups,
  spaceKey,
  usedAtOf,
  visibleSpaces,
  type MachineAgent,
  type MachineProject,
  type MachineSpace
} from '@renderer/lib/machines'
import { ChevronIcon, CloseIcon, FolderIcon, PlusIcon } from '../icons'
import { MachineKindIcon, MachineStatusDot } from '../MachineBadge'
import { Popover } from '../Popover'
import { NewProjectDialog } from '../dialogs/NewProjectDialog'
import { StatusDot } from '../StatusDot'
import { AccountFooter } from '../AccountFooter'
import { SpaceMenu } from '../accounts/SpaceMenu'

/** Estado más urgente de un grupo de agentes: naranja > rojo > verde > azul > verde apagado > gris. */
function groupState(agents: MachineAgent[], seenDone: SeenDone): VisibleState | null {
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

function summarize(agents: MachineAgent[], seenDone: SeenDone): string {
  return summaryKey({
    state: groupState(agents, seenDone),
    needYou: agents.filter(needsYou).length
  })
}

/**
 * Resumen (texto «estado|nº») de cada space (`s:<spaceKey>`) y repo (`p:<machineId|ruta>`). Cada agente cuenta en
 * un space de su máquina; los de las máquinas sin conexión no cuentan. Con `useShallow`, la columna solo se
 * repinta cuando cambia un punto o un contador, no con cada `agentUpdate`.
 */
function groupSummaries(
  agents: MachineAgent[],
  seenDone: SeenDone,
  spaces: MachineSpace[],
  projects: MachineProject[],
  windowsOf: (machineId: string) => boolean
): Record<string, string> {
  const bySpace = new Map<string, MachineAgent[]>()
  for (const agent of agents) {
    // Cada agente cuenta en el space que tiene su proyecto como externo o, si no, el más interior que lo contiene.
    const own = spaces.filter((s) => s.machineId === agent.machineId)
    const space = spaceOfProject(own, agent.record.projectPath, windowsOf(agent.machineId))
    if (!space) continue
    const key = spaceKey(space)
    const list = bySpace.get(key)
    if (list) list.push(agent)
    else bySpace.set(key, [agent])
  }
  const out: Record<string, string> = {}
  for (const space of spaces) out[`s:${spaceKey(space)}`] = summarize(bySpace.get(spaceKey(space)) ?? [], seenDone)
  for (const project of projects) {
    const windows = windowsOf(project.machineId)
    const inProject = agents.filter(
      (a) => a.machineId === project.machineId && samePath(a.record.projectPath, project.path, windows)
    )
    out[`p:${machineKey(project.machineId, project.path)}`] = summarize(inProject, seenDone)
  }
  return out
}

/** Spaces por último uso (más reciente arriba), cada máquina con sus rutas; las máquinas, en su orden. */
function sortSpaces(
  spaces: MachineSpace[],
  usedAt: UsedAt,
  machines: MachineInfo[],
  windowsOf: (machineId: string) => boolean
): MachineSpace[] {
  const ids = [...new Set([...orderMachines(machines).map((m) => m.machineId), ...spaces.map((s) => s.machineId)])]
  return ids.flatMap((machineId) =>
    sortSpacesByUse(
      spaces.filter((s) => s.machineId === machineId),
      usedAtOf(usedAt, machineId),
      windowsOf(machineId)
    )
  )
}

/**
 * Cabecera de una máquina en la columna (solo con más de una): tipo, nombre, punto de la conexión y, sin ella,
 * «sin conexión». Clic: pliega o despliega sus spaces. «＋»: añadir un space en esa máquina (en otra, con el
 * explorador de carpetas de su anfitrión); sin conexión, desactivado.
 */
function MachineHeader({
  machine,
  collapsed,
  onToggle,
  onAddSpace
}: {
  machine: MachineInfo
  collapsed: boolean
  onToggle(): void
  onAddSpace(): void
}): React.JSX.Element {
  const now = useNow()
  const offline = isMachineOffline(machine)
  return (
    <div className="flex h-6 items-center rounded-md hover:bg-hover">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={onToggle}
        title={machineTitle(machine, now)}
        className={`flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md pr-1 pl-3 text-left text-[11px] ${
          offline ? 'text-dim' : 'text-muted'
        }`}
      >
        <ChevronIcon className={`size-2.5 shrink-0 text-dim ${collapsed ? '' : 'rotate-90'}`} />
        <MachineKindIcon kind={machine.kind} className="size-3 text-dim" />
        <span className="min-w-0 truncate">{machine.name}</span>
        <MachineStatusDot machine={machine} />
        {offline && <span className="ml-auto shrink-0 text-[10px] text-dim">sin conexión</span>}
      </button>
      <button
        type="button"
        onClick={onAddSpace}
        disabled={offline}
        className="mr-1.5 rounded p-0.5 text-dim hover:bg-raised hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-dim"
        title={`Añadir space en ${machine.name} (una carpeta con varios repos)`}
        aria-label={`Añadir space en ${machine.name}`}
      >
        <PlusIcon className="size-3" />
      </button>
    </div>
  )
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
  const allSpaces = useStore((s) => s.spaces)
  const activeSpaceKey = useStore((s) => s.activeSpaceKey)
  const projects = useStore((s) => s.projects)
  const projectsLoading = useStore((s) => s.projectsLoading)
  const projectsError = useStore((s) => s.projectsError)
  const selected = useStore((s) => s.selectedProject)
  const servers = useStore((s) => s.servers)
  const machines = useStore((s) => s.machines)
  const windowsOf = useStore((s) => s.windowsOf)
  const addSpace = useStore((s) => s.addSpace)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const selectProject = useStore((s) => s.selectProject)
  const removeExternalProject = useStore((s) => s.removeExternalProject)
  const openAppSettings = useStore((s) => s.openAppSettings)
  const projectUsedAt = useStore((s) => s.projectUsedAt)
  const summaries = useStore(
    useShallow((s) =>
      groupSummaries(
        forAttention(s.agents, s.machines, s.localMachineId),
        s.seenDone,
        s.spaces,
        s.projects,
        s.windowsOf
      )
    )
  )
  // Sin los spaces que el usuario ocultó de una remota (`hiddenSpaces`).
  const spaces = useMemo(() => visibleSpaces(allSpaces, machines), [allSpaces, machines])
  const grouped = showMachineGroups(machines)

  // Los repos son del space activo, de una sola máquina.
  const projectsMachine = activeSpaceKey ? (spaces.find((s) => spaceKey(s) === activeSpaceKey)?.machineId ?? null) : null
  const projectsOffline = isMachineOffline(machines.find((m) => m.machineId === projectsMachine))
  const windows = projectsMachine ? windowsOf(projectsMachine) : false

  // El store guarda el orden original; aquí se pinta por último uso (más reciente arriba).
  const sortedSpaces = useMemo(
    () => sortSpaces(spaces, projectUsedAt, machines, windowsOf),
    [spaces, projectUsedAt, machines, windowsOf]
  )
  const sortedProjects = useMemo(
    () => sortProjectsByUse(projects, projectsMachine ? usedAtOf(projectUsedAt, projectsMachine) : {}, windows),
    [projects, projectUsedAt, projectsMachine, windows]
  )

  const spaceItem = (space: MachineSpace, indented: boolean, offline: boolean): React.JSX.Element => {
    const key = spaceKey(space)
    const active = key === activeSpaceKey
    const summary = parseSummary(summaries[`s:${key}`])
    const machine = indented ? machines.find((m) => m.machineId === space.machineId) : undefined
    const title = machine && !machine.isLocal ? `${machine.name}:${space.path}` : space.path
    return (
      <li key={key} className="group relative">
        <button
          type="button"
          disabled={offline}
          onClick={() => void setActiveSpace(key)}
          className={`flex w-full items-center gap-2 rounded-md py-1.5 pr-8 text-left ${indented ? 'pl-[30px]' : 'pl-2.5'} ${
            offline
              ? 'cursor-default text-dim'
              : active
                ? 'select-bar edge-lit bg-raised text-fg'
                : 'text-muted hover:bg-hover hover:text-fg'
          }`}
          title={offline ? `${title} · sin conexión` : title}
          aria-current={active ? 'true' : undefined}
        >
          <GroupDot state={summary.state} />
          <FolderIcon className={`size-3.5 shrink-0 ${active ? 'text-accent' : ''}`} />
          <span className="truncate">{space.name}</span>
          {/* El `pr-8` del botón deja sitio al ⋯ del space: no se solapan. */}
          <NeedsYouBadge count={summary.needYou} className="ml-auto" />
        </button>
        {!offline && <SpaceMenu space={space} />}
      </li>
    )
  }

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
        ) : grouped ? (
          <ul className="flex flex-col gap-1.5 px-1.5">
            {groupByMachine(sortedSpaces, (s) => s.machineId, machines, true).map(({ machine, items }) => {
              // Plegada o no se guarda en `machines.json`.
              const folded = machine.collapsed
              const offline = isMachineOffline(machine)
              return (
                <li key={machine.machineId}>
                  <MachineHeader
                    machine={machine}
                    collapsed={folded}
                    onToggle={() => void toggleMachineCollapsed(machine)}
                    onAddSpace={() => void addSpace(machine.machineId)}
                  />
                  {!folded && items.length > 0 && (
                    <ul aria-label={`Spaces de ${machine.name}`} className="flex flex-col gap-px">
                      {items.map((space) => spaceItem(space, true, offline))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        ) : (
          <ul className="flex flex-col gap-px px-1.5">{sortedSpaces.map((space) => spaceItem(space, false, false))}</ul>
        )}
        <button
          type="button"
          onClick={() => openAppSettings('machines')}
          className="mx-1.5 mt-1.5 flex w-[calc(100%-0.75rem)] items-center gap-1.5 rounded-md px-3 py-1 text-left text-[11px] text-dim hover:bg-hover hover:text-fg"
          title="Ajustes de la app → Máquinas"
        >
          <PlusIcon className="size-3" />
          Conectar máquina
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-line pt-2 pb-3">
        <SectionHeader
          label="Repositorios"
          action={activeSpaceKey && !projectsOffline ? <AddProjectMenu /> : undefined}
        />
        {!activeSpaceKey ? (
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
              const isSelected = selected?.machineId === project.machineId && project.path === selected.path
              const key = machineKey(project.machineId, project.path)
              const summary = parseSummary(summaries[`p:${key}`])
              const projectServers = servers.filter(
                (s) => s.machineId === project.machineId && samePath(s.config.projectPath, project.path, windows)
              )
              return (
                <li key={key} className="group relative">
                  <button
                    type="button"
                    onClick={() => selectProject({ machineId: project.machineId, path: project.path })}
                    className={`flex w-full items-center gap-2 rounded-md py-1.5 pl-2.5 text-left ${
                      project.isExternal ? 'pr-8' : 'pr-2'
                    } ${isSelected ? 'select-bar edge-lit bg-raised text-fg' : 'text-muted hover:bg-hover hover:text-fg'}`}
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
                  {project.isExternal && !projectsOffline && (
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

      <AccountFooter />
    </aside>
  )
}
