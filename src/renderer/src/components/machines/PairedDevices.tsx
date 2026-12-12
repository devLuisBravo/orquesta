import { useCallback, useEffect, useState } from 'react'
import type { MachineInfo, PairedDevice } from '@shared/types'
import { errorMessage, machineApi } from '@renderer/lib/api'
import { orderMachines } from '@renderer/lib/machines'
import { machineTone } from '@renderer/lib/machineIcons'
import {
  DEVICES_EMPTY_REMOTE_TEXT,
  devicesOfflineText,
  isMachineDown,
  isViewerDevice,
  REVOKE_TITLE,
  revokeConfirmText,
  revokeSelfTitle
} from '@renderer/lib/remoteMachines'
import { deviceDetailText, sortDevices } from '@renderer/lib/thisMachine'
import { useStore } from '@renderer/state/store'
import { GlobeIcon, MonitorIcon } from '../icons'
import { buttonClass, Notice } from '../settings/ui'
import { MachineIcon } from '../ui/MachineIcon'
import { Tooltip } from '../ui/Tooltip'

const SCOPE_FULL_HELP = 'Todo: lanzar y cerrar agentes, escribir en sus terminales y cambiar ajustes.'

/** La última lista vista de cada máquina: la de una sin conexión se sigue enseñando (atenuada). */
const lastDevices = new Map<string, PairedDevice[]>()

/** Las máquinas de la lista; si aún no ha llegado, al menos este equipo. */
function useMachines(): MachineInfo[] {
  const machines = useStore((s) => s.machines)
  const localMachineId = useStore((s) => s.localMachineId)
  if (machines.length > 0) return orderMachines(machines)
  return [
    {
      machineId: localMachineId,
      name: 'Este equipo',
      isLocal: true,
      status: 'online',
      lastSeenAt: null,
      platform: null,
      kind: null,
      icon: 'desktop',
      hostIcon: null,
      hostVersion: null,
      claudeVersion: null,
      collapsed: false,
      remote: null
    }
  ]
}

/**
 * Los dispositivos de cada máquina con anfitrión al alcance (este equipo y las remotas conectadas), al día con sus
 * avisos. Las demás se quedan con lo último que se vio.
 */
function useDevices(machines: readonly MachineInfo[]): {
  lists: Record<string, PairedDevice[]>
  errors: Record<string, string>
  /** Cuándo llegó la última lista (para «conectado ahora»). */
  updatedAt: number
  setList(machineId: string, list: PairedDevice[]): void
  setError(machineId: string, error: string | null): void
} {
  const [lists, setLists] = useState<Record<string, PairedDevice[]>>(() => Object.fromEntries(lastDevices))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [updatedAt, setUpdatedAt] = useState(0)

  const setList = useCallback((machineId: string, list: PairedDevice[]) => {
    lastDevices.set(machineId, list)
    setLists((prev) => ({ ...prev, [machineId]: list }))
    setUpdatedAt(Date.now())
  }, [])
  const setError = useCallback((machineId: string, error: string | null) => {
    setErrors((prev) => {
      const next = { ...prev }
      if (error === null) delete next[machineId]
      else next[machineId] = error
      return next
    })
  }, [])

  const reachable = machines
    .filter((m) => m.isLocal || m.status === 'online')
    .map((m) => m.machineId)
    .join(' ')
  useEffect(() => {
    const ids = reachable === '' ? [] : reachable.split(' ')
    let alive = true
    const offs = ids.map((machineId) => {
      const api = machineApi(machineId).devices
      api
        .list()
        .then((list) => {
          if (!alive) return
          setList(machineId, list)
          setError(machineId, null)
        })
        .catch((err: unknown) => alive && setError(machineId, errorMessage(err)))
      return api.onChanged((list) => setList(machineId, list))
    })
    return () => {
      alive = false
      for (const off of offs) off()
    }
  }, [reachable, setList, setError])

  return { lists, errors, updatedAt, setList, setError }
}

function DeviceRow({
  device,
  machine,
  now,
  onRevoke
}: {
  device: PairedDevice
  machine: MachineInfo
  now: number
  onRevoke(): Promise<void>
}): React.JSX.Element {
  const [confirming, setConfirming] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const Icon = device.kind === 'web' ? GlobeIcon : MonitorIcon
  const self = isViewerDevice(device, machine)
  const down = isMachineDown(machine)

  async function revoke(): Promise<void> {
    setRevoking(true)
    try {
      await onRevoke()
    } finally {
      setRevoking(false)
      setConfirming(false)
    }
  }

  return (
    <li className="border-b border-line last:border-b-0">
      <div className="grid grid-cols-[16px_minmax(0,1fr)_auto_auto] items-center gap-x-3 py-1.5">
        <Icon className="size-3.5 text-muted" />
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-fg">{device.name}</span>
          {self && (
            <span className="shrink-0 rounded-full border border-line bg-raised px-1.5 py-px text-[10.5px] text-muted">
              este equipo
            </span>
          )}
          <span className="min-w-0 truncate text-[11px] text-dim select-text">{deviceDetailText(device, now)}</span>
        </span>
        <Tooltip content={SCOPE_FULL_HELP}>
          <span tabIndex={0} className="rounded-md border border-line px-1.5 py-px text-[10.5px] text-muted">
            Todo
          </span>
        </Tooltip>
        <Tooltip content={self ? revokeSelfTitle(machine.name) : REVOKE_TITLE}>
          <span className="flex">
            <button
              type="button"
              className={`${buttonClass.danger} px-2.5 py-1`}
              aria-label={`Revocar ${device.name}`}
              disabled={confirming || revoking || self || down}
              onClick={() => setConfirming(true)}
            >
              Revocar
            </button>
          </span>
        </Tooltip>
      </div>
      {confirming && (
        <div role="alert" className="mb-2 flex flex-wrap items-center gap-2.5 rounded-md bg-danger/7 px-3 py-2">
          <span className="flex-1 text-fg">{revokeConfirmText(device.name, machine)}</span>
          <button type="button" className={buttonClass.danger} disabled={revoking} onClick={() => void revoke()}>
            {revoking ? 'Revocando…' : 'Revocar'}
          </button>
          <button type="button" className={buttonClass.ghost} disabled={revoking} onClick={() => setConfirming(false)}>
            Cancelar
          </button>
        </div>
      )}
    </li>
  )
}

/** Una pestaña por máquina (con más de una): icono, nombre y cuántos dispositivos tiene (si se sabe). */
function MachinePicker({
  machines,
  selectedId,
  counts,
  onSelect
}: {
  machines: readonly MachineInfo[]
  selectedId: string
  counts: Record<string, PairedDevice[]>
  onSelect(machineId: string): void
}): React.JSX.Element {
  return (
    <div role="radiogroup" aria-label="Máquina" className="flex flex-wrap gap-0.5 self-start rounded-md border border-line bg-bg p-0.5">
      {machines.map((m) => {
        const checked = m.machineId === selectedId
        const count = counts[m.machineId]?.length
        return (
          <button
            key={m.machineId}
            type="button"
            role="radio"
            aria-checked={checked}
            onClick={() => onSelect(m.machineId)}
            className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] ${
              checked ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-hover hover:text-fg'
            } ${isMachineDown(m) ? 'opacity-60' : ''}`}
          >
            <MachineIcon icon={m.icon} tone={machineTone(m)} size={12} />
            <span className="max-w-40 truncate">{m.name}</span>
            {count !== undefined && <span className="text-dim tabular-nums">{count}</span>}
          </button>
        )
      })}
    </div>
  )
}

/**
 * Dispositivos emparejados (fila «Dispositivos» de «Este equipo»): quién puede conectarse a cada máquina (con un
 * selector si hay más de una) y revocarlo. Los de una remota van por su anfitrión; sin conexión, la lista de la última
 * vez, atenuada y sin cambios.
 */
export function PairedDevices(): React.JSX.Element {
  const machines = useMachines()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [tick, setTick] = useState(() => Date.now())
  const { lists, errors, updatedAt, setList, setError } = useDevices(machines)
  const machine = machines.find((m) => m.machineId === selectedId) ?? machines.find((m) => m.isLocal) ?? machines[0]

  useEffect(() => {
    // «visto hace…» al día.
    const timer = setInterval(() => setTick(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  // Una lista recién llegada se mira con la hora de su llegada («conectado ahora»).
  const now = Math.max(tick, updatedAt)
  const devices = machine ? (lists[machine.machineId] ?? null) : null

  async function revoke(target: MachineInfo, deviceId: string): Promise<void> {
    setError(target.machineId, null)
    try {
      setList(target.machineId, await machineApi(target.machineId).devices.revoke(deviceId))
    } catch (err) {
      setError(target.machineId, errorMessage(err))
    }
  }

  const error = machine ? (errors[machine.machineId] ?? null) : null
  const down = machine ? isMachineDown(machine) : false

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      {machines.length > 1 && machine && (
        <MachinePicker machines={machines} selectedId={machine.machineId} counts={lists} onSelect={setSelectedId} />
      )}
      {machine && down && <Notice tone="warn">{devicesOfflineText(machine.name)}</Notice>}
      {error && (
        <span role="alert" className="text-[11px] text-danger select-text">
          {error}
        </span>
      )}
      {!machine ? null : devices === null ? (
        !error && !down && <span className="text-dim">Cargando…</span>
      ) : devices.length === 0 ? (
        <span className={`text-muted ${down ? 'opacity-55' : ''}`}>{DEVICES_EMPTY_REMOTE_TEXT}</span>
      ) : (
        <ul aria-label="Dispositivos emparejados" className={`-mt-1 flex flex-col ${down ? 'opacity-55' : ''}`}>
          {sortDevices(devices).map((device) => (
            <DeviceRow
              key={device.id}
              device={device}
              machine={machine}
              now={now}
              onRevoke={() => revoke(machine, device.id)}
            />
          ))}
        </ul>
      )}
    </div>
  )
}
