import { Fragment, useEffect, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '@renderer/state/store'
import { useAgentsViewStore } from '@renderer/state/agentsViewStore'
import {
  currentSelection,
  fieldGroups,
  fieldOrder,
  stepSelection,
  summaryCounts,
  summaryParts,
  verticalNeighbor,
  type FieldGroup,
  type SummaryCounts,
  type SummaryKey
} from '@renderer/lib/agentsView'
import { detectWindows } from '@renderer/lib/paths'
import { FolderIcon } from '../icons'
import { AgentTile } from './AgentTile'
import { AgentPopover, cardElement } from './AgentPopover'

const COUNT_COLOR: Record<SummaryKey, string> = {
  needs: 'text-status-needs-input',
  working: 'text-status-working',
  done: 'text-status-done',
  waiting: 'text-status-idle'
}

/** «7 te necesitan · 6 trabajando · 2 listos · 4 en espera», cada número en el color de su estado. */
function SummaryLine({ counts }: { counts: SummaryCounts }): React.JSX.Element {
  const parts = summaryParts(counts)
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 overflow-hidden px-[22px] whitespace-nowrap text-muted">
      {parts.length === 0 ? (
        <span className="text-dim">Sin agentes abiertos</span>
      ) : (
        parts.map((part, i) => (
          <Fragment key={part.key}>
            {i > 0 && <span className="text-dim">·</span>}
            <span className={part.key === 'needs' ? 'text-status-needs-input/80' : undefined}>
              <span className={`font-semibold tabular-nums ${COUNT_COLOR[part.key]}`}>{part.count}</span> {part.label}
            </span>
          </Fragment>
        ))
      )}
    </div>
  )
}

/**
 * Vista «Agentes» del centro: un único campo de tarjetas de todos los agentes vivos de todos los spaces,
 * agrupadas por space y en orden fijo (por creación). Encima, el resumen. Clic en una tarjeta: minimodal
 * anclado; doble clic: su terminal. Teclado: J/K o ←/→ y ↑/↓ para moverse, Enter abre, Esc cierra.
 * Se suscribe solo a la forma del campo (qué tarjetas y en qué grupo) y al recuento: cada tarjeta, a lo suyo.
 */
export function AgentsView(): React.JSX.Element {
  // La forma del campo como texto: solo cambia si entra o sale un agente, o cambia un space.
  const signature = useStore((s) =>
    JSON.stringify(fieldGroups(s.agents, s.spaces, detectWindows(s.appInfo?.platform)))
  )
  const groups = useMemo(() => JSON.parse(signature) as FieldGroup[], [signature])
  const order = useMemo(() => fieldOrder(groups), [groups])
  const counts = useStore(useShallow((s) => summaryCounts(s.agents, s.seenDone)))
  const selectedId = useAgentsViewStore((s) => s.selectedId)
  const openId = useAgentsViewStore((s) => s.openId)
  const current = currentSelection(order, selectedId)
  const fieldRef = useRef<HTMLDivElement>(null)
  const openGone = openId !== null && !order.includes(openId)

  // Al entrar, el foco va a la tarjeta seleccionada: la terminal (ya oculta) no debe seguir recibiendo
  // teclas, y así J/K funcionan sin más. Al salir de la vista, el minimodal se cierra.
  useEffect(() => {
    const field = fieldRef.current
    const card = field?.querySelector<HTMLElement>('[data-card][tabindex="0"]')
    ;(card ?? field)?.focus()
    return () => useAgentsViewStore.getState().close()
  }, [])

  // Su agente se cerró o desapareció: el minimodal se cierra (nunca pasa a otro).
  useEffect(() => {
    if (openGone) useAgentsViewStore.getState().close()
  }, [openGone])

  // Abierto desde fuera (Ctrl+Mayús+J): su tarjeta, a la vista.
  useEffect(() => {
    cardElement(fieldRef.current, openId)?.scrollIntoView({ block: 'nearest' })
  }, [openId])

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    // Esc lo atiende el minimodal (esté donde esté el foco).
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const card = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-card]') : null
    const field = fieldRef.current
    if (!card || !field) return
    const id = card.dataset.card ?? null
    let next: string | null
    switch (e.key) {
      case 'j':
      case 'J':
      case 'ArrowRight':
        next = stepSelection(order, id, 1)
        break
      case 'k':
      case 'K':
      case 'ArrowLeft':
        next = stepSelection(order, id, -1)
        break
      case 'ArrowDown':
      case 'ArrowUp': {
        const cards = Array.from(field.querySelectorAll<HTMLElement>('[data-card]'))
        const index = verticalNeighbor(
          cards.map((c) => c.getBoundingClientRect()),
          cards.indexOf(card),
          e.key === 'ArrowDown' ? 'down' : 'up'
        )
        next = index === null ? null : (cards[index]?.dataset.card ?? null)
        break
      }
      default:
        return
    }
    e.preventDefault()
    if (next === null) return
    useAgentsViewStore.getState().select(next)
    cardElement(field, next)?.focus()
  }

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-bg" data-center="agents">
      <SummaryLine counts={counts} />
      <div
        ref={fieldRef}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="agent-field min-h-0 flex-1 overflow-y-auto px-[22px] pt-0.5 pb-16"
      >
        {groups.length === 0 ? (
          <p className="py-6 text-dim">
            No hay agentes abiertos. Abre uno con «Nuevo agente» en el panel derecho.
          </p>
        ) : (
          groups.map((group) => (
            <section key={group.key} aria-label={group.name} className="mb-6">
              <h2 className="mb-2 flex h-5 items-center gap-1.5 text-[11px] text-dim">
                <FolderIcon className="size-3 shrink-0" />
                <span className="truncate font-semibold text-muted">{group.name}</span>
                <span className="tabular-nums">{group.ids.length}</span>
              </h2>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-4">
                {group.ids.map((id) => (
                  <AgentTile key={id} id={id} tabbable={id === current} />
                ))}
              </div>
            </section>
          ))
        )}
      </div>
      {openId !== null && !openGone && <AgentPopover key={openId} agentId={openId} />}
    </div>
  )
}
