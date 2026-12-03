import type { AgentInfo, DevServerInfo, SetupTaskInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { errorBanner, isAlive } from '@renderer/lib/format'
import { STATE_STYLE, stateLabel, visibleState } from '@renderer/lib/agentState'
import { SERVER_STYLE, isServerActive } from '@renderer/lib/servers'
import { useNow } from '@renderer/lib/clock'
import { SETUP_TASK_LABEL, setupStatusText } from '@renderer/lib/setup'
import { BranchIcon, CloseIcon, PlusIcon } from '../icons'
import { StatusDot } from '../StatusDot'
import { TerminalView } from '../terminal/TerminalView'

const headerButton = 'rounded px-2 py-0.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-40'

function AgentHeader({ agent }: { agent: AgentInfo }): React.JSX.Element {
  const closeOrDismissAgent = useStore((s) => s.closeOrDismissAgent)
  const now = useNow()
  const { record, runtime } = agent
  const state = visibleState(runtime)
  const label = stateLabel(state, runtime, now)
  const alive = isAlive(runtime.status)
  const closeTitle = runtime.status === 'closing' ? 'Cerrando…' : alive ? 'Cerrar agente' : 'Quitar agente'

  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
      <StatusDot state={state} title={label} />
      <span className={`truncate text-fg ${alive ? '' : 'opacity-70'}`} title={record.projectPath}>
        {record.title}
      </span>
      <span className={`shrink-0 text-[11px] ${STATE_STYLE[state].text}`}>{label}</span>
      {record.branch && (
        <span className="flex min-w-0 items-center gap-1 text-[11px] text-dim" title={record.branch}>
          <BranchIcon className="size-3 shrink-0" />
          <span className="truncate">{record.branch}</span>
        </span>
      )}
      {runtime.model && (
        <span className="min-w-0 truncate text-[11px] text-dim" title={runtime.model}>
          {runtime.model}
        </span>
      )}
      <button
        type="button"
        disabled={runtime.status === 'closing'}
        onClick={() => void closeOrDismissAgent(record.id)}
        className="ml-auto shrink-0 rounded p-1 text-dim hover:bg-hover hover:text-fg disabled:opacity-40"
        title={closeTitle}
        aria-label={`${closeTitle}: ${record.title}`}
      >
        <CloseIcon className="size-3" />
      </button>
    </div>
  )
}

function ServerHeader({ server }: { server: DevServerInfo }): React.JSX.Element {
  const stopServer = useStore((s) => s.stopServer)
  const restartServer = useStore((s) => s.restartServer)
  const startServer = useStore((s) => s.startServer)
  const openServer = useStore((s) => s.openServer)
  const backToAgent = useStore((s) => s.backToAgent)
  const { config, runtime } = server
  const style = SERVER_STYLE[runtime.status]
  const active = isServerActive(runtime.status)

  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
      <span
        className={`inline-block size-2 shrink-0 rounded-full ${style.dot} ${style.pulse ? 'status-pulse' : ''}`}
        title={style.label}
      />
      <span className="truncate text-fg">
        Servidor · {config.name}
        {runtime.port !== null && ` · :${runtime.port}`}
      </span>
      <span className={`shrink-0 text-[11px] ${style.text}`}>{style.label}</span>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {active ? (
          <>
            <button
              type="button"
              className={headerButton}
              disabled={runtime.status === 'stopping'}
              onClick={() => void stopServer(config.id)}
            >
              Parar
            </button>
            <button
              type="button"
              className={headerButton}
              disabled={runtime.status === 'stopping'}
              onClick={() => void restartServer(config.id)}
            >
              Reiniciar
            </button>
          </>
        ) : (
          <button type="button" className={headerButton} onClick={() => void startServer(config.id)}>
            Levantar
          </button>
        )}
        {runtime.port !== null && (
          <button
            type="button"
            className={headerButton}
            disabled={runtime.status !== 'up'}
            onClick={() => void openServer(config.id)}
          >
            Abrir
          </button>
        )}
        <button type="button" className={headerButton} onClick={backToAgent}>
          Volver al agente
        </button>
      </div>
    </div>
  )
}

function SetupHeader({ info }: { info: SetupTaskInfo }): React.JSX.Element {
  const backToAgent = useStore((s) => s.backToAgent)
  const running = info.status === 'running'
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
      <span
        className={`inline-block size-2 shrink-0 rounded-full ${
          running ? 'status-pulse bg-status-working' : 'bg-status-done'
        }`}
      />
      <span className="truncate text-fg">{SETUP_TASK_LABEL[info.task]}</span>
      <span className="shrink-0 text-[11px] text-dim">{setupStatusText(info)}</span>
      <button type="button" className={`ml-auto ${headerButton}`} onClick={backToAgent}>
        Volver al agente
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
 * Centro sin pestañas: el agente activo del proyecto seleccionado o, si se pidió, la terminal de un
 * servidor o de una tarea de bienvenida. Todas las terminales siguen montadas (ocultas las demás).
 */
export function CenterView(): React.JSX.Element {
  const agents = useStore((s) => s.agents)
  const activeAgentId = useStore((s) => s.activeAgentId)
  const centerProc = useStore((s) => s.centerProc)
  const servers = useStore((s) => s.servers)
  const openedServerIds = useStore((s) => s.openedServerIds)
  const setupTasks = useStore((s) => s.setupTasks)
  const selectedProjectPath = useStore((s) => s.selectedProjectPath)
  const openNewAgent = useStore((s) => s.openNewAgent)

  const setupList = Object.values(setupTasks).filter((t): t is SetupTaskInfo => t !== undefined)
  const viewedServer =
    centerProc?.kind === 'server' ? (servers.find((s) => s.config.id === centerProc.id) ?? null) : null
  const viewedSetup =
    centerProc?.kind === 'setup' ? (setupList.find((t) => t.id === centerProc.id) ?? null) : null
  const showingProc = viewedServer !== null || viewedSetup !== null
  const active = showingProc ? null : (agents.find((a) => a.record.id === activeAgentId) ?? null)
  const mountedServers = servers.filter((s) => openedServerIds.includes(s.config.id))

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-bg">
      {viewedServer && <ServerHeader server={viewedServer} />}
      {viewedSetup && <SetupHeader info={viewedSetup} />}
      {active && <AgentHeader agent={active} />}

      <Notice />

      {active && !isAlive(active.runtime.status) && (
        <div
          className={`shrink-0 border-b border-line px-4 py-1.5 text-[11px] ${
            active.runtime.status === 'error' ? 'text-status-error' : 'text-dim'
          }`}
        >
          {active.runtime.status === 'error'
            ? errorBanner(active.runtime.exitCode, active.runtime.errorMessage)
            : 'El agente está cerrado. La salida sigue aquí para consultarla.'}
        </div>
      )}
      {viewedServer?.runtime.errorMessage && (
        <div className="shrink-0 border-b border-line px-4 py-1.5 text-[11px] text-status-error select-text">
          {viewedServer.runtime.errorMessage}
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {agents.map((agent) => (
          <TerminalView
            key={`agent:${agent.record.id}`}
            kind="agent"
            id={agent.record.id}
            visible={agent.record.id === active?.record.id}
            alive={agent.runtime.status === 'running'}
            closing={agent.runtime.status === 'closing'}
          />
        ))}
        {mountedServers.map((server) => (
          <TerminalView
            key={`server:${server.config.id}`}
            kind="proc"
            id={server.config.id}
            visible={server.config.id === viewedServer?.config.id}
            alive={server.runtime.status === 'starting' || server.runtime.status === 'up'}
          />
        ))}
        {setupList.map((task) => (
          <TerminalView
            key={`setup:${task.id}`}
            kind="proc"
            id={task.id}
            visible={task.id === viewedSetup?.id}
            alive={task.status === 'running'}
          />
        ))}

        {!showingProc && !active && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-dim">
            {selectedProjectPath ? (
              <>
                <span className="text-muted">Este proyecto no tiene agentes abiertos</span>
                <button
                  type="button"
                  onClick={() => openNewAgent(selectedProjectPath)}
                  className="flex items-center gap-2 rounded border border-accent/40 bg-accent/10 px-4 py-2 text-accent hover:bg-accent/20"
                >
                  <PlusIcon />
                  Nuevo agente
                </button>
              </>
            ) : (
              <span>Elige un proyecto en la columna izquierda.</span>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
