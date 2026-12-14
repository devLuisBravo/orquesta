import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentStatus, SetupTaskInfo } from '@shared/types'
import { selectedLayout, useStore } from '@renderer/state/store'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { settingsVisible, targetKey } from '@renderer/lib/settings/levels'
import { agentKey, findAgent, serverKey, type MachineAgent, type MachineServer } from '@renderer/lib/machines'
import { errorBanner, isAlive } from '@renderer/lib/format'
import { STATE_STYLE, seenState, stateLabel, type VisibleState } from '@renderer/lib/agentState'
import { SERVER_STYLE, isServerActive } from '@renderer/lib/servers'
import { useNow } from '@renderer/lib/clock'
import { setupStatusText, setupTaskLabel } from '@renderer/lib/setup'
import { findAccount } from '@renderer/lib/account'
import { agentFeatures, agentProviderOf } from '@renderer/lib/providers'
import { clampPercent, CONTEXT_TOOLTIP } from '@renderer/lib/metrics'
import { agentColor, agentColorVar, stateOutlineColor } from '@renderer/lib/agentColors'
import { paneIndex, paneRects, type CellRect, type Pane } from '@renderer/lib/panes'
import { nextMounted, sameList } from '@renderer/lib/terminalMounts'
import { BranchIcon, CloseIcon, MaximizeIcon, PowerIcon, RestoreIcon } from '../icons'
import { StateDot } from '../StateDot'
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
import { Tooltip } from '../ui/Tooltip'

const headerButton = 'rounded px-2 py-0.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-40'
const iconButton =
  'flex size-6 shrink-0 items-center justify-center rounded text-dim hover:bg-hover hover:text-fg disabled:opacity-40'
/**
 * Botones de la cabecera de un panel: en paneles estrechos (menos de 20rem) no ocupan sitio y aparecen al pasar el
 * ratón por la cabecera o al llegar con el teclado (siguen en el orden del foco: ancho 0, no ocultos).
 */
const headerControls =
  'flex shrink-0 items-center @max-xs:w-0 @max-xs:overflow-hidden group-hover/header:w-auto group-focus-within/header:w-auto'
/**
 * Borde neutro y más claro del panel con foco: el foco no se confunde con un estado (los de color son te necesita,
 * error y listo) ni con el agente (su color va en el tinte de la cabecera).
 */
const FOCUSED_BORDER = 'color-mix(in srgb, var(--color-fg) 42%, transparent)'

/** Separación entre paneles (px a cada lado de la celda). */
const PANE_GAP = 2
/** Borde de cada panel (px). */
const PANE_BORDER = 1
/** Cabecera de un panel (`h-9`). */
const HEADER_HEIGHT = 36
/** Aviso de una línea bajo la cabecera (agente cerrado, error del servidor). */
const BANNER_HEIGHT = 24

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
  return { top: side + headerHeight, right: side, bottom: side, left: side }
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
      <div
        className={`flex shrink-0 items-center truncate border-b border-line px-3 text-[11px] select-text ${
          error ? 'text-status-error' : 'text-dim'
        }`}
        style={{ height: BANNER_HEIGHT }}
      >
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
      <Tooltip content={maxLabel}>
        <button
          type="button"
          className={iconButton}
          onClick={() => toggleMaximize(index)}
          aria-label={`${maxLabel}: ${title}`}
        >
          {maximized ? <RestoreIcon className="size-3" /> : <MaximizeIcon className="size-3" />}
        </button>
      </Tooltip>
      {closable && (
        <Tooltip content="Cerrar panel">
          <button
            type="button"
            className={iconButton}
            onClick={() => closePane(index)}
            aria-label={`Cerrar panel: ${title}`}
          >
            <CloseIcon className="size-3" />
          </button>
        </Tooltip>
      )}
    </>
  )
}

/**
 * Cabecera del panel de un agente, con el tinte de su color (más intenso con el foco): nombre y, detrás, el estado
 * (punto + palabra) y, si caben, esfuerzo, modelo, contexto y rama. El nombre manda: lo que no cabe tras él pasa a una
 * segunda línea oculta (nunca se corta a medias) y del estado queda solo el punto, con la palabra en su tooltip. El
 * selector de color aparece con los botones al pasar el ratón. Nada se sale del panel.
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
  const { record, runtime } = agent
  const key = agentKey(agent)
  const label = stateLabel(state, runtime, now)
  const alive = isAlive(runtime.status)
  const color = agentColor(record)
  const recording = useStore((s) => s.recordingAgentId === key)
  const closeTitle = runtime.status === 'closing' ? 'Cerrando…' : alive ? 'Cerrar agente' : 'Quitar agente'
  // Su terminal captura el ratón (Grok): para seleccionar texto, Mayús.
  const mouseHint = alive && agentFeatures(agentProviderOf(record)).mouseHint

  return (
    <div
      // @container: en paneles estrechos los botones solo aparecen con el ratón encima o con el foco.
      className={`group/header agent-tint @container flex shrink-0 items-center gap-1.5 overflow-hidden border-b ${
        focused ? 'is-active bg-raised' : 'bg-panel'
      } border-line pr-1 pl-3`}
      style={{ height: HEADER_HEIGHT, '--agent': agentColorVar(color) } as React.CSSProperties}
    >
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
            className={`min-w-12 cursor-text truncate text-fg decoration-dim underline-offset-2 hover:underline ${
              focused ? 'font-semibold' : ''
            } ${alive ? '' : 'opacity-70'}`}
            onClick={() => editAfterFocus(() => setEditing(true))}
          >
            {record.title}
          </span>
        </Tooltip>
      )}
      {/* Una sola línea: el punto siempre; detrás, lo que quepa entero (lo demás baja a una línea que no se ve). */}
      <div className="flex h-4 min-w-2 flex-1 basis-0 flex-wrap items-center gap-x-1.5 overflow-hidden text-[11px] leading-4">
        <Tooltip content={label}>
          <span role="img" aria-label={`Estado: ${label}`} className="flex h-4 shrink-0 items-center">
            <StateDot state={state} />
          </span>
        </Tooltip>
        <span aria-hidden className={`shrink-0 whitespace-nowrap ${STATE_STYLE[state].text}`}>
          {label}
        </span>
        {recording && <span className="shrink-0 whitespace-nowrap text-danger">🎙 grabando…</span>}
        <span className="ml-1.5 flex h-4 shrink-0 items-center">
          <EffortBars level={runtime.effort ?? record.effort ?? null} size="sm" />
        </span>
        {runtime.model && (
          <Tooltip content={`Modelo: ${runtime.model}`}>
            <span className="shrink-0 whitespace-nowrap text-dim">{runtime.model}</span>
          </Tooltip>
        )}
        {runtime.contextPercent !== null && (
          <Tooltip content={CONTEXT_TOOLTIP}>
            <span className="ml-1.5 shrink-0 whitespace-nowrap text-dim tabular-nums">
              ctx {Math.round(clampPercent(runtime.contextPercent))}%
            </span>
          </Tooltip>
        )}
        {mouseHint && (
          <Tooltip content="Su terminal captura el ratón">
            <span className="ml-1.5 shrink-0 whitespace-nowrap text-dim">Selecciona con Mayús</span>
          </Tooltip>
        )}
        {record.branch && (
          <Tooltip content={`Rama: ${record.branch}`}>
            <span className="ml-1.5 flex shrink-0 items-center gap-1 whitespace-nowrap text-dim">
              <BranchIcon className="size-3 shrink-0" />
              <span className="font-mono">{record.branch}</span>
            </span>
          </Tooltip>
        )}
      </div>
      <div className={headerControls}>
        {/* Su color: un cuadradito que solo aparece con el ratón encima (no se confunde con el punto del estado). */}
        <AgentColorPicker
          color={color}
          agentTitle={record.title}
          onChange={(next) => void setAgentColor(key, next)}
          sizeClass="size-6"
          className="opacity-0 group-hover/header:opacity-100 focus-visible:opacity-100"
        />
        <VoiceButton agentId={key} agentTitle={record.title} sizeClass="size-6" />
        <PaneControls {...controls} />
        <Tooltip content={closeTitle}>
          {/* En un span: deshabilitado (cerrándose), el botón no recibe el ratón y el tooltip no saldría. */}
          <span className="inline-flex">
            <button
              type="button"
              disabled={runtime.status === 'closing'}
              onClick={() => void closeOrDismissAgent(key)}
              className={`${iconButton} hover:text-danger`}
              aria-label={`${closeTitle}: ${record.title}`}
            >
              <PowerIcon className="size-3" />
            </button>
          </span>
        </Tooltip>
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

  return (
    <div
      className={`group/header @container flex shrink-0 items-center gap-2 overflow-hidden border-b border-line pr-1 pl-3 ${
        focused ? 'bg-raised' : 'bg-panel'
      }`}
      style={{ height: HEADER_HEIGHT }}
    >
      <Tooltip content={style.label}>
        <span role="img" aria-label={style.label} className={`inline-block size-2 shrink-0 rounded-full ${style.dot}`} />
      </Tooltip>
      <span className="min-w-0 truncate text-fg">
        Servidor · {config.name}
        {runtime.port !== null && ` · :${runtime.port}`}
      </span>
      <span className={`hidden shrink-0 text-[11px] @2xs:inline ${style.text}`}>{style.label}</span>
      <div className={`ml-auto gap-1 ${headerControls}`}>
        {active ? (
          <>
            <button
              type="button"
              className={headerButton}
              disabled={runtime.status === 'stopping'}
              onClick={() => void stopServer(key)}
            >
              Parar
            </button>
            <button
              type="button"
              className={headerButton}
              disabled={runtime.status === 'stopping'}
              onClick={() => void restartServer(key)}
            >
              Reiniciar
            </button>
          </>
        ) : (
          <button type="button" className={headerButton} onClick={() => void startServer(key)}>
            Levantar
          </button>
        )}
        {runtime.port !== null && (
          <button
            type="button"
            className={headerButton}
            disabled={runtime.status !== 'up'}
            onClick={() => void openServer(key)}
          >
            Abrir
          </button>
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
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
      <span
        className={`inline-block size-2 shrink-0 rounded-full ${
          running ? 'bg-status-working' : 'bg-status-done'
        }`}
      />
      <span className="truncate text-fg">{setupTaskLabel(info, account?.name ?? null, account?.provider)}</span>
      <span className="shrink-0 text-[11px] text-dim">{setupStatusText(info)}</span>
      <button type="button" className={`ml-auto ${headerButton}`} onClick={backToAgent}>
        Volver a las terminales
      </button>
    </div>
  )
}

function Notice(): React.JSX.Element | null {
  const notice = useStore((s) => s.notice)
  const setNotice = useStore((s) => s.setNotice)
  if (!notice) return null
  return (
    <div className="flex shrink-0 items-start gap-3 border-b border-danger/30 bg-danger/10 px-4 py-2 text-danger">
      <span className="flex-1 select-text">{notice}</span>
      <button
        type="button"
        onClick={() => setNotice(null)}
        className="rounded p-0.5 hover:bg-danger/20"
        aria-label="Cerrar aviso"
      >
        <CloseIcon className="size-3" />
      </button>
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
  // el tinte de la cabecera.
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
      className="absolute flex flex-col overflow-hidden rounded-sm bg-bg"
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
  const agentsMode = useStore((s) => s.centerMode === 'agents') || focusMode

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
    <main className="flex min-w-0 flex-1 flex-col bg-bg">
      {viewedSetup && !agentsMode && <SetupHeader info={viewedSetup} />}

      <Notice />

      <div className="relative min-h-0 flex-1">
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

        {agentsMode && !focusMode && <AgentsView />}
        {focusMode && <FocusView />}

        {!covered && layout.panes.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-dim">
            {selected ? (
              <>
                <span className="text-muted">Este repositorio no tiene agentes abiertos</span>
                <div className="flex flex-col items-center gap-1.5">
                  <NewAgentButton project={selected} />
                  {local && <NewAgentAccountLine projectPath={selected.path} />}
                </div>
              </>
            ) : (
              <span>Elige un repositorio en la columna izquierda.</span>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
