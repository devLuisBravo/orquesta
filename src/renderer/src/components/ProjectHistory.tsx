import { useState } from 'react'
import type { AgentRecord } from '@shared/types'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '@renderer/state/store'
import { dormantOf, expiryNotice, isConversationGone, shortDate } from '@renderer/lib/history'
import { agentColor, agentColorVar } from '@renderer/lib/agentColors'
import { useNow } from '@renderer/lib/clock'
import { agentKey, recordKey, type ProjectRef } from '@renderer/lib/machines'
import { agentBlockedReason } from '@renderer/lib/providers'
import { BranchIcon, ChevronIcon, TrashIcon } from './icons'
import { DormantDot } from './StateDot'
import { Tooltip } from './ui/Tooltip'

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
    <div className="relative flex overflow-hidden rounded border border-line opacity-70 hover:opacity-100 focus-within:opacity-100">
      {/* Su color, en una barrita junto al nombre (como en las tarjetas vivas): no compite con el estado. */}
      <span
        className="absolute top-2 left-1 h-3.5 w-[3px] rounded-full"
        style={{ backgroundColor: agentColorVar(agentColor(record)) }}
        aria-hidden
      />
      <div className="min-w-0 flex-1 py-1.5 pr-2 pl-3">
        <div className="flex items-center gap-1.5">
          <Tooltip content="Dormido">
            <span className="flex size-3 shrink-0 items-center justify-center">
              <DormantDot />
            </span>
          </Tooltip>
          <Tooltip content={record.title}>
            <span className="truncate text-fg">{record.title}</span>
          </Tooltip>
        </div>
        <div className="mt-0.5 flex items-center gap-2 pl-[18px] text-[11px] text-dim">
          {where && (
            <Tooltip content={record.worktree ? `${where}\n${record.worktree.path}` : where}>
              <span className="flex min-w-0 items-center gap-1">
                <BranchIcon className="size-3 shrink-0" />
                <span className={`truncate ${record.branch ? 'font-mono' : ''}`}>{where}</span>
              </span>
            </Tooltip>
          )}
          <Tooltip content="Creado">
            <span className="ml-auto shrink-0">{date}</span>
          </Tooltip>
        </div>
        {notice && (
          <Tooltip content={notice.title}>
            <div
              className={`mt-0.5 pl-[18px] text-[11px] ${notice.tone === 'gone' ? 'text-danger' : 'text-status-needs-input'}`}
            >
              {notice.text}
            </div>
          </Tooltip>
        )}
        <div className="mt-1 flex justify-end gap-1">{children}</div>
      </div>
    </div>
  )
}

/**
 * Dormidos del proyecto (se pueden reanudar o eliminar), debajo de los agentes vivos y siempre a la vista: la lista
 * de las tarjetas se desplaza por encima. Se pliegan con su cabecera; desplegados, con su propio scroll.
 */
export function ProjectHistory({
  project,
  disabled = false,
  hasLive = false
}: {
  project: ProjectRef
  /** Sin acciones (su máquina no está conectada). */
  disabled?: boolean
  /** Hay tarjetas vivas encima: ocupa como mucho el 45 % del alto y empieza plegado. */
  hasLive?: boolean
}): React.JSX.Element | null {
  const history = useStore((s) => s.history)
  const agentIds = useStore(useShallow((s) => s.agents.map(agentKey)))
  const windows = useStore((s) => s.windowsOf(project.machineId))
  const resuming = useStore((s) => s.resuming)
  const resumeAgent = useStore((s) => s.resumeAgent)
  const resumeAgents = useStore((s) => s.resumeAgents)
  const requestDelete = useStore((s) => s.requestDelete)
  // Con agentes vivos empiezan plegados (las tarjetas necesitan el sitio); sin ellos, desplegados. Luego, lo que elijas.
  const [openChoice, setOpen] = useState<boolean | null>(null)
  const open = openChoice ?? !hasLive
  const now = useNow()

  // Uno ya reanudado puede seguir en un historial que llegó tarde: los de la sesión no se repiten aquí.
  const sessionIds = new Set(agentIds)
  const outside = history.filter((r) => r.machineId === project.machineId && !sessionIds.has(recordKey(r)))
  const dormant = dormantOf(outside, project.path, windows)
  if (dormant.length === 0) return null
  // Los de un proveedor que esta versión no conoce se ven, pero no se reanudan.
  const resumable = dormant.filter((r) => !isConversationGone(r) && agentBlockedReason(r) === null)

  return (
    <section
      aria-label="Agentes dormidos"
      className={`flex flex-col border-t border-line ${hasLive ? 'max-h-[45%] shrink-0' : 'min-h-0 flex-1'}`}
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 px-2.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-[12px] text-muted hover:text-fg"
        >
          <ChevronIcon className={`size-3 shrink-0 text-dim ${open ? 'rotate-90' : ''}`} />
          <span>Dormidos</span>
          <span className="text-[11px] tabular-nums text-dim">{dormant.length}</span>
        </button>
        <button
          type="button"
          className={smallButton}
          disabled={disabled || resuming.length > 0 || resumable.length === 0}
          onClick={() => void resumeAgents(resumable.map(recordKey))}
        >
          Reanudar todos
        </button>
      </div>
      {open && (
        <ul className="flex min-h-0 flex-col gap-1.5 overflow-y-auto px-2.5 pb-2.5">
          {dormant.map((record) => {
            const key = recordKey(record)
            const busy = disabled || resuming.includes(key)
            const gone = isConversationGone(record)
            const blocked = agentBlockedReason(record)
            return (
              <li key={key} data-agent-id={key} className="shrink-0">
                <HistoryCard record={record} now={now}>
                  <Tooltip
                    content={
                      blocked ??
                      (gone ? 'La conversación ya no existe: no se puede reanudar' : 'Reanuda la conversación')
                    }
                  >
                    {/* En un span: deshabilitado, el botón no recibe el ratón y el tooltip no saldría. */}
                    <span className="inline-flex">
                      <button
                        type="button"
                        className={smallButton}
                        disabled={busy || gone || blocked !== null}
                        onClick={() => void resumeAgent(key)}
                      >
                        {busy ? 'Reanudando…' : 'Reanudar'}
                      </button>
                    </span>
                  </Tooltip>
                  <Tooltip content="Quitar de Orquesta">
                    <span className="inline-flex">
                      <button
                        type="button"
                        className={`${smallButton} flex items-center gap-1 hover:text-danger`}
                        disabled={busy}
                        onClick={() => requestDelete(key)}
                      >
                        <TrashIcon className="size-3" />
                        Eliminar
                      </button>
                    </span>
                  </Tooltip>
                </HistoryCard>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
