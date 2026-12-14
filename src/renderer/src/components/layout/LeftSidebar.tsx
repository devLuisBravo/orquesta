import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { hasConfigLevels } from '@shared/cascade'
import type { DevServerInfo, MachineInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { toggleMachineCollapsed } from '@renderer/state/remoteMachines'
import { displayState, type SeenDone } from '@renderer/lib/agentState'
import type { FocusShape } from '@renderer/lib/focus'
import { samePath, spaceOfProject } from '@renderer/lib/paths'
import { sortProjectsByUse, sortSpacesByUse, type UsedAt } from '@renderer/lib/recent'
import { projectServerState, type ProjectServerState } from '@renderer/lib/servers'
import { useNow } from '@renderer/lib/clock'
import {
  forAttention,
  groupByMachine,
  isMachineOffline,
  machineKey,
  orderMachines,
  PLATFORM_LABEL,
  showMachineGroups,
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
import { CloseIcon, DotsIcon, FolderIcon, GearIcon, HomeIcon, PanelLeftIcon, PlusIcon, ServerIcon } from '../icons'
import { StateShape } from '../focus/StateShape'
import { IconButton } from '../ui/Button'
import { MachineIcon } from '../ui/MachineIcon'
import { Tooltip } from '../ui/Tooltip'
import { Chevron } from '../ui/UiIcons'
import { Popover } from '../Popover'
import { NewProjectDialog } from '../dialogs/NewProjectDialog'
import { AccountFooter } from '../AccountFooter'
import { SpaceMenu } from '../accounts/SpaceMenu'
import { HealthIndicator } from '../health/HealthIndicator'
import './terminals.css'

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
      {path && <span className="font-mono text-[12px]">{path}</span>}
      {shown.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </span>
  )
}

/** Forma del estado de un grupo de agentes (la del más urgente); sin agentes, nada. Color solo en te necesita, error y listo. */
const DOT_SHAPE: Record<DotTone, FocusShape> = {
  error: 'error',
  needs: 'needs',
  done: 'done',
  work: 'working',
  wait: 'working'
}

function AttentionShape({ attention }: { attention: Attention }): React.JSX.Element {
  return (
    <span className="sb-shape" aria-hidden>
      {attention.dot && <StateShape shape={DOT_SHAPE[attention.dot]} size={14} />}
    </span>
  )
}

/** Contador de avisos (te necesitan + errores), del color del más urgente; nada si no hay ninguno. */
function AttentionBadge({ attention }: { attention: Attention }): React.JSX.Element | null {
  const tone = attentionTone(attention)
  if (!tone) return null
  return <span className={`sb-badge sb-badge--${tone}`}>{attentionCount(attention)}</span>
}

const SERVER_TEXT: Record<ProjectServerState, string> = {
  up: 'Servidor en marcha',
  starting: 'Servidor arrancando',
  error: 'Servidor con error'
}

/** Su servidor de desarrollo, si está en marcha: el icono (rojo si falló). */
function ServerMark({ state }: { state: ProjectServerState | null }): React.JSX.Element | null {
  if (!state) return null
  return (
    <span className={`sb-server${state === 'error' ? ' is-error' : ''}`} aria-label={SERVER_TEXT[state]} role="img">
      <ServerIcon className="size-3.5" />
    </span>
  )
}

/** Un botón deshabilitado no recibe el ratón: su tooltip va en un `<span>` que lo envuelve. */
function withTip(button: React.JSX.Element, disabled: boolean, wrapperClass = 'block'): React.JSX.Element {
  return disabled ? <span className={wrapperClass}>{button}</span> : button
}

// ── Máquinas y spaces ─────────────────────────────────────────────────────────────────────────────────────

const MENU_ITEM =
  'flex w-full items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-left text-[13px] text-fg hover:bg-fill-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent'

/**
 * «⋯» de una máquina: añadir un space en ella (en otra, con el explorador de carpetas de su anfitrión; sin conexión,
 * desactivado) y, si su anfitrión tiene ajustes por nivel, los ajustes de la máquina. Con una sola máquina va en la
 * cabecera de la columna.
 */
function MachineMenu({
  machine,
  onAddSpace,
  onOpenSettings
}: {
  machine: MachineInfo
  onAddSpace(): void
  onOpenSettings?: () => void
}): React.JSX.Element {
  const offline = isMachineOffline(machine)
  const menuLabel = `Opciones de la máquina ${machine.name}`
  return (
    <Popover
      label={menuLabel}
      triggerTitle="Añadir space y ajustes de la máquina"
      triggerAriaLabel={menuLabel}
      side="right"
      rootClassName="flex shrink-0"
      triggerClassName="sb-icon-btn"
      panelClassName="w-52"
      trigger={<DotsIcon className="size-3.5" />}
    >
      {(close) => (
        <div role="menu" aria-label={menuLabel} className="flex flex-col p-1.5">
          <button
            type="button"
            role="menuitem"
            disabled={offline}
            className={MENU_ITEM}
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
              className={MENU_ITEM}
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
  )
}

/**
 * Fila de una máquina (solo con varias): flecha de plegar, su icono del color de la conexión (el estado, en el
 * tooltip), nombre y una casita en la de esta ventana; plegada, la suma de los avisos de sus spaces. A la derecha, su
 * salud (si la manda) y su «⋯».
 */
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
  return (
    <div className="sb-row sb-machine">
      <Tooltip content={tip} side={TIP_SIDE}>
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={onToggle}
          className={`sb-hit${offline ? ' is-offline' : ''}`}
        >
          <span className="sb-chev" aria-hidden>
            <Chevron dir={collapsed ? 'right' : 'down'} size={12} />
          </span>
          <MachineIcon icon={machine.icon} tone={tone} size={15} />
          <span className="sb-label">{machine.name}</span>
          <span className="sr-only">, {MACHINE_TONE_LABEL[tone]}</span>
          {machine.isLocal && (
            <>
              <HomeIcon className="size-3 shrink-0 text-dim" />
              <span className="sr-only">, este equipo</span>
            </>
          )}
          {collapsed && (
            <span className="sb-end">
              <AttentionBadge attention={attention} />
            </span>
          )}
        </button>
      </Tooltip>
      <HealthIndicator machine={machine} />
      <MachineMenu machine={machine} onAddSpace={onAddSpace} onOpenSettings={onOpenSettings} />
    </div>
  )
}

/**
 * Un space: carpeta, nombre y avisos (el activo, con sus repos debajo); su «⋯» a la derecha.
 * Sin conexión, atenuado y sin acciones.
 */
function SpaceRow({
  space,
  machine,
  active,
  offline,
  attention,
  onSelect,
  children
}: {
  space: MachineSpace
  machine: MachineInfo | undefined
  active: boolean
  offline: boolean
  attention: Attention
  onSelect(): void
  /** Los repos del space activo, debajo. */
  children?: React.ReactNode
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
      className={`sb-hit sb-space-hit${offline ? ' is-offline' : ''}${active ? ' is-open' : ''}`}
      aria-current={active ? 'true' : undefined}
    >
      <FolderIcon className="size-3.5 shrink-0" />
      <span className="sb-label">{space.name}</span>
      <span className="sb-end">
        {!active && <AttentionBadge attention={attention} />}
      </span>
    </button>
  )
  return (
    <li>
      <div className="sb-row sb-space group relative">
        <Tooltip content={tip} side={TIP_SIDE}>
          {withTip(button, offline, 'flex min-w-0 flex-1')}
        </Tooltip>
        {!offline && <SpaceMenu space={space} />}
      </div>
      {children}
    </li>
  )
}

/** «Añadir repo» al final de los repos del space activo: crear uno nuevo o añadir una carpeta existente. */
function AddProjectMenu(): React.JSX.Element {
  const addExistingProject = useStore((s) => s.addExistingProject)
  const [creating, setCreating] = useState(false)
  return (
    <>
      <Popover
        label="Añadir repositorio"
        triggerTitle="Crear un repo o añadir una carpeta al space"
        triggerAriaLabel="Añadir repositorio"
        side="right"
        rootClassName="flex"
        triggerClassName="sb-add"
        panelClassName="w-56 p-1.5"
        trigger={
          <>
            <PlusIcon className="size-3.5 shrink-0" />
            Añadir repo
          </>
        }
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

/** Un repo del space activo: forma del estado de sus agentes, nombre, contador y su servidor; si es externo, «×». */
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
      lines={[project.isExternal ? 'Externo' : null, attentionText(attention), server ? SERVER_TEXT[server] : null]}
    />
  )
  return (
    <li className="sb-row sb-repo">
      <Tooltip content={tip} side={TIP_SIDE}>
        <button
          type="button"
          onClick={onSelect}
          className={`sb-hit sb-repo-hit${selected ? ' is-selected' : ''}`}
          aria-current={selected ? 'true' : undefined}
        >
          <AttentionShape attention={attention} />
          <span className="sb-label sb-repo-name">{project.name}</span>
          {project.isSpaceRoot && <span className="sb-tag">raíz</span>}
          {project.isExternal && <span className="sb-tag">externo</span>}
          <span className="sb-end">
            <AttentionBadge attention={attention} />
            <ServerMark state={server} />
          </span>
        </button>
      </Tooltip>
      {canRemove && (
        <IconButton label={`Quitar ${project.name} del space`} tip="Quitar del space" onClick={onRemove} className="sb-icon-btn">
          <CloseIcon className="size-3" />
        </IconButton>
      )}
    </li>
  )
}

// ── Columna ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Columna del «dónde» (Terminales y Agentes): árbol máquina › space › repo. La máquina, solo con varias (con una, su
 * salud y su «⋯» van en la cabecera); el space con su carpeta; los repos del space activo debajo de él, cada uno con la
 * forma del estado de sus agentes. Abajo, las cuentas y sus límites de 5 h y 7 d.
 */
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

  const machineSettings = (machine: MachineInfo): (() => void) | undefined =>
    hasConfigLevels(machine.hostCaps) && !isMachineOffline(machine)
      ? () =>
          useSettingsStore.getState().open({
            machineId: machine.machineId,
            level: { kind: 'machine' },
            levels: true,
            context: selected
          })
      : undefined

  /** Los repos del space activo, debajo de su fila. */
  const repoList = (
    <ul aria-label="Repositorios" className="sb-repos">
      {projectsLoading && projects.length === 0 ? (
        <li className="sb-note">Buscando repositorios…</li>
      ) : projectsError ? (
        <li className="sb-note is-error">{projectsError}</li>
      ) : projects.length === 0 ? (
        <li className="sb-note">No hay repositorios git en este space.</li>
      ) : (
        sortedProjects.map((project) => {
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
        })
      )}
      {!projectsOffline && (
        <li className="sb-row">
          <AddProjectMenu />
        </li>
      )}
    </ul>
  )

  const spaceRow = (space: MachineSpace, machine: MachineInfo | undefined, offline: boolean): React.JSX.Element => {
    const key = spaceKey(space)
    const active = key === activeSpaceKey
    return (
      <SpaceRow
        key={key}
        space={space}
        machine={machine}
        active={active}
        offline={offline}
        attention={attentionOfSpace(space)}
        onSelect={() => void setActiveSpace(key)}
      >
        {active && repoList}
      </SpaceRow>
    )
  }

  const emptySpaces = (
    <button type="button" onClick={() => void addSpace()} className="sb-empty">
      Añade una carpeta con tus repositorios
    </button>
  )

  // Con varias máquinas, el árbol máquina → spaces; con una, los spaces directamente. Mientras llega la lista de
  // máquinas, los spaces solos.
  const grouped = showMachineGroups(machines)
  const groups = grouped ? groupByMachine(sortedSpaces, (s) => s.machineId, machines, true) : []
  const onlyMachine = !grouped ? (machines[0] ?? null) : null

  if (collapsed) {
    // Plegada: una franja con el botón de desplegar y la salud de cada máquina.
    return (
      <aside className="sb sb--folded">
        <IconButton label="Desplegar panel izquierdo" tip="Desplegar panel" onClick={() => setCollapsed(false)}>
          <PanelLeftIcon className="size-4" />
        </IconButton>
        <div className="mt-2 flex flex-col items-center gap-1.5">
          {orderMachines(machines).map((machine) => (
            <HealthIndicator key={machine.machineId} machine={machine} />
          ))}
        </div>
      </aside>
    )
  }

  return (
    <aside className="sb">
      <div className="sb-head">
        <h2>Spaces</h2>
        {onlyMachine && (
          <>
            <HealthIndicator machine={onlyMachine} />
            <MachineMenu
              machine={onlyMachine}
              onAddSpace={() => void addSpace(onlyMachine.machineId)}
              onOpenSettings={machineSettings(onlyMachine)}
            />
          </>
        )}
        <IconButton label="Plegar panel izquierdo" tip="Plegar panel" onClick={() => setCollapsed(true)}>
          <PanelLeftIcon className="size-4" />
        </IconButton>
      </div>
      <nav aria-label="Máquinas y spaces" className="sb-tree">
        {!grouped ? (
          sortedSpaces.length === 0 ? (
            emptySpaces
          ) : (
            <ul aria-label={onlyMachine ? `Spaces de ${onlyMachine.name}` : 'Spaces'} className="sb-list">
              {sortedSpaces.map((space) => spaceRow(space, onlyMachine ?? undefined, false))}
            </ul>
          )
        ) : (
          <ul className="sb-list sb-machines">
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
                    onOpenSettings={machineSettings(machine)}
                  />
                  {!folded && items.length > 0 && (
                    <ul aria-label={`Spaces de ${machine.name}`} className="sb-list sb-nested">
                      {items.map((space) => spaceRow(space, machine, offline))}
                    </ul>
                  )}
                  {!folded && items.length === 0 && machine.isLocal && emptySpaces}
                </li>
              )
            })}
          </ul>
        )}
        <button type="button" onClick={() => openAppSettings('machines')} className="sb-add sb-connect">
          <PlusIcon className="size-3.5 shrink-0" />
          Conectar máquina
        </button>
      </nav>

      <AccountFooter />
    </aside>
  )
}
