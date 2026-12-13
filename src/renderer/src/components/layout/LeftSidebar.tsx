import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { hasConfigLevels } from '@shared/cascade'
import type { DevServerInfo, MachineInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { toggleMachineCollapsed } from '@renderer/state/remoteMachines'
import { displayState, STATE_STYLE, type SeenDone, type VisibleState } from '@renderer/lib/agentState'
import { samePath, spaceOfProject } from '@renderer/lib/paths'
import { sortProjectsByUse, sortSpacesByUse, type UsedAt } from '@renderer/lib/recent'
import { projectServerState, SERVER_STYLE, type ProjectServerState } from '@renderer/lib/servers'
import { useNow } from '@renderer/lib/clock'
import {
  forAttention,
  groupByMachine,
  isMachineOffline,
  machineKey,
  orderMachines,
  PLATFORM_LABEL,
  spaceKey,
  usedAtOf,
  visibleSpaces,
  type MachineAgent,
  type MachineProject,
  type MachineSpace
} from '@renderer/lib/machines'
import { MACHINE_TONE_LABEL, machineStatusText, machineTone } from '@renderer/lib/machineIcons'
import {
  attentionCount,
  attentionKey,
  attentionOf,
  attentionText,
  attentionTone,
  type DotTone,
  NO_ATTENTION,
  parseAttentionKey,
  sumAttention,
  type Attention
} from '@renderer/lib/sidebar'
import type { TooltipSide } from '@renderer/lib/tooltip'
import { ChevronIcon, CloseIcon, DotsIcon, FolderIcon, GearIcon, HomeIcon, PanelLeftIcon, PlusIcon } from '../icons'
import { MachineIcon } from '../ui/MachineIcon'
import { Tooltip } from '../ui/Tooltip'
import { Popover } from '../Popover'
import { NewProjectDialog } from '../dialogs/NewProjectDialog'
import { AccountFooter } from '../AccountFooter'
import { SpaceMenu } from '../accounts/SpaceMenu'
import { HealthIndicator } from '../health/HealthIndicator'

/** Los avisos (texto texto, ver `attentionKey`) de un grupo de agentes. */
function summarize(agents: MachineAgent[], seenDone: SeenDone): string {
  return attentionKey(attentionOf(agents.map((a) => displayState(a, seenDone))))
}

/**
 * Avisos (punto y contador) de cada space (`s:<spaceKey>`) y repositorio (`p:<machineId|ruta>`). Cada agente cuenta
 * en un space de su máquina; los de las máquinas sin conexión no cuentan. Con `useShallow`, la columna solo se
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

// ── Piezas ────────────────────────────────────────────────────────────────────────────────────────────────

/** Los tooltips de la columna salen a la derecha: no tapan las filas de debajo. */
const TIP_SIDE: TooltipSide = 'right'

/** Contenido de un tooltip: la ruta (mono) y líneas de texto; las vacías no salen. */
function TipContent({ path, lines }: { path?: string; lines: (string | null | false)[] }): React.JSX.Element {
  const shown = lines.filter((line): line is string => typeof line === 'string' && line !== '')
  return (
    <span className="flex flex-col gap-0.5">
      {path && <span className="font-mono text-[11px]">{path}</span>}
      {shown.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </span>
  )
}

/** Texto en una línea con `…`; si no cabe entero, el completo en un tooltip. */
function Truncated({ text, className = '' }: { text: string; className?: string }): React.JSX.Element {
  const [cut, setCut] = useState(false)
  return (
    <Tooltip content={cut ? text : null} side={TIP_SIDE}>
      <span
        className={`min-w-0 truncate ${className}`}
        onMouseEnter={(event) => setCut(event.currentTarget.scrollWidth > event.currentTarget.clientWidth + 1)}
      >
        {text}
      </span>
    </Tooltip>
  )
}

/** Título de un bloque: «Máquinas · nombre» (el nombre en el color del texto) y su acción a la derecha. */
function BlockHeader({
  label,
  parent,
  name,
  action
}: {
  label: string
  /** Nombre del padre, pequeño y atenuado delante del título: «self / Repositorios». */
  parent?: string | null
  name?: string | null
  action?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex h-8 items-center gap-2 px-3">
      <h2 className="flex min-w-0 flex-1 items-center gap-1 text-[12px] font-normal">
        {parent && <Truncated text={`${parent} /`} className="max-w-24 shrink text-[11px] text-dim" />}
        <span className="shrink-0 text-muted">{label}</span>
        {name && (
          <>
            <span className="shrink-0 text-dim" aria-hidden>
              ·
            </span>
            <Truncated text={name} className="font-medium text-fg" />
          </>
        )}
      </h2>
      {action}
    </div>
  )
}

// Mismas clases de punto que el resto de la app (`STATE_STYLE`).
const DOT_STATE: Record<DotTone, VisibleState> = {
  error: 'failed',
  needs: 'needs-input',
  done: 'done',
  work: 'working',
  wait: 'waiting'
}

/**
 * Punto de un grupo de agentes: rojo (error), naranja (te necesita), verde (listo sin ver), azul (trabajando; aro
 * hueco si esperan). Apagado: aro gris en un repositorio; en un space o una máquina plegada, nada (`hideOff`).
 */
function AttentionDot({ attention, hideOff = false }: { attention: Attention; hideOff?: boolean }): React.JSX.Element | null {
  if (!attention.dot && hideOff) return null
  const dot = attention.dot ? STATE_STYLE[DOT_STATE[attention.dot]].dot : 'border border-status-closed'
  return <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${dot}`} />
}

const BADGE_CLASS: Record<'needs' | 'error', string> = {
  needs: 'bg-status-needs-input/15 text-status-needs-input',
  error: 'bg-status-error/15 text-status-error'
}

/** Contador de avisos (te necesitan + errores), del color del más urgente; nada si no hay ninguno. */
function AttentionBadge({
  attention,
  className = ''
}: {
  attention: Attention
  className?: string
}): React.JSX.Element | null {
  const tone = attentionTone(attention)
  if (!tone) return null
  return (
    <span
      className={`shrink-0 rounded-full px-1.5 text-[10px] leading-4 tabular-nums ${BADGE_CLASS[tone]} ${className}`}
    >
      {attentionCount(attention)}
    </span>
  )
}

const SERVER_TEXT: Record<ProjectServerState, string> = {
  up: 'Servidor en marcha',
  starting: 'Servidor arrancando',
  error: 'Servidor con error'
}

function ServerDot({ state }: { state: ProjectServerState | null }): React.JSX.Element | null {
  if (!state) return null
  return (
    <span
      className={`inline-block size-1.5 shrink-0 rounded-full ${SERVER_STYLE[state].dot}`}
      aria-label={SERVER_TEXT[state]}
      role="img"
    />
  )
}

/** Un botón deshabilitado no recibe el ratón: su tooltip va en un `<span>` que lo envuelve. */
function withTip(button: React.JSX.Element, disabled: boolean, wrapperClass = 'block'): React.JSX.Element {
  return disabled ? <span className={wrapperClass}>{button}</span> : button
}

// ── Máquinas y spaces ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Fila de una máquina: flecha de plegar, icono del color de la conexión (el estado, en el tooltip), nombre y una casita
 * en la de esta ventana; plegada, la suma de los avisos de sus spaces. Pulso: su salud (CPU, GPU, RAM, disco y red), si
 * la manda. «⋯»: añadir un space en esa máquina (en otra, con el explorador de carpetas de su
 * anfitrión; sin conexión, desactivado) y, si su anfitrión tiene ajustes por nivel, los ajustes de la máquina.
 */
const MACHINE_MENU_ITEM =
  'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-muted hover:bg-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted'

function MachineRow({
  machine,
  collapsed,
  attention,
  onToggle,
  onAddSpace,
  onOpenSettings
}: {
  machine: MachineInfo
  collapsed: boolean
  attention: Attention
  onToggle(): void
  onAddSpace(): void
  /** Sin él (anfitrión sin ajustes por nivel o sin conexión), no hay ⚙. */
  onOpenSettings?: () => void
}): React.JSX.Element {
  const now = useNow()
  const offline = isMachineOffline(machine)
  const tone = machineTone(machine)
  const title = machine.platform ? `${machine.name} · ${PLATFORM_LABEL[machine.platform]}` : machine.name
  const tip = (
    <TipContent
      lines={[
        title,
        machine.isLocal && 'Este equipo',
        machineStatusText(machine, now),
        collapsed ? attentionText(attention) : null
      ]}
    />
  )
  const menuLabel = `Opciones de la máquina ${machine.name}`
  return (
    <div className="group/machine flex h-7 items-center gap-1 rounded-md pr-1 hover:bg-hover">
      <Tooltip content={tip} side={TIP_SIDE}>
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={onToggle}
          className={`flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md pl-1.5 text-left ${
            offline ? 'text-dim' : 'text-fg'
          }`}
        >
          <ChevronIcon className={`size-3 shrink-0 text-dim ${collapsed ? '' : 'rotate-90'}`} />
          <MachineIcon icon={machine.icon} tone={tone} />
          <span className="min-w-0 truncate font-medium">{machine.name}</span>
          <span className="sr-only">, {MACHINE_TONE_LABEL[tone]}</span>
          {machine.isLocal && (
            <>
              <HomeIcon className="size-3 shrink-0 text-dim" />
              <span className="sr-only">, este equipo</span>
            </>
          )}
          {collapsed && (
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              <AttentionBadge attention={attention} />
              <AttentionDot attention={attention} hideOff />
            </span>
          )}
        </button>
      </Tooltip>
      <HealthIndicator machine={machine} />
      <Popover
        label={menuLabel}
        triggerTitle="Añadir space y ajustes de la máquina"
        triggerAriaLabel={menuLabel}
        side="right"
        rootClassName="flex shrink-0"
        triggerClassName="flex size-5 items-center justify-center rounded text-dim hover:bg-raised hover:text-fg aria-expanded:bg-raised aria-expanded:text-fg"
        panelClassName="w-52"
        trigger={<DotsIcon className="size-3" />}
      >
        {(close) => (
          <div role="menu" aria-label={menuLabel} className="flex flex-col p-1.5">
            <button
              type="button"
              role="menuitem"
              disabled={offline}
              className={MACHINE_MENU_ITEM}
              onClick={() => {
                close()
                onAddSpace()
              }}
            >
              <PlusIcon className="size-3.5 shrink-0" />
              Añadir space
            </button>
            {onOpenSettings && (
              <button
                type="button"
                role="menuitem"
                className={MACHINE_MENU_ITEM}
                onClick={() => {
                  close()
                  onOpenSettings()
                }}
              >
                <GearIcon className="size-3.5 shrink-0" />
                Ajustes de la máquina
              </button>
            )}
          </div>
        )}
      </Popover>
    </div>
  )
}

/**
 * Un space bajo su máquina: carpeta (de acento si es el activo), nombre y avisos; su «⋯» al pasar el ratón. Sin
 * conexión, atenuado y sin acciones.
 */
function SpaceRow({
  space,
  machine,
  active,
  offline,
  attention,
  onSelect
}: {
  space: MachineSpace
  machine: MachineInfo | undefined
  active: boolean
  offline: boolean
  attention: Attention
  onSelect(): void
}): React.JSX.Element {
  const elsewhere = machine && !machine.isLocal ? `En ${machine.name}` : null
  const tip = (
    <TipContent path={space.path} lines={[elsewhere, offline ? 'Sin conexión' : null, attentionText(attention)]} />
  )
  const button = (
    <button
      type="button"
      disabled={offline}
      onClick={onSelect}
      className={`flex w-full items-center gap-2 rounded-md py-1.5 pr-8 pl-6 text-left ${
        offline
          ? 'cursor-default text-dim'
          : active
            ? 'select-bar edge-lit bg-raised text-fg'
            : 'text-muted hover:bg-hover hover:text-fg'
      }`}
      aria-current={active ? 'true' : undefined}
    >
      <FolderIcon className={`size-3.5 shrink-0 ${active && !offline ? 'text-accent' : ''}`} />
      <span className={`min-w-0 truncate ${active ? 'font-semibold' : ''}`}>{space.name}</span>
      {/* El `pr-8` del botón deja sitio al ⋯ del space: no se solapan. */}
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        <AttentionBadge attention={attention} />
        <AttentionDot attention={attention} hideOff />
      </span>
    </button>
  )
  return (
    <li className="group relative">
      <Tooltip content={tip} side={TIP_SIDE}>
        {withTip(button, offline)}
      </Tooltip>
      {!offline && <SpaceMenu space={space} />}
    </li>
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

/** Un repositorio del space activo: punto de estado, nombre, contador y su servidor; si es externo, «×» para quitarlo. */
function ProjectRow({
  project,
  selected,
  attention,
  servers,
  canRemove,
  onSelect,
  onRemove
}: {
  project: MachineProject
  selected: boolean
  attention: Attention
  servers: DevServerInfo[]
  canRemove: boolean
  onSelect(): void
  onRemove(): void
}): React.JSX.Element {
  const server = projectServerState(servers.map((s) => s.runtime.status))
  const tip = (
    <TipContent
      path={project.path}
      lines={[
        project.isExternal ? 'Externo: añadido desde fuera de la carpeta del space' : null,
        attentionText(attention),
        server ? SERVER_TEXT[server] : null
      ]}
    />
  )
  return (
    <li className="group relative">
      <Tooltip content={tip} side={TIP_SIDE}>
        <button
          type="button"
          onClick={onSelect}
          className={`flex w-full items-center gap-2 rounded-md py-1.5 pl-2.5 text-left ${
            project.isExternal ? 'pr-8' : 'pr-2'
          } ${selected ? 'select-bar edge-lit bg-raised text-fg' : 'text-muted hover:bg-hover hover:text-fg'}`}
          aria-current={selected ? 'true' : undefined}
        >
          <AttentionDot attention={attention} />
          <span className={`min-w-0 truncate ${selected ? 'font-semibold' : ''}`}>{project.name}</span>
          {project.isSpaceRoot && <span className="shrink-0 text-[10px] text-dim">raíz</span>}
          {project.isExternal && <span className="shrink-0 text-[10px] text-dim">externo</span>}
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            <AttentionBadge attention={attention} />
            <ServerDot state={server} />
          </span>
        </button>
      </Tooltip>
      {canRemove && (
        <Tooltip content="Quitar del space (no borra nada del disco)" side={TIP_SIDE}>
          <button
            type="button"
            onClick={onRemove}
            className="absolute top-1/2 right-2 hidden -translate-y-1/2 rounded p-0.5 text-dim group-hover:block hover:bg-hover hover:text-danger"
            aria-label={`Quitar ${project.name} del space`}
          >
            <CloseIcon className="size-3" />
          </button>
        </Tooltip>
      )}
    </li>
  )
}

// ── Columna ───────────────────────────────────────────────────────────────────────────────────────────────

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
  const collapsed = useStore((s) => s.leftCollapsed)
  const setCollapsed = useStore((s) => s.setLeftCollapsed)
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

  // Los repos son del space activo, de una sola máquina.
  const activeSpace = activeSpaceKey ? (spaces.find((s) => spaceKey(s) === activeSpaceKey) ?? null) : null
  const projectsMachine = activeSpace?.machineId ?? null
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

  const attentionOfSpace = (space: MachineSpace): Attention => parseAttentionKey(summaries[`s:${spaceKey(space)}`])

  const spaceRow = (space: MachineSpace, machine: MachineInfo | undefined, offline: boolean): React.JSX.Element => {
    const key = spaceKey(space)
    return (
      <SpaceRow
        key={key}
        space={space}
        machine={machine}
        active={key === activeSpaceKey}
        offline={offline}
        attention={attentionOfSpace(space)}
        onSelect={() => void setActiveSpace(key)}
      />
    )
  }

  const emptySpaces = (
    <button
      type="button"
      onClick={() => void addSpace()}
      className="mt-1 mb-1 ml-6 w-[calc(100%-1.5rem)] rounded-md border border-dashed border-line px-2.5 py-2 text-left text-muted hover:border-accent/50 hover:bg-accent/5 hover:text-fg"
    >
      Añade una carpeta con tus repositorios
    </button>
  )

  // Siempre el árbol máquina → spaces, también con una sola. Mientras llega la lista de máquinas, los spaces solos.
  const groups = groupByMachine(sortedSpaces, (s) => s.machineId, machines, true)

  if (collapsed) {
    // Plegada: una franja con el botón de desplegar y la salud de cada máquina.
    return (
      <aside className="surface flex w-10 shrink-0 flex-col items-center border-r border-line bg-panel pt-1.5">
        <Tooltip content="Desplegar panel" side={TIP_SIDE}>
          <button
            type="button"
            aria-label="Desplegar panel izquierdo"
            onClick={() => setCollapsed(false)}
            className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
          >
            <PanelLeftIcon className="size-3.5" />
          </button>
        </Tooltip>
        <div className="mt-2 flex flex-col items-center gap-1.5">
          {orderMachines(machines).map((machine) => (
            <HealthIndicator key={machine.machineId} machine={machine} />
          ))}
        </div>
      </aside>
    )
  }

  return (
    <aside className="surface flex w-60 shrink-0 flex-col overflow-hidden border-r border-line bg-panel">
      <BlockHeader
        label="Spaces"
        action={
          <Tooltip content="Plegar panel" side={TIP_SIDE}>
            <button
              type="button"
              aria-label="Plegar panel izquierdo"
              onClick={() => setCollapsed(true)}
              className="-mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
            >
              <PanelLeftIcon className="size-3.5" />
            </button>
          </Tooltip>
        }
      />
      <nav aria-label="Máquinas y spaces" className="max-h-[42%] shrink-0 overflow-y-auto pb-2">
        {groups.length === 0 ? (
          sortedSpaces.length === 0 ? (
            <div className="px-1.5">{emptySpaces}</div>
          ) : (
            <ul className="flex flex-col gap-px px-1.5">
              {sortedSpaces.map((space) => spaceRow(space, undefined, false))}
            </ul>
          )
        ) : (
          <ul className="flex flex-col gap-1.5 px-1.5">
            {groups.map(({ machine, items }) => {
              // Plegada o no se guarda en `machines.json` (la de esta ventana, en su `localCollapsed`).
              const folded = machine.collapsed
              const offline = isMachineOffline(machine)
              return (
                <li key={machine.machineId}>
                  <MachineRow
                    machine={machine}
                    collapsed={folded}
                    attention={folded ? sumAttention(items.map(attentionOfSpace)) : NO_ATTENTION}
                    onToggle={() => void toggleMachineCollapsed(machine)}
                    onAddSpace={() => void addSpace(machine.machineId)}
                    onOpenSettings={
                      hasConfigLevels(machine.hostCaps) && !offline
                        ? () =>
                            useSettingsStore.getState().open({
                              machineId: machine.machineId,
                              level: { kind: 'machine' },
                              levels: true,
                              context: selected
                            })
                        : undefined
                    }
                  />
                  {!folded && items.length > 0 && (
                    <ul
                      aria-label={`Spaces de ${machine.name}`}
                      // Guía vertical bajo la flecha; la fila seleccionada o con el ratón encima la tapa.
                      className="relative mt-px flex flex-col gap-px before:absolute before:inset-y-0 before:left-3 before:w-px before:bg-line"
                    >
                      {items.map((space) => spaceRow(space, machine, offline))}
                    </ul>
                  )}
                  {!folded && items.length === 0 && machine.isLocal && emptySpaces}
                </li>
              )
            })}
          </ul>
        )}
        <div className="px-1.5 pt-1">
          <Tooltip content="Conectar otra máquina · necesita Tailscale" side={TIP_SIDE}>
            <button
              type="button"
              onClick={() => openAppSettings('machines')}
              className="flex h-6 w-full items-center gap-1.5 rounded-md pr-3 pl-1.5 text-left text-[11px] text-dim hover:bg-hover hover:text-fg"
            >
              <PlusIcon className="size-3 shrink-0" />
              Conectar máquina
            </button>
          </Tooltip>
        </div>
      </nav>

      <section aria-label="Repositorios" className="min-h-0 flex-1 overflow-y-auto border-t border-line pt-1.5 pb-3">
        <BlockHeader
          label="Repositorios"
          parent={activeSpace?.name}
          action={activeSpaceKey && !projectsOffline ? <AddProjectMenu /> : undefined}
        />
        {!activeSpaceKey ? (
          <p className="px-3 text-dim">Sin space activo.</p>
        ) : projectsLoading && projects.length === 0 ? (
          <p className="px-3 text-dim">Buscando repositorios…</p>
        ) : projectsError ? (
          <p className="px-3 text-danger">{projectsError}</p>
        ) : projects.length === 0 ? (
          <p className="px-3 text-dim">No hay repositorios git en este space.</p>
        ) : (
          <ul className="flex flex-col gap-px px-1.5">
            {sortedProjects.map((project) => {
              const key = machineKey(project.machineId, project.path)
              return (
                <ProjectRow
                  key={key}
                  project={project}
                  selected={selected?.machineId === project.machineId && project.path === selected.path}
                  attention={parseAttentionKey(summaries[`p:${key}`])}
                  servers={servers.filter(
                    (s) => s.machineId === project.machineId && samePath(s.config.projectPath, project.path, windows)
                  )}
                  canRemove={project.isExternal && !projectsOffline}
                  onSelect={() => selectProject({ machineId: project.machineId, path: project.path })}
                  onRemove={() => void removeExternalProject(project)}
                />
              )
            })}
          </ul>
        )}
      </section>

      <AccountFooter />
    </aside>
  )
}
