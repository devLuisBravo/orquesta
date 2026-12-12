// Selector del icono de una máquina (Ajustes → Máquinas): los 15 del catálogo, el actual marcado, el tipo detectado y
// «Restablecer». Este equipo lo guarda en su `host.json` (lo ven todos los visores); una remota, en este visor.
import { useState } from 'react'
import { MACHINE_ICONS } from '@shared/machineIcons'
import type { MachineIconId, MachineInfo } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { MACHINE_ICON_LABELS } from '@renderer/lib/machineIcons'
import { MACHINE_KIND_LABEL } from '@renderer/lib/machines'
import { smallButton } from '../settings/ui'
import { MachineIcon } from '../ui/MachineIcon'
import { Tooltip } from '../ui/Tooltip'
import { AnchoredLayer } from './AnchoredLayer'

/** Iconos por fila de la rejilla (las flechas arriba y abajo saltan una fila). */
const COLUMNS = 5

/** «Restablecer» se puede usar: hay un icono elegido (en la máquina, o en este visor para una remota). */
export function canResetMachineIcon(machine: Pick<MachineInfo, 'isLocal' | 'hostIcon' | 'remote'>): boolean {
  return machine.isLocal ? machine.hostIcon !== null : (machine.remote?.icon ?? null) !== null
}

/** Lo que dice el tooltip de «Restablecer»: a qué icono vuelve. */
function resetHint(machine: Pick<MachineInfo, 'isLocal' | 'hostIcon'>): string {
  return !machine.isLocal && machine.hostIcon !== null
    ? 'Vuelve al icono que eligió esa máquina.'
    : 'Vuelve al icono del tipo detectado.'
}

/**
 * Popover del icono de `machine`, anclado a `anchor`. Elegir uno lo guarda y lo cierra; Esc o un clic fuera lo
 * cierran sin cambiar nada. Las flechas mueven el foco por la rejilla; Enter o Espacio eligen.
 */
export function MachineIconPicker({
  machine,
  anchor,
  returnFocus,
  onClose
}: {
  machine: MachineInfo
  anchor: HTMLElement
  returnFocus?: HTMLElement | null
  onClose(): void
}): React.JSX.Element {
  const [focused, setFocused] = useState<MachineIconId>(machine.icon)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const kind = machine.kind ? MACHINE_KIND_LABEL[machine.kind].toLowerCase() : 'sin datos'
  const resettable = canResetMachineIcon(machine)

  async function save(icon: MachineIconId | null): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const api = getApi()
      if (machine.isLocal) await api.thisMachine.setIcon(icon)
      else await api.machines.setIcon(machine.machineId, icon)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  function move(event: React.KeyboardEvent<HTMLDivElement>): void {
    const index = MACHINE_ICONS.indexOf(focused)
    const step: Partial<Record<string, number>> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -COLUMNS,
      ArrowDown: COLUMNS
    }
    let next: number | null = null
    if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = MACHINE_ICONS.length - 1
    else if (step[event.key] !== undefined) next = index + step[event.key]!
    if (next === null || next < 0 || next >= MACHINE_ICONS.length) return
    event.preventDefault()
    const icon = MACHINE_ICONS[next]!
    setFocused(icon)
    event.currentTarget.querySelector<HTMLElement>(`[data-icon="${icon}"]`)?.focus()
  }

  return (
    <AnchoredLayer
      anchor={anchor}
      role="dialog"
      label={`Icono de ${machine.name}`}
      initialFocus={`[data-icon="${machine.icon}"]`}
      returnFocus={returnFocus}
      className="w-[236px] p-3"
      onClose={onClose}
    >
      <p className="mb-2 truncate text-[12px] font-medium text-fg">Icono de {machine.name}</p>
      <div role="group" aria-label="Iconos" className="grid grid-cols-5 gap-1" onKeyDown={move}>
        {MACHINE_ICONS.map((icon) => {
          const current = icon === machine.icon
          return (
            <Tooltip key={icon} content={MACHINE_ICON_LABELS[icon]}>
              <button
                type="button"
                data-icon={icon}
                aria-label={MACHINE_ICON_LABELS[icon]}
                aria-pressed={current}
                tabIndex={icon === focused ? 0 : -1}
                disabled={busy}
                onFocus={() => setFocused(icon)}
                onClick={() => void save(icon)}
                className={`flex size-10 items-center justify-center rounded-md border disabled:opacity-60 ${
                  current
                    ? 'border-accent/60 bg-accent/12 text-accent'
                    : 'border-transparent text-muted hover:bg-hover hover:text-fg'
                }`}
              >
                <MachineIcon icon={icon} size={18} />
              </button>
            </Tooltip>
          )
        })}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-[11px] text-danger select-text">
          {error}
        </p>
      )}
      <div className="mt-3 flex items-center gap-2 border-t border-line pt-2.5 text-[11px]">
        <span className="min-w-0 flex-1 truncate text-dim">Detectado: {kind}</span>
        <Tooltip content={resettable ? resetHint(machine) : null}>
          <span className="flex">
            <button
              type="button"
              className={`${smallButton} px-2 py-0.5`}
              disabled={busy || !resettable}
              onClick={() => void save(null)}
            >
              Restablecer
            </button>
          </span>
        </Tooltip>
      </div>
    </AnchoredLayer>
  )
}
