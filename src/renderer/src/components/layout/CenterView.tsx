import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentStatus, SetupTaskInfo } from '@shared/types'
import { selectedLayout, useStore } from '@renderer/state/store'
import { isSameProject, useSettingsStore } from '@renderer/state/settingsStore'
import { agentKey, findAgent, serverKey, type MachineAgent, type MachineServer } from '@renderer/lib/machines'
import { errorBanner, isAlive } from '@renderer/lib/format'
import { STATE_STYLE, seenState, stateLabel } from '@renderer/lib/agentState'
import { SERVER_STYLE, isServerActive } from '@renderer/lib/servers'
import { useNow } from '@renderer/lib/clock'
import { setupStatusText, setupTaskLabel } from '@renderer/lib/setup'
import { findAccount } from '@renderer/lib/account'
import { clampPercent, CONTEXT_TOOLTIP } from '@renderer/lib/metrics'
import { agentColor, agentColorMix } from '@renderer/lib/agentColors'
import { paneIndex, paneRects, type CellRect, type Pane } from '@renderer/lib/panes'
import { BranchIcon, CloseIcon, MaximizeIcon, PowerIcon, RestoreIcon } from '../icons'
import { AgentStateIcon } from '../AgentStateIcon'
import { AgentColorPicker } from '../AgentColorPicker'
import { EffortBars } from '../EffortBars'
import { NewAgentButton } from '../NewAgentButton'
import { editAfterFocus, TitleEditor } from '../TitleEditor'
import { VoiceButton } from '../VoiceButton'
import { TerminalView } from '../terminal/TerminalView'
import { NewAgentAccountLine } from '../accounts/NewAgentAccountLine'
import { SettingsView } from '../settings/SettingsView'
import { AgentsView } from '../agentsView/AgentsView'

const headerButton = 'rounded px-2 py-0.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-40'
const iconButton =
  'flex size-6 shrink-0 items-center justify-center rounded text-dim hover:bg-hover hover:text-fg disabled:opacity-40'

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
    <div
      className={`flex shrink-0 items-center truncate border-b border-line px-3 text-[11px] select-text ${
        error ? 'text-status-error' : 'text-dim'
      }`}
      style={{ height: BANNER_HEIGHT }}
      title={text}
    >
      <span className="truncate">{text}</span>
    </div>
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
      <button
        type="button"
        className={iconButton}
        onClick={() => toggleMaximize(index)}
        title={maxLabel}
        aria-label={`${maxLabel}: ${title}`}
      >
        {maximized ? <RestoreIcon className="size-3" /> : <MaximizeIcon className="size-3" />}
      </button>
      {closable && (
        <button
          type="button"
          className={iconButton}
          onClick={() => closePane(index)}
          title="Cerrar panel (sigue abierto)"
          aria-label={`Cerrar panel: ${title}`}
        >
          <CloseIcon className="size-3" />
        </button>
      )}
    </>
  )
}

function AgentPaneHeader({
  agent,
  focused,
  controls
}: {
  agent: MachineAgent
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
  const seenSince = useStore((s) => s.seenDone[key])
  const state = seenState(runtime, seenSince)
  const label = stateLabel(state, runtime, now)
  const alive = isAlive(runtime.status)
  const color = agentColor(record)
  const recording = useStore((s) => s.recordingAgentId === key)
  const closeTitle = runtime.status === 'closing' ? 'Cerrando…' : alive ? 'Cerrar agente' : 'Quitar agente'

  return (
    <div
      // @container: en paneles estrechos el título manda y lo secundario (estado, ctx, rama, modelo) se oculta.
      className="@container flex shrink-0 items-center gap-2 border-b border-line pr-1 pl-1.5"
      style={{
        height: HEADER_HEIGHT,
        backgroundColor: agentColorMix(color, focused ? 0.16 : 0.06),
        boxShadow: `inset 3px 0 0 ${agentColorMix(color, focused ? 1 : 0.55)}`
      }}
    >
      <AgentColorPicker
        color={color}
        agentTitle={record.title}
        onChange={(next) => void setAgentColor(key, next)}
      />
      <AgentStateIcon state={state} title={label} />
      {editing ? (
        <TitleEditor
          initial={record.title}
          className="w-40 py-0.5"
          onCommit={(title) => {
            setEditing(false)
            void renameAgent(key, title)
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <span
          className={`min-w-12 cursor-text truncate text-fg decoration-dim underline-offset-2 hover:underline ${
            alive ? '' : 'opacity-70'
          }`}
          title={`${record.title}
Clic para renombrar`}
          onClick={() => editAfterFocus(() => setEditing(true))}
        >
          {record.title}
        </span>
      )}
      <EffortBars level={runtime.effort ?? record.effort ?? null} size="sm" />
      <span className={`hidden min-w-0 truncate text-[11px] @2xs:block ${STATE_STYLE[state].text}`}>{label}</span>
      {recording && <span className="hidden shrink-0 text-[11px] text-danger @2xs:inline">🎙 grabando…</span>}
      {record.branch && (
        <span className="hidden min-w-0 items-center gap-1 text-[11px] text-dim @md:flex" title={record.branch}>
          <BranchIcon className="size-3 shrink-0" />
          <span className="truncate font-mono">{record.branch}</span>
        </span>
      )}
      {runtime.model && (
        <span className="hidden min-w-0 truncate font-mono text-[11px] text-dim @lg:inline" title={runtime.model}>
          {runtime.model}
        </span>
      )}
      {runtime.contextPercent !== null && (
        <span className="hidden shrink-0 text-[11px] text-dim tabular-nums @xs:inline" title={CONTEXT_TOOLTIP}>
          ctx {Math.round(clampPercent(runtime.contextPercent))}%
        </span>
      )}
      <div className="ml-auto flex shrink-0 items-center">
        <VoiceButton agentId={key} agentTitle={record.title} sizeClass="size-6" />
        <PaneControls {...controls} />
        <button
          type="button"
          disabled={runtime.status === 'closing'}
          onClick={() => void closeOrDismissAgent(key)}
          className={`${iconButton} hover:text-danger`}
          title={closeTitle}
          aria-label={`${closeTitle}: ${record.title}`}
        >
          <PowerIcon className="size-3" />
        </button>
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
      className={`@container flex shrink-0 items-center gap-2 border-b border-line pr-1 pl-3 ${focused ? 'bg-raised' : 'bg-panel'}`}
      style={{ height: HEADER_HEIGHT }}
    >
      <span
        className={`inline-block size-2 shrink-0 rounded-full ${style.dot}`}
        title={style.label}
      />
      <span className="min-w-0 truncate text-fg">
        Servidor · {config.name}
        {runtime.port !== null && ` · :${runtime.port}`}
      </span>
      <span className={`hidden shrink-0 text-[11px] @2xs:inline ${style.text}`}>{style.label}</span>
      <div className="ml-auto flex shrink-0 items-center gap-1">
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
  const accountName = useStore((s) => findAccount(s.accounts, info.accountId)?.name ?? null)
  const running = info.status === 'running'
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
      <span
        className={`inline-block size-2 shrink-0 rounded-full ${
          running ? 'bg-status-working' : 'bg-status-done'
        }`}
      />
      <span className="truncate text-fg">{setupTaskLabel(info, accountName)}</span>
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
  if (resolved.kind === 'agent' && !agent) return null
  const title = agent ? agent.record.title : resolved.kind === 'server' ? `Servidor ${resolved.server.config.name}` : ''
  const controls: PaneControlsProps = { index, maximized, closable, title }
  const color = agent ? agentColor(agent.record) : null
  const borderColor = color
    ? agentColorMix(color, focused ? 0.85 : 0.3)
    : focused
      ? 'var(--color-accent)'
      : 'var(--color-line)'
  const banner = agent
    ? agentBanner(agent)
    : resolved.kind === 'server' && resolved.server.runtime.errorMessage
        ? { text: resolved.server.runtime.errorMessage, error: true }
        : null

  return (
    <section
      aria-label={title}
      className="absolute flex flex-col rounded-sm bg-bg"
      style={{ ...rectStyle(rect, FRAME_INSET), border: `${PANE_BORDER}px solid ${borderColor}` }}
      onMouseDown={() => focusPane(index)}
    >
      {agent ? (
        <AgentPaneHeader agent={agent} focused={focused} controls={controls} />
      ) : (
        resolved.kind === 'server' && <ServerPaneHeader server={resolved.server} focused={focused} controls={controls} />
      )}
      {banner && <Banner text={banner.text} error={banner.error} />}
    </section>
  )
}

/**
 * Centro: rejilla de hasta seis paneles (agentes o salida de servidores) del proyecto seleccionado.
 * Todas las terminales siguen montadas en un mismo contenedor: las de un panel se colocan en el
 * rectángulo de su celda y las demás quedan ocultas. Encima pueden ir los ajustes del proyecto o la
 * terminal de una tarea de bienvenida. En la vista «Agentes», las tarjetas lo cubren todo: las terminales
 * siguen montadas pero ocultas (en pausa) y los ajustes abiertos no pierden nada.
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
  const agentsMode = useStore((s) => s.centerMode === 'agents')

  const setupList = Object.values(setupTasks)
  const viewedSetup =
    centerProc?.kind === 'setup' ? (setupList.find((t) => t.id === centerProc.id) ?? null) : null
  const showSettings = selected !== null && isSameProject(settingsFor, selected)
  const covered = agentsMode || viewedSetup !== null || showSettings
  const mountedServers = servers.filter((s) => openedServerKeys.includes(serverKey(s)))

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

        {showSettings && !viewedSetup && (
          <div className="absolute inset-0 z-20 bg-bg">
            <SettingsView
              key={`${selected.machineId}:${selected.path}`}
              project={selected}
              onClose={() => useSettingsStore.getState().close()}
            />
          </div>
        )}

        {agentsMode && <AgentsView />}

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
