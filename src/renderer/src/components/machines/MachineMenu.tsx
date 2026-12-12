// «⋯» de una máquina en «Tus máquinas»: cambiar icono, renombrar y, de una remota, volver a emparejar, reconectar o
// desconectar, qué spaces se ven en la columna izquierda y quitarla de la lista.
import type { MachineInfo } from '@shared/types'
import type { MachineSpace } from '@renderer/lib/machines'
import {
  canDisconnect,
  canReconnect,
  DISCONNECT_TITLE,
  needsRepair,
  renameTitle,
  spaceChipTitle
} from '@renderer/lib/remoteMachines'
import { CheckIcon } from '../icons'
import { Tooltip } from '../ui/Tooltip'
import { AnchoredLayer } from './AnchoredLayer'

const ITEM =
  'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-muted hover:bg-hover hover:text-fg focus-visible:bg-hover focus-visible:text-fg aria-disabled:cursor-not-allowed aria-disabled:opacity-45 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted'

export interface MachineMenuActions {
  changeIcon(): void
  rename(): void
  repair(): void
  reconnect(): void
  disconnect(): void
  remove(): void
  toggleSpace(spaceId: string): void
}

/** Un elemento del menú, con tooltip si explica algo más que su nombre. */
function Item({
  label,
  tip,
  danger = false,
  onSelect
}: {
  label: string
  tip?: string
  danger?: boolean
  onSelect(): void
}): React.JSX.Element {
  return (
    <Tooltip content={tip ?? null} side="left">
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className={`${ITEM} ${danger ? 'hover:text-danger focus-visible:text-danger' : ''}`}
        onClick={onSelect}
      >
        {label}
      </button>
    </Tooltip>
  )
}

/**
 * El menú, anclado al «⋯» (`anchor`). Las flechas lo recorren; Esc, Tab o un clic fuera lo cierran. Los spaces de una
 * remota se marcan y desmarcan sin cerrarlo (sin conexión, no se pueden cambiar).
 */
export function MachineMenu({
  machine,
  spaces,
  hidden,
  live,
  anchor,
  actions,
  onClose
}: {
  machine: MachineInfo
  spaces: readonly MachineSpace[]
  hidden: readonly string[]
  live: boolean
  anchor: HTMLElement
  actions: MachineMenuActions
  onClose(): void
}): React.JSX.Element {
  /** Cierra el menú y hace la acción (que puede abrir otra capa o mover el foco). */
  const pick = (action: () => void) => () => {
    onClose()
    action()
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')
    )
    const index = items.indexOf(document.activeElement as HTMLElement)
    let next: number | null = null
    if (event.key === 'ArrowDown') next = (index + 1) % items.length
    else if (event.key === 'ArrowUp') next = index <= 0 ? items.length - 1 : index - 1
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    if (next === null) return
    event.preventDefault()
    items[next]?.focus()
  }

  return (
    <AnchoredLayer
      anchor={anchor}
      role="menu"
      label={`Acciones de ${machine.name}`}
      align="end"
      initialFocus='[role="menuitem"]'
      className="flex w-60 flex-col p-1.5"
      onClose={onClose}
      onKeyDown={onKeyDown}
    >
      <Item label="Cambiar icono" onSelect={pick(actions.changeIcon)} />
      <Item label="Renombrar" tip={renameTitle(machine.name)} onSelect={pick(actions.rename)} />
      {needsRepair(machine) && <Item label="Volver a emparejar" onSelect={pick(actions.repair)} />}
      {canReconnect(machine) && <Item label="Reconectar" onSelect={pick(actions.reconnect)} />}
      {canDisconnect(machine) && <Item label="Desconectar" tip={DISCONNECT_TITLE} onSelect={pick(actions.disconnect)} />}
      {!machine.isLocal && spaces.length > 0 && (
        <div role="group" aria-label="Spaces en la columna izquierda" className="mt-1 border-t border-line pt-1">
          <p aria-hidden="true" className="px-2.5 pt-1 pb-0.5 text-[11px] text-dim">
            Spaces en la columna izquierda
          </p>
          {spaces.map((space) => {
            const visible = !hidden.includes(space.id)
            return (
              <Tooltip key={space.id} content={spaceChipTitle(space.path, !visible)} side="left" maxWidth={360}>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={visible}
                  aria-disabled={!live || undefined}
                  tabIndex={-1}
                  className={ITEM}
                  onClick={() => {
                    if (live) actions.toggleSpace(space.id)
                  }}
                >
                  <span className="flex size-3.5 shrink-0 items-center justify-center text-accent">
                    {visible && <CheckIcon className="size-3" />}
                  </span>
                  <span className="min-w-0 truncate">{space.name}</span>
                </button>
              </Tooltip>
            )
          })}
        </div>
      )}
      {!machine.isLocal && (
        <div className="mt-1 border-t border-line pt-1">
          <Item label="Quitar de la lista" danger onSelect={pick(actions.remove)} />
        </div>
      )}
    </AnchoredLayer>
  )
}
