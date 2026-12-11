import type { AgentRecord } from '@shared/types'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '@renderer/state/store'
import { dormantOf, expiryNotice, isConversationGone, shortDate } from '@renderer/lib/history'
import { agentColor, agentColorVar } from '@renderer/lib/agentColors'
import { useNow } from '@renderer/lib/clock'
import { agentKey, recordKey, type ProjectRef } from '@renderer/lib/machines'
import { BranchIcon, MoonIcon, TrashIcon } from './icons'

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
  const date = shortDate(record.createdAt, now)
  const notice = expiryNotice(record.expiry, now)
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
              <span className={`truncate ${record.branch ? 'font-mono' : ''}`}>{where}</span>
            </span>
          )}
          <span className="ml-auto shrink-0" title="Creado">
            {date}
          </span>
        </div>
        {notice && (
          <div
            className={`mt-0.5 pl-[18px] text-[11px] ${notice.tone === 'gone' ? 'text-danger' : 'text-status-needs-input'}`}
            title={notice.title}
          >
            {notice.text}
          </div>
        )}
        <div className="mt-1 flex justify-end gap-1">{children}</div>
      </div>
    </div>
  )
}

/** Dormidos del proyecto (se pueden reanudar o eliminar), debajo de los agentes vivos. */
export function ProjectHistory({
  project,
  disabled = false
}: {
  project: ProjectRef
  /** Sin acciones (su máquina no está conectada). */
  disabled?: boolean
}): React.JSX.Element | null {
  const history = useStore((s) => s.history)
  const agentIds = useStore(useShallow((s) => s.agents.map(agentKey)))
  const windows = useStore((s) => s.windowsOf(project.machineId))
  const resuming = useStore((s) => s.resuming)
  const resumeAgent = useStore((s) => s.resumeAgent)
  const resumeAgents = useStore((s) => s.resumeAgents)
  const requestDelete = useStore((s) => s.requestDelete)
  const now = useNow()

  // Uno ya reanudado puede seguir en un historial que llegó tarde: los de la sesión no se repiten aquí.
  const sessionIds = new Set(agentIds)
  const outside = history.filter((r) => r.machineId === project.machineId && !sessionIds.has(recordKey(r)))
  const dormant = dormantOf(outside, project.path, windows)
  if (dormant.length === 0) return null
  const resumable = dormant.filter((r) => !isConversationGone(r))

  return (
    <div className="flex flex-col gap-3 px-2 pb-2">
      {dormant.length > 0 && (
        <section aria-label="Agentes dormidos">
          <div className="flex h-6 items-center justify-between px-1">
            <span className="section-label">Dormidos ({dormant.length})</span>
            <button
              type="button"
              className={smallButton}
              disabled={disabled || resuming.length > 0 || resumable.length === 0}
              onClick={() => void resumeAgents(resumable.map(recordKey))}
            >
              Reanudar todos
            </button>
          </div>
          <ul className="mt-1 flex flex-col gap-1.5">
            {dormant.map((record) => {
              const key = recordKey(record)
              const busy = disabled || resuming.includes(key)
              return (
                <li key={key} data-agent-id={key}>
                  <HistoryCard record={record} now={now}>
                    <button
                      type="button"
                      className={smallButton}
                      disabled={busy || isConversationGone(record)}
                      onClick={() => void resumeAgent(key)}
                      title={
                        isConversationGone(record)
                          ? 'La conversación ya no existe: no se puede reanudar'
                          : 'Reanuda la conversación (claude --resume)'
                      }
                    >
                      {busy ? 'Reanudando…' : 'Reanudar'}
                    </button>
                    <button
                      type="button"
                      className={`${smallButton} flex items-center gap-1 hover:text-danger`}
                      disabled={busy}
                      onClick={() => requestDelete(key)}
                      title="Lo quita de Orquesta. Su conversación sigue en Claude Code."
                    >
                      <TrashIcon className="size-3" />
                      Eliminar
                    </button>
                  </HistoryCard>
                </li>
              )
            })}
          </ul>
        </section>
      )}

    </div>
  )
}
