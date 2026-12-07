import { useEffect, useRef, useState } from 'react'
import type { MachineInfo } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { agentColorVar } from '@renderer/lib/agentColors'
import { useNow } from '@renderer/lib/clock'
import { orderMachines, type MachineSpace } from '@renderer/lib/machines'
import {
  ADDRESS_TITLE,
  canDisconnect,
  canReconnect,
  DISCONNECT_TITLE,
  isMachineDown,
  machinesCountText,
  machineStatusLine,
  machineSystemText,
  machineVersionsText,
  needsRepair,
  openAgentsCount,
  openAgentsText,
  reconnectTitle,
  removeConfirmText,
  removeTitle,
  renameTitle,
  spaceChipTitle,
  toggleHiddenSpace,
  VERSIONS_TITLE,
  type MachineDot
} from '@renderer/lib/remoteMachines'
import { removeMachine, setHiddenSpaces } from '@renderer/state/remoteMachines'
import { useStore } from '@renderer/state/store'
import { CheckIcon, FolderIcon, PencilIcon, RestartIcon, TrashIcon, UnplugIcon } from '../icons'
import { MachineKindIcon } from '../MachineBadge'
import { buttonClass, Card, iconButton, inputBase, smallButton } from '../settings/ui'

const ROW_GRID = 'grid grid-cols-[36px_1.3fr_1.3fr_.9fr_96px] gap-x-4'

/** Punto de 8 px del estado: conectada, conectando (sin pulso), sin conexión (aro) o algo que arreglar. */
function StatusDot({ dot }: { dot: MachineDot }): React.JSX.Element {
  const cls =
    dot === 'online'
      ? 'bg-status-done'
      : dot === 'connecting'
        ? 'bg-status-working'
        : dot === 'warn'
          ? 'bg-warn'
          : 'border-[1.5px] border-dim'
  return <span aria-hidden="true" className={`inline-block size-2 shrink-0 rounded-full ${cls}`} />
}

/** Icono del tipo en su cuadro: servidor verde azulado, sobremesa acento y portátil apagado. */
function KindBadge({ machine }: { machine: MachineInfo }): React.JSX.Element {
  const kind = machine.kind ?? 'desktop'
  const color = kind === 'server' ? undefined : kind === 'desktop' ? 'text-accent' : 'text-muted'
  return (
    <span
      className={`flex size-9 items-center justify-center rounded-md bg-raised ${color ?? ''}`}
      style={kind === 'server' ? { color: agentColorVar('teal') } : undefined}
    >
      <MachineKindIcon kind={machine.kind} className="size-5" />
    </span>
  )
}

/** El nombre: doble clic (o el lápiz) lo edita; Enter o salir del campo guarda, Esc lo deja como estaba. */
function NameField({
  machine,
  editing,
  onEdit,
  onDone
}: {
  machine: MachineInfo
  editing: boolean
  onEdit(): void
  onDone(name: string | null): void
}): React.JSX.Element {
  const [draft, setDraft] = useState(machine.name)
  if (!editing) {
    return (
      <span
        className="truncate text-[13px] text-fg"
        onDoubleClick={machine.isLocal ? undefined : onEdit}
        title={machine.name}
      >
        {machine.name}
      </span>
    )
  }
  return (
    <input
      className={`${inputBase} w-full py-0.5 text-[13px]`}
      aria-label={`Nuevo nombre de ${machine.name}`}
      autoFocus
      value={draft}
      maxLength={200}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => onDone(draft)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') {
          // Que no cierre los ajustes.
          e.stopPropagation()
          onDone(null)
        }
      }}
    />
  )
}

function MachineRow({
  machine,
  spaces,
  openAgents,
  now,
  highlighted,
  onRepair
}: {
  machine: MachineInfo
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
  const rowRef = useRef<HTMLLIElement>(null)
  const status = machineStatusLine(machine, now)
  const down = isMachineDown(machine)
  const live = machine.isLocal || machine.status === 'online'
  const hidden = machine.remote?.hiddenSpaces ?? []
  const system = machineSystemText(machine)
  const versions = machineVersionsText(machine)
  const warnMessage = status.dot === 'warn' ? (machine.remote?.message ?? null) : null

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
    const next = name?.trim() ?? ''
    if (next === '' || next === machine.name) return
    void run(() => getApi().machines.rename(machine.machineId, next))
  }

  const dim = down ? 'opacity-50' : ''

  return (
    <li ref={rowRef} className="border-b border-line last:border-b-0" aria-label={machine.name}>
      <div className={`${ROW_GRID} items-start px-2 py-3`}>
        <span className={dim}>
          <KindBadge machine={machine} />
        </span>

        <div className="flex min-w-0 flex-col gap-0.5">
          <span className={`flex min-w-0 items-center gap-2 ${dim}`}>
            <NameField
              key={editing ? 'editing' : 'name'}
              machine={machine}
              editing={editing}
              onEdit={() => setEditing(true)}
              onDone={rename}
            />
            {machine.isLocal && (
              <span className="shrink-0 rounded-md border border-accent/35 bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent">
                Este equipo
              </span>
            )}
          </span>
          {system && <span className={`truncate text-[11px] text-muted ${dim}`}>{system}</span>}
          {versions && (
            <span className={`text-[11px] text-dim ${dim}`} title={VERSIONS_TITLE}>
              {versions}
            </span>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-2">
            <StatusDot dot={status.dot} />
            <span className={status.dot === 'off' ? 'text-muted' : status.dot === 'warn' ? 'text-warn' : 'text-fg'}>
              {status.text}
            </span>
          </span>
          <span className="truncate text-[11px] text-dim">{status.sub}</span>
          {machine.remote && (
            <span className={`truncate font-mono text-[11px] text-dim select-text ${dim}`} title={ADDRESS_TITLE}>
              {machine.remote.address}
            </span>
          )}
        </div>

        <div className={`flex min-w-0 flex-col gap-1 ${dim}`}>
          {spaces.length === 0 ? (
            <span className="text-[11px] text-dim">Sin spaces todavía</span>
          ) : (
            <ul aria-label={`Spaces de ${machine.name}`} className="flex flex-wrap gap-1">
              {spaces.map((space) => {
                const isHidden = hidden.includes(space.id)
                const chip = `flex max-w-full items-center gap-1 rounded-md border border-line px-1.5 py-0.5 text-[11px] ${
                  isHidden ? 'text-dim line-through' : 'text-muted'
                }`
                return (
                  <li key={space.id} className="min-w-0">
                    {machine.isLocal ? (
                      <span className={chip} title={space.path}>
                        <FolderIcon className="size-3 shrink-0" />
                        <span className="truncate">{space.name}</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className={`${chip} hover:bg-hover hover:text-fg disabled:cursor-default disabled:hover:bg-transparent`}
                        aria-pressed={!isHidden}
                        title={spaceChipTitle(space.path, isHidden)}
                        disabled={busy || !live}
                        onClick={() =>
                          void run(() => setHiddenSpaces(machine.machineId, toggleHiddenSpace(hidden, space.id)))
                        }
                      >
                        <FolderIcon className="size-3 shrink-0" />
                        <span className="truncate">{space.name}</span>
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          <span className="text-[11px] text-dim">{openAgentsText(openAgents, live)}</span>
        </div>

        <div className="flex items-center justify-end">
          {!machine.isLocal && (
            <>
              <button
                type="button"
                className={iconButton}
                title={renameTitle(machine.name)}
                aria-label={renameTitle(machine.name)}
                disabled={busy || editing}
                onClick={() => setEditing(true)}
              >
                <PencilIcon className="size-[13px]" />
              </button>
              <button
                type="button"
                className={iconButton}
                title={reconnectTitle(machine.name)}
                aria-label={reconnectTitle(machine.name)}
                disabled={busy || !canReconnect(machine)}
                onClick={() => void run(() => getApi().machines.reconnect(machine.machineId))}
              >
                <RestartIcon className="size-[13px]" />
              </button>
              <button
                type="button"
                className={iconButton}
                title={DISCONNECT_TITLE}
                aria-label={`Desconectar ${machine.name}`}
                disabled={busy || !canDisconnect(machine)}
                onClick={() => void run(() => getApi().machines.disconnect(machine.machineId))}
              >
                <UnplugIcon className="size-[13px]" />
              </button>
              <button
                type="button"
                className={`${iconButton} hover:text-danger`}
                title={removeTitle(machine.name)}
                aria-label={removeTitle(machine.name)}
                disabled={busy || confirming}
                onClick={() => setConfirming(true)}
              >
                <TrashIcon className="size-[13px]" />
              </button>
            </>
          )}
        </div>
      </div>

      {(warnMessage || needsRepair(machine)) && (
        <div className="mx-2 mb-2.5 flex flex-wrap items-center gap-2.5 text-[11px]">
          {warnMessage && <span className="min-w-0 flex-1 text-warn select-text">{warnMessage}</span>}
          {needsRepair(machine) && (
            <button type="button" className={smallButton} disabled={busy} onClick={() => onRepair(machine)}>
              Volver a emparejar
            </button>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mx-2 mb-2.5 text-[11px] text-danger select-text">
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
    </li>
  )
}

function LegendItem({ dot, children }: { dot: MachineDot; children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="flex items-center gap-1.5">
      <StatusDot dot={dot} />
      {children}
    </span>
  )
}

/**
 * «Tus máquinas»: este equipo y las emparejadas, con su estado, dirección, versiones, spaces y agentes abiertos, y
 * las acciones de cada remota (renombrar, reconectar, desconectar y quitar). `connected`: la recién conectada (se
 * lleva a la vista y se avisa encima).
 */
export function YourMachinesCard({
  connected,
  onRepair
}: {
  connected: { machineId: string; text: string } | null
  onRepair(machine: MachineInfo): void
}): React.JSX.Element {
  const machines = useStore((s) => s.machines)
  const spaces = useStore((s) => s.spaces)
  const agents = useStore((s) => s.agents)
  const now = useNow()
  const ordered = orderMachines(machines)

  return (
    <Card title="Tus máquinas" help={machinesCountText(ordered.length)}>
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
        <div className="-my-2 flex flex-col">
          <div aria-hidden="true" className={`${ROW_GRID} border-b border-line px-2 pb-1.5 text-[11px] text-dim`}>
            <span />
            <span>Máquina</span>
            <span>Estado y dirección</span>
            <span>Spaces</span>
            <span />
          </div>
          <ul aria-label="Tus máquinas" className="flex flex-col">
            {ordered.map((machine) => (
              <MachineRow
                key={machine.machineId}
                machine={machine}
                spaces={spaces.filter((s) => s.machineId === machine.machineId)}
                openAgents={openAgentsCount(agents, machine.machineId)}
                now={now}
                highlighted={connected?.machineId === machine.machineId}
                onRepair={onRepair}
              />
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-dim">
        <LegendItem dot="online">Conectada</LegendItem>
        <LegendItem dot="connecting">Conectando</LegendItem>
        <LegendItem dot="off">Sin conexión: se ve la última foto, atenuada</LegendItem>
      </div>
    </Card>
  )
}
