import { useEffect, useRef, useState } from 'react'
import type { MachineInfo } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { useNow } from '@renderer/lib/clock'
import { machineStatusText, machineTone } from '@renderer/lib/machineIcons'
import { orderMachines, type MachineSpace } from '@renderer/lib/machines'
import {
  ADDRESS_TITLE,
  isMachineDown,
  machineStatusLine,
  machineSummaryText,
  machineSystemText,
  needsRepair,
  openAgentsCount,
  openAgentsText,
  removeConfirmText,
  renamedMachineName,
  toggleHiddenSpace,
  wizardVersionsText
} from '@renderer/lib/remoteMachines'
import { removeMachine, setHiddenSpaces } from '@renderer/state/remoteMachines'
import { useStore } from '@renderer/state/store'
import { Block } from '../appSettings/parts'
import { CheckIcon, DotsIcon } from '../icons'
import { buttonClass, iconButton, smallButton } from '../settings/ui'
import { MachineIcon } from '../ui/MachineIcon'
import { Tooltip } from '../ui/Tooltip'
import { MachineIconPicker } from './MachineIconPicker'
import { MachineMenu } from './MachineMenu'
import { MachineNameInput } from './MachineNameField'

/** Columnas de una fila: icono, nombre, dirección, resumen y «⋯». */
const ROW_GRID = 'grid grid-cols-[28px_minmax(0,1.2fr)_minmax(0,1fr)_auto_24px] items-center gap-x-3'

/** Píldora gris «Este equipo» (la máquina de esta ventana). */
export function ThisMachinePill(): React.JSX.Element {
  return (
    <span className="shrink-0 rounded-full border border-line bg-raised px-1.5 py-px text-[10.5px] text-muted">
      Este equipo
    </span>
  )
}

/** Tooltip del resumen: cada space con su ruta (y si está oculto en la columna) y los agentes abiertos. */
function summaryTooltip(spaces: readonly MachineSpace[], hidden: readonly string[], agents: string): string {
  const lines = spaces.map((s) => `${s.name} · ${s.path}${hidden.includes(s.id) ? ' (oculto en la columna)' : ''}`)
  return [...lines, agents].join('\n')
}

function MachineRow({
  machine,
  address,
  spaces,
  openAgents,
  now,
  highlighted,
  onRepair
}: {
  machine: MachineInfo
  /** Dirección en Tailscale: la guardada de una remota; la de este equipo, si Tailscale está en marcha. */
  address: string | null
  spaces: MachineSpace[]
  openAgents: number
  now: number
  highlighted: boolean
  onRepair(machine: MachineInfo): void
}): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const [picker, setPicker] = useState<{ returnFocus: HTMLElement | null } | null>(null)
  const rowRef = useRef<HTMLLIElement>(null)
  // El icono y el «⋯», para anclar el selector y el menú (en estado: se leen al pintar).
  const [iconButtonEl, setIconButtonEl] = useState<HTMLButtonElement | null>(null)
  const [menuButtonEl, setMenuButtonEl] = useState<HTMLButtonElement | null>(null)
  const status = machineStatusLine(machine, now)
  const down = isMachineDown(machine)
  const live = machine.isLocal || machine.status === 'online'
  const hidden = machine.remote?.hiddenSpaces ?? []
  const about = [machineSystemText(machine), wizardVersionsText(machine)].filter(Boolean).join('\n')
  const warnMessage = status.dot === 'warn' ? (machine.remote?.message ?? null) : null
  // El estado va en el tooltip del icono (y, sin conexión, que lo que se ve es la última foto).
  const statusTip = `${machineStatusText(machine, now)}${down ? '\nSe ve la última foto, atenuada.' : ''}`
  const dim = down ? 'opacity-50' : ''

  // La fila recién conectada, a la vista.
  useEffect(() => {
    if (highlighted) rowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [highlighted])

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  function rename(name: string | null): void {
    setEditing(false)
    const next = renamedMachineName(name, machine.name)
    if (next === null) return
    const api = getApi()
    void run(() => (machine.isLocal ? api.thisMachine.rename(next) : api.machines.rename(machine.machineId, next)))
  }

  return (
    <li ref={rowRef} className="border-b border-line last:border-b-0" aria-label={machine.name}>
      <div className={`${ROW_GRID} px-2 py-2`}>
        <Tooltip content={statusTip}>
          <button
            ref={setIconButtonEl}
            type="button"
            aria-label={`Cambiar el icono de ${machine.name}`}
            aria-haspopup="dialog"
            aria-expanded={picker !== null}
            className="flex size-7 items-center justify-center rounded-md hover:bg-hover aria-expanded:bg-hover"
            onClick={() => setPicker((open) => (open ? null : { returnFocus: null }))}
          >
            <MachineIcon icon={machine.icon} tone={machineTone(machine)} size={16} />
          </button>
        </Tooltip>

        <span className="flex min-w-0 items-center gap-2">
          {editing ? (
            <MachineNameInput name={machine.name} onDone={rename} />
          ) : (
            <Tooltip content={about || null}>
              <span
                className={`min-w-0 truncate text-[13px] font-medium text-fg ${dim}`}
                onDoubleClick={() => setEditing(true)}
              >
                {machine.name}
              </span>
            </Tooltip>
          )}
          {machine.isLocal ? (
            <ThisMachinePill />
          ) : (
            <span className="sr-only" data-machine-status>
              {status.text}
            </span>
          )}
        </span>

        {address ? (
          <Tooltip content={ADDRESS_TITLE}>
            <span className={`min-w-0 truncate font-mono text-[11px] text-muted select-text ${dim}`}>{address}</span>
          </Tooltip>
        ) : (
          <span />
        )}

        <Tooltip content={summaryTooltip(spaces, hidden, openAgentsText(openAgents, live))} maxWidth={420}>
          <span tabIndex={0} className={`text-[11px] whitespace-nowrap text-muted ${dim}`} data-machine-summary>
            {machineSummaryText(spaces.length, openAgents, live)}
          </span>
        </Tooltip>

        <Tooltip content="Más acciones">
          <button
            ref={setMenuButtonEl}
            type="button"
            className={`${iconButton} aria-expanded:bg-hover aria-expanded:text-fg`}
            aria-label={`Más acciones de ${machine.name}`}
            aria-haspopup="menu"
            aria-expanded={menu}
            disabled={busy && !menu}
            onClick={() => setMenu((open) => !open)}
          >
            <DotsIcon className="size-3.5" />
          </button>
        </Tooltip>
      </div>

      {(warnMessage || needsRepair(machine)) && (
        <div className="mb-2 ml-[48px] mr-2 flex flex-wrap items-center gap-2.5 text-[11px]">
          {warnMessage && <span className="min-w-0 flex-1 text-warn select-text">{warnMessage}</span>}
          {needsRepair(machine) && (
            <button type="button" className={smallButton} disabled={busy} onClick={() => onRepair(machine)}>
              Volver a emparejar
            </button>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mb-2 ml-[48px] mr-2 text-[11px] text-danger select-text">
          {error}
        </p>
      )}

      {confirming && (
        <div role="alert" className="mx-2 mb-2.5 flex flex-wrap items-center gap-2.5 rounded-md bg-danger/7 px-3 py-2">
          <span className="min-w-0 flex-1 text-fg">{removeConfirmText(machine.name)}</span>
          <button
            type="button"
            className={buttonClass.danger}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await removeMachine(machine.machineId)
                setConfirming(false)
              })
            }
          >
            Quitar
          </button>
          <button type="button" className={buttonClass.ghost} disabled={busy} onClick={() => setConfirming(false)}>
            Cancelar
          </button>
        </div>
      )}

      {menu && menuButtonEl && (
        <MachineMenu
          machine={machine}
          spaces={spaces}
          hidden={hidden}
          live={live && !busy}
          anchor={menuButtonEl}
          onClose={() => setMenu(false)}
          actions={{
            changeIcon: () => setPicker({ returnFocus: menuButtonEl }),
            rename: () => setEditing(true),
            repair: () => onRepair(machine),
            reconnect: () => void run(() => getApi().machines.reconnect(machine.machineId)),
            disconnect: () => void run(() => getApi().machines.disconnect(machine.machineId)),
            remove: () => setConfirming(true),
            toggleSpace: (spaceId) =>
              void run(() => setHiddenSpaces(machine.machineId, toggleHiddenSpace(hidden, spaceId)))
          }}
        />
      )}
      {picker && iconButtonEl && (
        <MachineIconPicker
          machine={machine}
          anchor={iconButtonEl}
          returnFocus={picker.returnFocus}
          onClose={() => setPicker(null)}
        />
      )}
    </li>
  )
}

/**
 * «Tus máquinas»: una fila por máquina (este equipo y las emparejadas) con su icono del color de la conexión (el
 * estado, en su tooltip), nombre, dirección y resumen; el icono abre el selector de icono y el «⋯», el resto de
 * acciones. `connected`: la recién conectada (se lleva a la vista y se avisa encima). `localAddress`: el nombre
 * MagicDNS de este equipo.
 */
export function YourMachinesCard({
  connected,
  localAddress,
  onRepair
}: {
  connected: { machineId: string; text: string } | null
  localAddress: string | null
  onRepair(machine: MachineInfo): void
}): React.JSX.Element {
  const machines = useStore((s) => s.machines)
  const spaces = useStore((s) => s.spaces)
  const agents = useStore((s) => s.agents)
  const now = useNow()
  const ordered = orderMachines(machines)

  return (
    <Block title="Tus máquinas">
      {connected && (
        <p role="status" className="flex items-center gap-2 text-fg">
          <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-status-done/20 text-status-done">
            <CheckIcon className="size-3" />
          </span>
          {connected.text}
        </p>
      )}
      {ordered.length === 0 ? (
        <span className="text-dim">Cargando…</span>
      ) : (
        <ul aria-label="Tus máquinas" className="-mx-2 -my-2 flex flex-col">
          {ordered.map((machine) => (
            <MachineRow
              key={machine.machineId}
              machine={machine}
              address={machine.remote?.address ?? (machine.isLocal ? localAddress : null)}
              spaces={spaces.filter((s) => s.machineId === machine.machineId)}
              openAgents={openAgentsCount(agents, machine.machineId)}
              now={now}
              highlighted={connected?.machineId === machine.machineId}
              onRepair={onRepair}
            />
          ))}
        </ul>
      )}
    </Block>
  )
}
