import { useEffect, useState } from 'react'
import type { DevServerSuggestion } from '@shared/types'
import { selectedLayout, useStore } from '@renderer/state/store'
import { errorMessage, machineApi } from '@renderer/lib/api'
import { serverKey, type MachineServer, type ProjectRef } from '@renderer/lib/machines'
import { samePath } from '@renderer/lib/paths'
import { isServerActive, SERVER_STYLE } from '@renderer/lib/servers'
import { emptyServerForm, formFromConfig, formFromSuggestion, type ServerFormValues } from '@renderer/lib/serverForm'
import { useServerLogTail } from '@renderer/lib/serverLogs'
import { PlusIcon } from './icons'
import { ServerFormDialog } from './dialogs/ServerFormDialog'
import { OneLine } from './ui/OneLine'
import { Tooltip } from './ui/Tooltip'

/** Levanta (por su clave) y, si arrancó, abre sus logs en un panel al lado (no sustituye al agente que se ve). */
async function startAndShow(key: string): Promise<void> {
  const store = useStore.getState()
  await store.startServer(key)
  const info = useStore.getState().servers.find((s) => serverKey(s) === key)
  if (info && isServerActive(info.runtime.status)) store.openBeside({ kind: 'server', id: key })
}

/** Últimas líneas de la salida, en vivo mientras arranca o está arriba; se conservan si termina en error. */
function MiniLog({ serverId, lines }: { /** Clave del servidor. */ serverId: string; lines: string[] }): React.JSX.Element {
  const showInFocused = useStore((s) => s.showInFocused)
  return (
    <div className="mt-1.5 ml-4">
      <div className="overflow-hidden rounded bg-bg px-1.5 py-1 font-mono text-[10px] leading-snug text-dim select-text">
        {lines.length === 0 ? (
          <div className="italic">Sin salida todavía…</div>
        ) : (
          lines.map((line, i) => (
            <OneLine key={i} className="whitespace-pre" tip={<span className="font-mono whitespace-pre-wrap">{line}</span>}>
              {line}
            </OneLine>
          ))
        )}
      </div>
      <button
        type="button"
        onClick={() => showInFocused({ kind: 'server', id: serverId })}
        className="mt-0.5 rounded px-1 text-[11px] text-muted hover:bg-hover hover:text-fg"
      >
        Ver logs completos
      </button>
    </div>
  )
}

const actionClass = 'rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-hover hover:text-fg disabled:opacity-40'

function ServerItem({
  server,
  viewing,
  onEdit
}: {
  server: MachineServer
  viewing: boolean
  onEdit(): void
}): React.JSX.Element {
  const stopServer = useStore((s) => s.stopServer)
  const restartServer = useStore((s) => s.restartServer)
  const openServer = useStore((s) => s.openServer)
  const deleteServer = useStore((s) => s.deleteServer)
  const showServerLogs = useStore((s) => s.showServerLogs)
  const { config, runtime } = server
  const key = serverKey(server)
  const style = SERVER_STYLE[runtime.status]
  const active = isServerActive(runtime.status)
  const stopping = runtime.status === 'stopping'
  const failed = runtime.status === 'error'
  const liveLog = runtime.status === 'starting' || runtime.status === 'up'
  const logLines = useServerLogTail(key, liveLog || failed)
  const showMiniLog = liveLog || (failed && logLines.length > 0)

  return (
    <div className={`rounded border px-2.5 py-2 ${viewing ? 'border-accent/40 bg-raised' : 'border-line'}`}>
      <div className="flex items-center gap-2">
        <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${style.dot}`} />
        <span className="truncate text-fg">{config.name}</span>
        {runtime.port !== null && <span className="shrink-0 font-mono text-muted">:{runtime.port}</span>}
        <span className={`ml-auto shrink-0 text-[11px] ${style.text}`}>{style.label}</span>
      </div>
      <Tooltip
        content={
          <span className="font-mono">
            {config.cwd ? `${config.cwd} · ` : ''}
            {config.command}
          </span>
        }
        maxWidth={420}
      >
        <div className="mt-0.5 truncate pl-4 font-mono text-[11px] text-dim">
          {config.cwd ? `${config.cwd} · ` : ''}
          {config.command}
        </div>
      </Tooltip>
      {runtime.errorMessage && (
        <div className="mt-1 pl-4 text-[11px] break-words text-status-error select-text">{runtime.errorMessage}</div>
      )}
      {showMiniLog && <MiniLog serverId={key} lines={logLines} />}
      <div className="mt-1.5 flex flex-wrap gap-0.5 pl-3">
        {active ? (
          <>
            <button type="button" className={actionClass} disabled={stopping} onClick={() => void stopServer(key)}>
              Parar
            </button>
            <button
              type="button"
              className={actionClass}
              disabled={stopping}
              onClick={() => void restartServer(key)}
            >
              Reiniciar
            </button>
          </>
        ) : (
          <button type="button" className={actionClass} onClick={() => void startAndShow(key)}>
            Levantar
          </button>
        )}
        {runtime.port !== null && active && (
          <button
            type="button"
            className={actionClass}
            disabled={runtime.status !== 'up'}
            onClick={() => void openServer(key)}
          >
            Abrir
          </button>
        )}
        <button type="button" className={actionClass} onClick={() => showServerLogs(key)}>
          Logs
        </button>
        <button type="button" className={actionClass} disabled={stopping} onClick={onEdit}>
          Editar
        </button>
        <button
          type="button"
          className={`${actionClass} hover:text-danger`}
          disabled={stopping}
          onClick={() => void deleteServer(key)}
        >
          Borrar
        </button>
      </div>
    </div>
  )
}

/**
 * Proyecto sin servidores: detecta al abrir y ofrece «Levantar» con la primera propuesta (guarda, levanta
 * y abre los logs). Si hay varias, se puede elegir otra; si no hay ninguna, «Añadir manualmente».
 */
function QuickStart({
  project,
  detect,
  onAddManually
}: {
  project: ProjectRef
  detect: DetectState
  onAddManually(): void
}): React.JSX.Element {
  const saveServer = useStore((s) => s.saveServer)
  const [choice, setChoice] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const manual = (
    <button
      type="button"
      onClick={onAddManually}
      className="flex items-center justify-center gap-1 rounded border border-line py-1.5 text-muted hover:bg-hover hover:text-fg"
    >
      <PlusIcon className="size-3" />
      Añadir manualmente
    </button>
  )

  if (detect.status === 'idle' || detect.status === 'loading') {
    return <p className="px-1 py-1 text-dim">Buscando cómo arrancar este repositorio…</p>
  }
  if (detect.status === 'error' || detect.suggestions.length === 0) {
    return (
      <div className="flex flex-col gap-2 px-1 py-1">
        <p className="text-muted">No se detectó cómo arrancar este repositorio.</p>
        {detect.status === 'error' && <p className="text-[11px] text-danger select-text">{detect.message}</p>}
        {manual}
      </div>
    )
  }

  const suggestions = detect.suggestions
  const picked = suggestions[Math.min(choice, suggestions.length - 1)]

  async function launch(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const info = await saveServer(project.machineId, {
        projectPath: project.path,
        name: picked.name,
        command: picked.command,
        cwd: picked.cwd,
        port: picked.port,
        env: {}
      })
      await startAndShow(serverKey(info))
    } catch (err) {
      // Solo puede fallar el guardado: los fallos al levantar ya van a `notice`.
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-1.5 px-1 py-1">
      <Tooltip content="Guarda este comando como servidor del repositorio, lo levanta y abre sus logs">
        <button
          type="button"
          disabled={busy}
          onClick={() => void launch()}
          className="rounded border border-accent/40 bg-accent/10 py-2 text-accent hover:bg-accent/20 disabled:opacity-50"
        >
          {busy ? 'Levantando…' : 'Levantar'}
        </button>
      </Tooltip>
      <code className="block text-center text-[11px] break-all text-dim select-text">
        {picked.cwd ? `${picked.cwd} · ` : ''}
        {picked.command} · {picked.source}
        {picked.port !== null ? ` · :${picked.port}` : ''}
      </code>
      {suggestions.length > 1 && (
        <label className="flex items-center justify-center gap-1.5 text-[11px] text-dim">
          Otra opción…
          <select
            className="max-w-40 rounded border border-line bg-bg px-1 py-0.5 text-muted outline-none focus:border-accent/60"
            value={choice}
            disabled={busy}
            onChange={(e) => setChoice(Number(e.target.value))}
            aria-label="Otra opción para levantar"
          >
            {suggestions.map((s, i) => (
              <option key={`${s.source}-${s.command}-${i}`} value={i}>
                {s.cwd ? `${s.cwd} · ` : ''}
                {s.command}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <p className="text-[11px] text-danger select-text">{error}</p>}
      <button
        type="button"
        onClick={onAddManually}
        className="self-center rounded px-1.5 py-0.5 text-[11px] text-dim hover:bg-hover hover:text-fg"
      >
        Añadir manualmente
      </button>
    </div>
  )
}

type DetectState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'done'; suggestions: DevServerSuggestion[] }
  | { status: 'error'; message: string }

/** Pestaña «Servidor» del panel derecho: servidores del proyecto seleccionado. */
export function ServerPanel({
  project,
  projectName,
  disabled = false
}: {
  project: ProjectRef
  projectName: string
  /** Su máquina no está conectada: no se puede hacer nada. */
  disabled?: boolean
}): React.JSX.Element {
  const { machineId, path: projectPath } = project
  const allServers = useStore((s) => s.servers)
  const layout = useStore(selectedLayout)
  const windows = useStore((s) => s.windowsOf(machineId))
  const [form, setForm] = useState<{ values: ServerFormValues; running: boolean } | null>(null)
  const [detect, setDetect] = useState<DetectState>({ status: 'idle' })
  const servers = allServers.filter(
    (s) => s.machineId === machineId && samePath(s.config.projectPath, projectPath, windows)
  )

  async function runDetect(): Promise<void> {
    setDetect({ status: 'loading' })
    try {
      setDetect({ status: 'done', suggestions: await machineApi(machineId).servers.detect(projectPath) })
    } catch (err) {
      setDetect({ status: 'error', message: errorMessage(err) })
    }
  }

  // Sin servidores: se detecta al abrir la pestaña para ofrecer «Levantar» directamente.
  const empty = servers.length === 0
  // Mientras llega, `idle` se muestra como «Buscando…».
  useEffect(() => {
    if (!empty || disabled) return
    let cancelled = false
    machineApi(machineId)
      .servers.detect(projectPath)
      .then((suggestions) => {
        if (!cancelled) setDetect({ status: 'done', suggestions })
      })
      .catch((err: unknown) => {
        if (!cancelled) setDetect({ status: 'error', message: errorMessage(err) })
      })
    return () => {
      cancelled = true
    }
  }, [empty, disabled, machineId, projectPath])

  const addManually = (): void => setForm({ values: emptyServerForm(), running: false })

  if (disabled) return <p className="p-3 text-dim">Sin conexión con esta máquina.</p>

  if (empty) {
    return (
      <div className="flex flex-col gap-1.5 p-2">
        <QuickStart project={project} detect={detect} onAddManually={addManually} />
        {form && (
          <ServerFormDialog
            machineId={machineId}
            projectPath={projectPath}
            projectName={projectName}
            initial={form.values}
            running={form.running}
            onClose={() => setForm(null)}
          />
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1.5 p-2">
      {servers.map((server) => (
          <ServerItem
            key={serverKey(server)}
            server={server}
            viewing={layout.panes.some((p) => p.kind === 'server' && p.id === serverKey(server))}
            onEdit={() =>
              setForm({ values: formFromConfig(server.config), running: isServerActive(server.runtime.status) })
            }
          />
        ))}

      <div className="mt-1 flex gap-1.5">
        <button
          type="button"
          onClick={addManually}
          className="flex flex-1 items-center justify-center gap-1 rounded border border-line py-1.5 text-muted hover:bg-hover hover:text-fg"
        >
          <PlusIcon className="size-3" />
          Añadir
        </button>
        <Tooltip content="Buscar comandos de desarrollo en el repo. No ejecuta nada.">
          <button
            type="button"
            disabled={detect.status === 'loading'}
            onClick={() => void runDetect()}
            className="flex-1 rounded border border-line py-1.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-50"
          >
            {detect.status === 'loading' ? 'Detectando…' : 'Detectar'}
          </button>
        </Tooltip>
      </div>

      {detect.status === 'error' && <p className="px-1 text-danger select-text">{detect.message}</p>}
      {detect.status === 'done' && (
        <div className="mt-1 flex flex-col gap-1">
          <h3 className="px-1 pt-1 text-[12px] text-muted">Propuestas</h3>
          {detect.suggestions.length === 0 ? (
            <p className="px-1 text-dim">No se encontró ningún comando de desarrollo.</p>
          ) : (
            detect.suggestions
              // Las que ya están configuradas (misma subcarpeta y comando) no se vuelven a proponer.
              .filter((s) => !servers.some((c) => c.config.cwd === s.cwd && c.config.command === s.command))
              .map((s, i) => (
              <div key={`${s.source}-${s.command}-${i}`} className="rounded border border-dashed border-line px-2.5 py-2">
                <div className="flex items-center gap-2">
                  <span className="truncate text-fg">{s.name}</span>
                  {s.port !== null && <span className="font-mono text-muted">:{s.port}</span>}
                  <button
                    type="button"
                    onClick={() => setForm({ values: formFromSuggestion(s), running: false })}
                    className="ml-auto shrink-0 rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-accent/10"
                  >
                    Añadir
                  </button>
                </div>
                <code className="mt-0.5 block text-[11px] break-all text-muted select-text">
                  {s.cwd ? `${s.cwd} · ` : ''}
                  {s.command}
                </code>
                <div className="mt-0.5 text-[10px] text-dim">{s.source}</div>
              </div>
            ))
          )}
        </div>
      )}

      {form && (
        <ServerFormDialog
          machineId={machineId}
          projectPath={projectPath}
          projectName={projectName}
          initial={form.values}
          running={form.running}
          onClose={() => setForm(null)}
        />
      )}
    </div>
  )
}
