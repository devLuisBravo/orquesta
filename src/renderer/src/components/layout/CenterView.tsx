import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentStatus, MachineIconId, SetupTaskInfo } from '@shared/types'
import { selectedLayout, useStore } from '@renderer/state/store'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { settingsVisible, targetKey } from '@renderer/lib/settings/levels'
import {
  agentKey,
  findAgent,
  serverKey,
  showMachineGroups,
  type MachineAgent,
  type MachineServer
} from '@renderer/lib/machines'
import { baseName, errorBanner, isAlive } from '@renderer/lib/format'
import { STATE_STYLE, seenState, stateLabel, type VisibleState } from '@renderer/lib/agentState'
import { SERVER_STYLE, isServerActive } from '@renderer/lib/servers'
import { useNow } from '@renderer/lib/clock'
import { setupStatusText, setupTaskLabel } from '@renderer/lib/setup'
import { findAccount } from '@renderer/lib/account'
import { agentFeatures, agentProviderOf } from '@renderer/lib/providers'
import { clampPercent, CONTEXT_TOOLTIP } from '@renderer/lib/metrics'
import { agentColor, stateOutlineColor } from '@renderer/lib/agentColors'
import { paneIndex, paneRects, type CellRect, type Pane } from '@renderer/lib/panes'
import { nextMounted, sameList } from '@renderer/lib/terminalMounts'
import { CloseIcon, MaximizeIcon, PowerIcon, RestoreIcon, ServerIcon } from '../icons'
import { AgentColorPicker } from '../AgentColorPicker'
import { EffortBars } from '../EffortBars'
import { NewAgentButton } from '../NewAgentButton'
import { editAfterFocus, TitleEditor } from '../TitleEditor'
import { VoiceButton } from '../VoiceButton'
import { TerminalView } from '../terminal/TerminalView'
import { NewAgentAccountLine } from '../accounts/NewAgentAccountLine'
import { SettingsView } from '../settings/SettingsView'
import { AgentsView } from '../agentsView/AgentsView'
import { FocusView } from '../focus/FocusView'
import { DocsView } from '../docs/DocsView'
import { AgentGlyph } from '../ui/AgentGlyph'
import { Button, IconButton } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { Sky } from '../ui/Sky'
import { StateTag } from '../ui/StateTag'
import { Tooltip } from '../ui/Tooltip'
import { Where } from '../ui/Where'
import './terminals.css'

/**
 * Borde neutro y más claro del panel con foco: el foco no se confunde con un estado (los de color son te necesita,
 * error y listo) ni con el agente (su color va en su glifo).
 */
const FOCUSED_BORDER = 'color-mix(in srgb, var(--color-fg) 34%, transparent)'

/** Separación entre paneles (px a cada lado de la celda). */
const PANE_GAP = 3
/** Borde de cada panel (px). */
const PANE_BORDER = 1
/** Cabecera de un panel (`.tv-head`). */
const HEADER_HEIGHT = 40
/** Aviso de una línea bajo la cabecera (agente cerrado, error del servidor; `.tv-banner`). */
const BANNER_HEIGHT = 28

interface Inset {
  top: number
  right: number
  bottom: number
  left: number
}

/** Rectángulo de una celda (fracciones del área) reducido por `inset` (px), en CSS absoluto. */
function rectStyle(rect: CellRect, inset: Inset): React.CSSProperties {
  const pct = (value: number): string => `${value * 100}%`
  return {
    left: `calc(${pct(rect.left)} + ${inset.left}px)`,
    top: `calc(${pct(rect.top)} + ${inset.top}px)`,
    width: `calc(${pct(rect.width)} - ${inset.left + inset.right}px)`,
    height: `calc(${pct(rect.height)} - ${inset.top + inset.bottom}px)`
  }
}

const FRAME_INSET: Inset = { top: PANE_GAP, right: PANE_GAP, bottom: PANE_GAP, left: PANE_GAP }

/** Hueco de la terminal dentro del panel: debajo de la cabecera (y del aviso, si lo hay). */
function terminalInset(headerHeight: number): Inset {
  const side = PANE_GAP + PANE_BORDER
  return { top: side + headerHeight, right: side, bottom: side + 4, left: side }
}

function agentBanner(agent: MachineAgent): { text: string; error: boolean } | null {
  if (isAlive(agent.runtime.status)) return null
  if (agent.runtime.status === 'error') {
    return { text: errorBanner(agent.runtime.exitCode, agent.runtime.errorMessage), error: true }
  }
  return { text: 'El agente está cerrado. La salida sigue aquí para consultarla.', error: false }
}

function Banner({ text, error }: { text: string; error: boolean }): React.JSX.Element {
  return (
    <Tooltip content={text}>
      <div className={`tv-banner${error ? ' is-error' : ''}`} style={{ height: BANNER_HEIGHT }}>
        <span className="truncate">{text}</span>
      </div>
    </Tooltip>
  )
}

interface PaneControlsProps {
  index: number
  maximized: boolean
  /** Se puede cerrar el panel (el único panel de un agente volvería a aparecer solo). */
  closable: boolean
  title: string
}

function PaneControls({ index, maximized, closable, title }: PaneControlsProps): React.JSX.Element {
  const toggleMaximize = useStore((s) => s.toggleMaximize)
  const closePane = useStore((s) => s.closePane)
  const maxLabel = maximized ? 'Restaurar panel' : 'Maximizar panel'
  return (
    <>
      <IconButton label={`${maxLabel}: ${title}`} tip={maxLabel} onClick={() => toggleMaximize(index)}>
        {maximized ? <RestoreIcon className="size-3.5" /> : <MaximizeIcon className="size-3.5" />}
      </IconButton>
      {closable && (
        <IconButton label={`Cerrar panel: ${title}`} tip="Cerrar panel" onClick={() => closePane(index)}>
          <CloseIcon className="size-3.5" />
        </IconButton>
      )}
    </>
  )
}

/** Máquina (solo con varias) y repo del agente, para su cabecera; la rama va aparte (`Where`). */
function useAgentWhere(agent: MachineAgent): { machine: string | null; machineIcon: MachineIconId | null; repo: string } {
  const machine = useStore((s) =>
    showMachineGroups(s.machines) ? (s.machines.find((m) => m.machineId === agent.machineId) ?? null) : null
  )
  const repo = useStore(
    (s) =>
      s.projects.find((p) => p.machineId === agent.machineId && p.path === agent.record.projectPath)?.name ??
      baseName(agent.record.projectPath)
  )
  return { machine: machine?.name ?? null, machineIcon: machine?.icon ?? null, repo }
}

/**
 * Cabecera del panel de un agente: su glifo en su color, el nombre (clic para renombrar), el estado con forma y palabra
 * y, si caben, dónde está (repo y rama), modelo, contexto y esfuerzo. A la derecha, siempre visibles: dictar, color,
 * maximizar, cerrar el panel y cerrar el agente. Lo que no cabe tras el estado baja a una línea que no se ve: nunca se
 * corta a medias ni se sale del panel.
 */
function AgentPaneHeader({
  agent,
  state,
  focused,
  controls
}: {
  agent: MachineAgent
  state: VisibleState
  focused: boolean
  controls: PaneControlsProps
}): React.JSX.Element {
  const closeOrDismissAgent = useStore((s) => s.closeOrDismissAgent)
  const setAgentColor = useStore((s) => s.setAgentColor)
  const renameAgent = useStore((s) => s.renameAgent)
  const [editing, setEditing] = useState(false)
  const now = useNow()
  const where = useAgentWhere(agent)
  const { record, runtime } = agent
  const key = agentKey(agent)
  const label = stateLabel(state, runtime, now)
  const alive = isAlive(runtime.status)
  const color = agentColor(record)
  const recording = useStore((s) => s.recordingAgentId === key)
  const closeTitle = runtime.status === 'closing' ? 'Cerrando…' : alive ? 'Cerrar agente' : 'Quitar agente'
  // Su terminal captura el ratón (Grok): para seleccionar texto, Mayús.
  const mouseHint = alive && agentFeatures(agentProviderOf(record)).mouseHint
  const branch = record.branch ?? (record.worktree ? `worktree ${record.worktree.slug}` : null)

  return (
    <div className={`tv-head${focused ? ' is-focused' : ''}`} style={{ height: HEADER_HEIGHT }}>
      <AgentGlyph record={record} size="sm" />
      {editing ? (
        <TitleEditor
          initial={record.title}
          className="w-40 min-w-0 shrink py-0.5"
          onCommit={(title) => {
            setEditing(false)
            void renameAgent(key, title)
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <Tooltip content={`${record.title}\nClic para renombrar`}>
          <span
            className={`tv-name${alive ? '' : ' is-closed'}`}
            onClick={() => editAfterFocus(() => setEditing(true))}
          >
            {record.title}
          </span>
        </Tooltip>
      )}
      <StateTag state={state} label={label} className="tv-state" />
      <StateTag state={state} label={label} compact className="tv-state-compact" />
      {recording && <Chip tone="error">Grabando</Chip>}
      {/* Lo que quepa entero en una línea; lo demás baja a una segunda que no se ve. */}
      <div className="tv-meta">
        <Where
          address={{ machine: where.machine, machineIcon: where.machineIcon, space: null, repo: where.repo }}
          branch={branch}
          worktree={Boolean(record.worktree)}
          nowrap
          className="tv-where"
        />
        {runtime.model && (
          <Tooltip content={`Modelo: ${runtime.model}`}>
            <span className="tv-meta-i">{runtime.model}</span>
          </Tooltip>
        )}
        {runtime.contextPercent !== null && (
          <Tooltip content={CONTEXT_TOOLTIP}>
            <span className="tv-meta-i tabular-nums">contexto {Math.round(clampPercent(runtime.contextPercent))} %</span>
          </Tooltip>
        )}
        <span className="tv-meta-i flex h-4 items-center">
          <EffortBars level={runtime.effort ?? record.effort ?? null} size="sm" />
        </span>
        {mouseHint && (
          <Tooltip content="Su terminal captura el ratón">
            <span className="tv-meta-i">Selecciona con Mayús</span>
          </Tooltip>
        )}
      </div>
      <div className="tv-tools">
        <VoiceButton agentId={key} agentTitle={record.title} sizeClass="tv-voice" />
        <AgentColorPicker
          color={color}
          agentTitle={record.title}
          onChange={(next) => void setAgentColor(key, next)}
          sizeClass="size-7"
        />
        <PaneControls {...controls} />
        <IconButton
          label={`${closeTitle}: ${record.title}`}
          tip={closeTitle}
          disabled={runtime.status === 'closing'}
          onClick={() => void closeOrDismissAgent(key)}
          className="tv-power"
        >
          <PowerIcon className="size-3.5" />
        </IconButton>
      </div>
    </div>
  )
}

function ServerPaneHeader({
  server,
  focused,
  controls
}: {
  server: MachineServer
  focused: boolean
  controls: PaneControlsProps
}): React.JSX.Element {
  const stopServer = useStore((s) => s.stopServer)
  const restartServer = useStore((s) => s.restartServer)
  const startServer = useStore((s) => s.startServer)
  const openServer = useStore((s) => s.openServer)
  const { config, runtime } = server
  const key = serverKey(server)
  const style = SERVER_STYLE[runtime.status]
  const active = isServerActive(runtime.status)
  const word = style.label.charAt(0).toUpperCase() + style.label.slice(1)

  return (
    <div className={`tv-head${focused ? ' is-focused' : ''}`} style={{ height: HEADER_HEIGHT }}>
      <span className="tv-head-icon" aria-hidden>
        <ServerIcon className="size-4" />
      </span>
      <span className="tv-name">
        Servidor · {config.name}
        {runtime.port !== null && <span className="tv-port"> · :{runtime.port}</span>}
      </span>
      {runtime.status === 'error' ? (
        <Chip tone="error">{word}</Chip>
      ) : (
        <span className="ui-state tv-state" role="img" aria-label={style.label}>
          {word}
        </span>
      )}
      <div className="tv-meta" />
      <div className="tv-tools">
        {active ? (
          <>
            <Button size="sm" disabled={runtime.status === 'stopping'} onClick={() => void stopServer(key)}>
              Parar
            </Button>
            <Button size="sm" disabled={runtime.status === 'stopping'} onClick={() => void restartServer(key)}>
              Reiniciar
            </Button>
          </>
        ) : (
          <Button size="sm" onClick={() => void startServer(key)}>
            Levantar
          </Button>
        )}
        {runtime.port !== null && (
          <Button size="sm" variant="text" disabled={runtime.status !== 'up'} onClick={() => void openServer(key)}>
            Abrir
          </Button>
        )}
        <PaneControls {...controls} />
      </div>
    </div>
  )
}

function SetupHeader({ info }: { info: SetupTaskInfo }): React.JSX.Element {
  const backToAgent = useStore((s) => s.backToAgent)
  const account = useStore((s) => findAccount(s.accounts, info.accountId))
  const running = info.status === 'running'
  return (
    <div className="tv-setup">
      <StateTag state={running ? 'working' : 'done'} label={setupStatusText(info)} />
      <span className="truncate font-medium text-fg">
        {setupTaskLabel(info, account?.name ?? null, account?.provider)}
      </span>
      <Button size="sm" className="ml-auto" onClick={backToAgent}>
        Volver a las terminales
      </Button>
    </div>
  )
}

function Notice(): React.JSX.Element | null {
  const notice = useStore((s) => s.notice)
  const setNotice = useStore((s) => s.setNotice)
  if (!notice) return null
  return (
    <div className="tv-notice" role="alert">
      <span className="flex-1 select-text">{notice}</span>
      <IconButton label="Cerrar aviso" onClick={() => setNotice(null)}>
        <CloseIcon className="size-3.5" />
      </IconButton>
    </div>
  )
}

/**
 * Lo que muestra un panel, ya resuelto; null si su agente o servidor ya no existe. Del agente solo la clave y
 * el estado del proceso (decide si hay aviso): el panel se suscribe a su agente, así la rejilla no se
 * repinta con cada `agentUpdate`.
 */
type ResolvedPane = { kind: 'agent'; id: string; status: AgentStatus } | { kind: 'server'; server: MachineServer }

function resolvePane(
  pane: Pane,
  agentIds: string[],
  agentStatuses: AgentStatus[],
  servers: MachineServer[]
): ResolvedPane | null {
  if (pane.kind === 'agent') {
    const index = agentIds.indexOf(pane.id)
    const status = agentStatuses[index]
    return index !== -1 && status ? { kind: 'agent', id: pane.id, status } : null
  }
  const server = servers.find((s) => serverKey(s) === pane.id)
  return server ? { kind: 'server', server } : null
}

function headerHeight(resolved: ResolvedPane): number {
  // Igual que `agentBanner`: hay aviso si el agente no está vivo.
  const banner = resolved.kind === 'agent' ? !isAlive(resolved.status) : Boolean(resolved.server.runtime.errorMessage)
  return HEADER_HEIGHT + (banner ? BANNER_HEIGHT : 0)
}

function PaneFrame({
  index,
  resolved,
  rect,
  focused,
  maximized,
  closable
}: {
  index: number
  resolved: ResolvedPane
  rect: CellRect
  focused: boolean
  maximized: boolean
  closable: boolean
}): React.JSX.Element | null {
  const focusPane = useStore((s) => s.focusPane)
  const agent = useStore((s) =>
    resolved.kind === 'agent' ? (findAgent(s.agents, resolved.id) ?? null) : null
  )
  const seenSince = useStore((s) => (resolved.kind === 'agent' ? s.seenDone[resolved.id] : undefined))
  if (resolved.kind === 'agent' && !agent) return null
  const title = agent ? agent.record.title : resolved.kind === 'server' ? `Servidor ${resolved.server.config.name}` : ''
  const controls: PaneControlsProps = { index, maximized, closable, title }
  const state = agent ? seenState(agent.runtime, seenSince) : null
  // El borde es del estado: de color y doble (1 px más por fuera, en el hueco entre paneles) solo si el agente te
  // quiere decir algo (te necesita, error o listo); si no, neutro, más claro con el foco. El color del agente va en
  // su glifo.
  const outline = state ? STATE_STYLE[state].outline : null
  const borderColor = outline ? stateOutlineColor(outline) : focused ? FOCUSED_BORDER : 'var(--color-line)'
  const ring = outline ? `0 0 0 ${PANE_BORDER}px ${borderColor}` : undefined
  const banner = agent
    ? agentBanner(agent)
    : resolved.kind === 'server' && resolved.server.runtime.errorMessage
        ? { text: resolved.server.runtime.errorMessage, error: true }
        : null

  return (
    <section
      aria-label={title}
      data-state={state ?? undefined}
      className="tv-pane"
      style={{ ...rectStyle(rect, FRAME_INSET), border: `${PANE_BORDER}px solid ${borderColor}`, boxShadow: ring }}
      onMouseDown={() => focusPane(index)}
    >
      {agent && state ? (
        <AgentPaneHeader agent={agent} state={state} focused={focused} controls={controls} />
      ) : (
        resolved.kind === 'server' && <ServerPaneHeader server={resolved.server} focused={focused} controls={controls} />
      )}
      {banner && <Banner text={banner.text} error={banner.error} />}
    </section>
  )
}

/** Clave de una terminal del centro en la lista de montadas. */
function mountKey(pane: Pane): string {
  return `${pane.kind}:${pane.id}`
}

/**
 * Centro: rejilla de hasta seis paneles (agentes o salida de servidores) del proyecto seleccionado.
 * Solo están montadas las terminales de los paneles y unas pocas vistas hace poco (`lib/terminalMounts`), en un mismo
 * contenedor: las de un panel se colocan en el rectángulo de su celda y las demás quedan ocultas, sin recibir su
 * salida (al volver, piden lo que falta). Encima pueden ir los ajustes del proyecto o la terminal de una tarea de
 * bienvenida. En las vistas Foco y Agentes lo cubren todo: las terminales quedan ocultas y los ajustes abiertos no
 * pierden nada.
 */
export function CenterView(): React.JSX.Element {
  // Claves y estado del proceso (alineados por índice): lo único de los agentes que necesita la rejilla.
  const agentIds = useStore(useShallow((s) => s.agents.map(agentKey)))
  const agentStatuses = useStore(useShallow((s) => s.agents.map((a) => a.runtime.status)))
  const centerProc = useStore((s) => s.centerProc)
  const servers = useStore((s) => s.servers)
  const openedServerKeys = useStore((s) => s.openedServerKeys)
  const setupTasks = useStore((s) => s.setupTasks)
  const selected = useStore((s) => s.selectedProject)
  const local = useStore((s) => selected?.machineId === s.localMachineId)
  const layout = useStore(selectedLayout)
  const focusPane = useStore((s) => s.focusPane)
  const terminalEpoch = useStore((s) => s.terminalEpoch)
  const settingsFor = useSettingsStore((s) => s.openFor)
  const settingsWindows = useStore((s) => s.windowsOf(settingsFor?.machineId ?? s.localMachineId))
  // Foco y Agentes cubren la rejilla: las terminales siguen montadas pero ocultas.
  const focusMode = useStore((s) => s.centerMode === 'focus')
  const docsMode = useStore((s) => s.centerMode === 'docs')
  const agentsMode = useStore((s) => s.centerMode === 'agents') || focusMode || docsMode

  const setupList = Object.values(setupTasks)
  const viewedSetup =
    centerProc?.kind === 'setup' ? (setupList.find((t) => t.id === centerProc.id) ?? null) : null
  // Los ajustes se ven mientras siga seleccionado el repo desde el que se abrieron (los de la máquina, sin repo, también).
  const showSettings = settingsVisible(settingsFor, selected, settingsWindows)
  const covered = agentsMode || viewedSetup !== null || showSettings
  const mountedServers = servers.filter((s) => openedServerKeys.includes(serverKey(s)))

  // Montadas: las de los paneles y las vistas hace poco que aún existen (de la más reciente a la más vieja).
  // (Se guarda en el estado durante el render, el patrón de React para «lo de la vez anterior».)
  const [lastMounted, setLastMounted] = useState<string[]>([])
  const exists = (key: string): boolean =>
    key.startsWith('agent:')
      ? agentIds.includes(key.slice(6))
      : mountedServers.some((s) => `server:${serverKey(s)}` === key)
  const mountedList = nextMounted(lastMounted, layout.panes.map(mountKey), exists)
  if (!sameList(mountedList, lastMounted)) setLastMounted(mountedList)
  const mounted = new Set(mountedList)

  const resolved = layout.panes.map((pane) => resolvePane(pane, agentIds, agentStatuses, servers))
  const rects = paneRects(layout.panes.length, layout.maximized)
  const single = layout.panes.length === 1

  /** Dónde va la terminal de un panel; null = oculta. */
  function placement(pane: Pane): { index: number; style: React.CSSProperties } | null {
    if (covered) return null
    const index = paneIndex(layout, pane)
    const rect = index === -1 ? null : rects[index]
    const target = index === -1 ? null : resolved[index]
    if (!rect || !target) return null
    return { index, style: rectStyle(rect, terminalInset(headerHeight(target))) }
  }

  return (
    <main className="tv-center flex min-w-0 flex-1 flex-col">
      {viewedSetup && !agentsMode && <SetupHeader info={viewedSetup} />}

      <Notice />

      <div className="relative min-h-0 flex-1">
        {/* Rejilla con un margen alrededor: las celdas se miden sobre este contenedor. */}
        <div className="absolute inset-1">
        {layout.panes.map((pane, index) => {
          const target = resolved[index]
          const rect = rects[index]
          if (!target || !rect) return null
          return (
            <PaneFrame
              key={`${pane.kind}:${pane.id}`}
              index={index}
              resolved={target}
              rect={rect}
              focused={index === layout.focused}
              maximized={layout.maximized === index}
              closable={!(single && pane.kind === 'agent')}
            />
          )
        })}

        {agentIds.map((id, i) => {
          if (!mounted.has(mountKey({ kind: 'agent', id }))) return null
          const place = placement({ kind: 'agent', id })
          const status = agentStatuses[i]
          return (
            <TerminalView
              key={`agent:${id}:${terminalEpoch[id] ?? 0}`}
              kind="agent"
              id={id}
              visible={place !== null}
              rect={place?.style}
              focused={place !== null && place.index === layout.focused}
              onActivate={place ? () => focusPane(place.index) : undefined}
              alive={status === 'running'}
              closing={status === 'closing'}
            />
          )
        })}
        {mountedServers.map((server) => {
          const key = serverKey(server)
          if (!mounted.has(mountKey({ kind: 'server', id: key }))) return null
          const place = placement({ kind: 'server', id: key })
          return (
            <TerminalView
              key={`server:${key}`}
              kind="proc"
              id={key}
              visible={place !== null}
              rect={place?.style}
              focused={place !== null && place.index === layout.focused}
              onActivate={place ? () => focusPane(place.index) : undefined}
              alive={server.runtime.status === 'starting' || server.runtime.status === 'up'}
            />
          )
        })}
        </div>
        {setupList.map((task) => (
          <TerminalView
            key={`setup:${task.id}`}
            kind="proc"
            id={task.id}
            visible={!agentsMode && task.id === viewedSetup?.id}
            focused={!agentsMode && task.id === viewedSetup?.id}
            alive={task.status === 'running'}
          />
        ))}

        {showSettings && settingsFor && !viewedSetup && (
          <div className="absolute inset-0 z-20 bg-bg">
            <SettingsView
              key={targetKey(settingsFor.machineId, settingsFor.level)}
              target={settingsFor}
              onClose={() => useSettingsStore.getState().close()}
            />
          </div>
        )}

        {agentsMode && !focusMode && !docsMode && <AgentsView />}
        {docsMode && <DocsView />}
        {focusMode && <FocusView />}

        {!covered && layout.panes.length === 0 && (
          <div className="tv-empty">
            <Sky />
            <div className="tv-empty-in">
              {selected ? (
                <>
                  <h2>Este repo no tiene agentes abiertos</h2>
                  <div className="flex flex-col items-center gap-2">
                    <NewAgentButton project={selected} primary />
                    {local && <NewAgentAccountLine projectPath={selected.path} />}
                  </div>
                </>
              ) : (
                <p>Elige un repo en la columna izquierda.</p>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
