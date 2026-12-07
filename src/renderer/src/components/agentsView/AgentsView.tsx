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
import { useNow } from '@renderer/lib/clock'
import {
  forAttention,
  groupByMachine,
  isMachineOffline,
  lastSeenText,
  machineTitle,
  showMachineGroups
} from '@renderer/lib/machines'
import type { MachineInfo } from '@shared/types'
import { FolderIcon } from '../icons'
import { MachineKindIcon, MachineStatusDot } from '../MachineBadge'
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

/** Cabecera de una máquina en el campo (solo con más de una): tipo, nombre, conexión y, sin ella, cuándo se vio. */
function MachineFieldHeader({ machine }: { machine: MachineInfo }): React.JSX.Element {
  const now = useNow()
  const offline = isMachineOffline(machine)
  return (
    <div className="mb-3" title={machineTitle(machine, now)}>
      <h2 className={`flex h-5 items-center gap-1.5 text-[11px] ${offline ? 'text-dim' : 'text-muted'}`}>
        <MachineKindIcon kind={machine.kind} className="size-3 text-dim" />
        <span className="truncate font-semibold">{machine.name}</span>
        <MachineStatusDot machine={machine} />
        {offline && <span className="ml-1 shrink-0 text-[10px] text-dim">sin conexión</span>}
      </h2>
      {offline && machine.lastSeenAt !== null && (
        <p className="pl-[18px] text-[10px] text-dim">{lastSeenText(machine, now)}</p>
      )}
    </div>
  )
}

/** Un grupo del campo (un space o los de fuera): su nombre y sus tarjetas. `nested`: bajo la cabecera de su máquina. */
function FieldSection({
  group,
  current,
  nested = false
}: {
  group: FieldGroup
  current: string | null
  nested?: boolean
}): React.JSX.Element {
  const Heading = nested ? 'h3' : 'h2'
  return (
    <section aria-label={group.name} className="mb-6">
      <Heading className="mb-2 flex h-5 items-center gap-1.5 text-[11px] text-dim">
        <FolderIcon className="size-3 shrink-0" />
        <span className="truncate font-semibold text-muted">{group.name}</span>
        <span className="tabular-nums">{group.ids.length}</span>
      </Heading>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-4">
        {group.ids.map((id) => (
          <AgentTile key={id} id={id} tabbable={id === current} />
        ))}
      </div>
    </section>
  )
}

/**
 * Vista «Agentes» del centro: un único campo de tarjetas de todos los agentes vivos de todos los spaces,
 * agrupadas por space (y, con varias máquinas, por máquina) y en orden fijo (por creación). Encima, el resumen
 * (sin las máquinas desconectadas). Clic en una tarjeta: minimodal
 * anclado; doble clic: su terminal. Teclado: J/K o ←/→ y ↑/↓ para moverse, Enter abre, Esc cierra.
 * Se suscribe solo a la forma del campo (qué tarjetas y en qué grupo) y al recuento: cada tarjeta, a lo suyo.
 */
export function AgentsView(): React.JSX.Element {
  // La forma del campo como texto: solo cambia si entra o sale un agente, o cambia un space.
  const signature = useStore((s) => JSON.stringify(fieldGroups(s.agents, s.spaces, s.windowsOf)))
  const groups = useMemo(() => JSON.parse(signature) as FieldGroup[], [signature])
  const machines = useStore((s) => s.machines)
  // Con más de una máquina, los grupos van bajo la suya (y el orden del campo es el de la pantalla).
  const byMachine = useMemo(
    () => (showMachineGroups(machines) ? groupByMachine(groups, (g) => g.machineId, machines) : null),
    [groups, machines]
  )
  const order = useMemo(
    () => fieldOrder(byMachine ? byMachine.flatMap((m) => m.items) : groups),
    [groups, byMachine]
  )
  const counts = useStore(
    useShallow((s) => summaryCounts(forAttention(s.agents, s.machines, s.localMachineId), s.seenDone))
  )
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
        ) : byMachine ? (
          byMachine.map(({ machine, items }) => (
            <section key={machine.machineId} aria-label={machine.name} className="mb-2">
              <MachineFieldHeader machine={machine} />
              {items.map((group) => (
                <FieldSection key={group.key} group={group} current={current} nested />
              ))}
            </section>
          ))
        ) : (
          groups.map((group) => <FieldSection key={group.key} group={group} current={current} />)
        )}
      </div>
      {openId !== null && !openGone && <AgentPopover key={openId} agentId={openId} />}
    </div>
  )
}
