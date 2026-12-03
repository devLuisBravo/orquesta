import { useState } from 'react'
import type { AgentRecord } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { archivedOf, dormantOf, shortDate } from '@renderer/lib/history'
import { agentColor, agentColorVar } from '@renderer/lib/agentColors'
import { useNow } from '@renderer/lib/clock'
import { BranchIcon, ChevronIcon, MoonIcon } from './icons'

const smallButton =
  'rounded border border-line px-1.5 py-0.5 text-[11px] text-muted hover:bg-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50'

/** Rama o worktree del registro, para una línea. */
function whereText(record: AgentRecord): string | null {
  if (record.worktree) return record.branch ?? `worktree ${record.worktree.slug}`
  return record.branch
}

function HistoryCard({
  record,
  now,
  children
}: {
  record: AgentRecord
  now: number
  children: React.ReactNode
}): React.JSX.Element {
  const where = whereText(record)
  const date = shortDate(record.archivedAt ?? record.createdAt, now)
  return (
    <div className="flex overflow-hidden rounded border border-line opacity-70 hover:opacity-100 focus-within:opacity-100">
      <span className="w-1 shrink-0" style={{ backgroundColor: agentColorVar(agentColor(record)) }} aria-hidden />
      <div className="min-w-0 flex-1 px-2 py-1.5">
        <div className="flex items-center gap-1.5">
          <MoonIcon className="size-3 shrink-0 text-dim" />
          <span className="truncate text-fg" title={record.title}>
            {record.title}
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-2 pl-[18px] text-[11px] text-dim">
          {where && (
            <span
              className="flex min-w-0 items-center gap-1"
              title={record.worktree ? `${where}\n${record.worktree.path}` : where}
            >
              <BranchIcon className="size-3 shrink-0" />
              <span className="truncate">{where}</span>
            </span>
          )}
          <span className="ml-auto shrink-0" title={record.archivedAt ? 'Archivado' : 'Creado'}>
            {date}
          </span>
        </div>
        <div className="mt-1 flex justify-end gap-1">{children}</div>
      </div>
    </div>
  )
}

/** Dormidos (se pueden reanudar) y archivados del proyecto, debajo de los agentes vivos. */
export function ProjectHistory({ projectPath }: { projectPath: string }): React.JSX.Element | null {
  const history = useStore((s) => s.history)
  const agents = useStore((s) => s.agents)
  const windows = useStore((s) => s.isWindows())
  const resuming = useStore((s) => s.resuming)
  const resumeAgent = useStore((s) => s.resumeAgent)
  const resumeAgents = useStore((s) => s.resumeAgents)
  const requestArchive = useStore((s) => s.requestArchive)
  const restoreAgent = useStore((s) => s.restoreAgent)
  const forgetAgent = useStore((s) => s.forgetAgent)
  const [showArchived, setShowArchived] = useState(false)
  const now = useNow()

  // Uno ya reanudado puede seguir en un historial que llegó tarde: los de la sesión no se repiten aquí.
  const sessionIds = new Set(agents.map((a) => a.record.id))
  const outside = history.filter((r) => !sessionIds.has(r.id))
  const dormant = dormantOf(outside, projectPath, windows)
  const archived = archivedOf(outside, projectPath, windows)
  if (dormant.length === 0 && archived.length === 0) return null

  return (
    <div className="flex flex-col gap-3 px-2 pb-2">
      {dormant.length > 0 && (
        <section aria-label="Agentes dormidos">
          <div className="flex h-6 items-center justify-between px-1">
            <span className="section-label">Dormidos ({dormant.length})</span>
            <button
              type="button"
              className={smallButton}
              disabled={resuming.length > 0}
              onClick={() => void resumeAgents(dormant.map((r) => r.id))}
            >
              Reanudar todos
            </button>
          </div>
          <ul className="mt-1 flex flex-col gap-1.5">
            {dormant.map((record) => {
              const busy = resuming.includes(record.id)
              return (
                <li key={record.id} data-agent-id={record.id}>
                  <HistoryCard record={record} now={now}>
                    <button
                      type="button"
                      className={smallButton}
                      disabled={busy}
                      onClick={() => void resumeAgent(record.id)}
                      title="Reanuda la conversación (claude --resume)"
                    >
                      {busy ? 'Reanudando…' : 'Reanudar'}
                    </button>
                    <button
                      type="button"
                      className={smallButton}
                      disabled={busy}
                      onClick={() => requestArchive(record.id)}
                      title="Lo quita de los dormidos. Se puede restaurar."
                    >
                      Archivar
                    </button>
                  </HistoryCard>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {archived.length > 0 && (
        <section aria-label="Agentes archivados">
          <button
            type="button"
            className="flex h-6 w-full items-center gap-1 px-1 text-left"
            aria-expanded={showArchived}
            onClick={() => setShowArchived((v) => !v)}
          >
            <ChevronIcon className={`size-3 text-dim transition-transform ${showArchived ? 'rotate-90' : ''}`} />
            <span className="section-label">Archivados ({archived.length})</span>
          </button>
          {showArchived && (
            <ul className="mt-1 flex flex-col gap-1.5">
              {archived.map((record) => (
                <li key={record.id}>
                  <HistoryCard record={record} now={now}>
                    <button type="button" className={smallButton} onClick={() => void restoreAgent(record.id)}>
                      Restaurar
                    </button>
                    <button
                      type="button"
                      className={`${smallButton} hover:text-danger`}
                      onClick={() => void forgetAgent(record.id)}
                    >
                      Quitar del historial
                    </button>
                  </HistoryCard>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
