import { useState } from 'react'
import type { AgentRecord } from '@shared/types'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '@renderer/state/store'
import { dormantOf, expiryNotice, isConversationGone, shortDate } from '@renderer/lib/history'
import { useNow } from '@renderer/lib/clock'
import { agentKey, recordKey, type ProjectRef } from '@renderer/lib/machines'
import { agentBlockedReason } from '@renderer/lib/providers'
import { TrashIcon } from './icons'
import { StateShape } from './focus/StateShape'
import { AgentGlyph } from './ui/AgentGlyph'
import { Button } from './ui/Button'
import { Tooltip } from './ui/Tooltip'
import { Chevron } from './ui/UiIcons'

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
    <div className="in-dormant">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <AgentGlyph record={record} size="sm" />
          <Tooltip content={record.title}>
            <span className="truncate font-medium text-fg">{record.title}</span>
          </Tooltip>
          <Tooltip content="Dormido">
            <span role="img" aria-label="Estado: dormido" className="ml-auto flex shrink-0 items-center">
              <StateShape shape="asleep" size={14} />
            </span>
          </Tooltip>
        </div>
        <div className="mt-1 flex items-center gap-2 pl-[30px] text-[12px] text-dim">
          {where && (
            <Tooltip content={record.worktree ? `${where}\n${record.worktree.path}` : where}>
              <code className="ui-where-b min-w-0 truncate">{where}</code>
            </Tooltip>
          )}
          <Tooltip content="Creado">
            <span className="ml-auto shrink-0">{date}</span>
          </Tooltip>
        </div>
        {notice && (
          <Tooltip content={notice.title}>
            <div
              className={`mt-1 pl-[30px] text-[12px] ${notice.tone === 'gone' ? 'text-danger' : 'text-status-needs-input'}`}
            >
              {notice.text}
            </div>
          </Tooltip>
        )}
        <div className="mt-2 flex justify-end gap-1.5">{children}</div>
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
      className={`flex flex-col border-t border-hairline ${hasLive ? 'max-h-[45%] shrink-0' : 'min-h-0 flex-1'}`}
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 pr-3 pl-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="in-fold">
          <Chevron dir={open ? 'down' : 'right'} size={12} />
          <span>Dormidos</span>
          <span className="tabular-nums text-dim">{dormant.length}</span>
        </button>
        <Button
          size="sm"
          disabled={disabled || resuming.length > 0 || resumable.length === 0}
          onClick={() => void resumeAgents(resumable.map(recordKey))}
        >
          Reanudar todos
        </Button>
      </div>
      {open && (
        <ul className="flex min-h-0 flex-col gap-2 overflow-y-auto px-3 pb-3">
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
                      <Button
                        size="sm"
                        disabled={busy || gone || blocked !== null}
                        onClick={() => void resumeAgent(key)}
                      >
                        {busy ? 'Reanudando…' : 'Reanudar'}
                      </Button>
                    </span>
                  </Tooltip>
                  <Tooltip content="Quitar de Orquesta">
                    <span className="inline-flex">
                      <Button size="sm" variant="text" danger disabled={busy} onClick={() => requestDelete(key)}>
                        <TrashIcon className="size-3.5" />
                        Eliminar
                      </Button>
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
