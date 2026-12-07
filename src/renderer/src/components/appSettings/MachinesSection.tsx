import { useCallback, useEffect, useState } from 'react'
import type { AutostartInfo, ListenInfo, MachineInfo, PairedDevice } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { PLATFORM_LABEL } from '@renderer/lib/machines'
import {
  DEVICES_EMPTY_TEXT,
  PORT_INVALID_MESSAGE,
  autostartHelp,
  deviceDetailText,
  listenBlockedReason,
  listenStateText,
  magicDnsName,
  parsePort,
  sortDevices
} from '@renderer/lib/thisMachine'
import { GlobeIcon, MonitorIcon } from '../icons'
import { buttonClass, Card, inputBase, smallButton } from '../settings/ui'
import { PairCodeDialog } from '../thisMachine/PairCodeDialog'
import { TailscaleStatusLine } from '../thisMachine/TailscaleStatusLine'
import { useTailscale, type TailscaleState } from '../thisMachine/useTailscale'
import { SectionFrame, SettingRow } from './parts'

const LISTEN_HELP =
  'Para usar este equipo desde el móvil u otro ordenador. Desactivado por defecto; cada dispositivo necesita un código.'
const TAILSCALE_HELP =
  'Tailscale une tus dispositivos en una red privada, estés donde estés, sin abrir puertos en el router. Gratis para uso personal.'
const SCOPE_FULL_HELP = 'Todo: lanzar y cerrar agentes, escribir en sus terminales y cambiar ajustes.'

/** La máquina de esta ventana (nombre y sistema), de la lista de máquinas del visor. */
function useLocalMachine(): MachineInfo | null {
  const [machine, setMachine] = useState<MachineInfo | null>(null)
  useEffect(() => {
    const api = getApi()
    const pick = (list: MachineInfo[]): void => setMachine(list.find((m) => m.isLocal) ?? null)
    let alive = true
    api.machines
      .list()
      .then((list) => alive && pick(list))
      .catch(() => undefined)
    const off = api.machines.onChanged(pick)
    return () => {
      alive = false
      off()
    }
  }, [])
  return machine
}

/** Un interruptor (`role=switch`). */
function Switch({
  label,
  checked,
  disabled,
  onChange
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange(checked: boolean): void
}): React.JSX.Element {
  return (
    <input
      type="checkbox"
      role="switch"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
  )
}

// ── Permitir conexiones por Tailscale ─────────────────────────────────────────────────────────────────────

function PortField({ listen, onSave }: { listen: ListenInfo; onSave(port: number): Promise<void> }): React.JSX.Element {
  const saved = String(listen.config.port)
  const [text, setText] = useState(saved)
  const [editing, setEditing] = useState(false)
  const value = editing ? text : saved
  const port = parsePort(value)
  const invalid = editing && port === null

  async function commit(): Promise<void> {
    setEditing(false)
    if (port === null || value === saved) {
      setText(saved)
      return
    }
    await onSave(port)
  }

  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2.5">
        <span className="text-muted">Puerto</span>
        <input
          className={`${inputBase} w-24 py-1 tabular-nums`}
          inputMode="numeric"
          aria-invalid={invalid}
          value={value}
          onFocus={() => {
            setText(saved)
            setEditing(true)
          }}
          onChange={(e) => {
            setEditing(true)
            setText(e.target.value)
          }}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            else if (e.key === 'Escape' && editing) {
              e.stopPropagation()
              setText(saved)
              setEditing(false)
            }
          }}
        />
      </label>
      <span className={`text-[11px] ${invalid ? 'text-danger' : 'text-dim'}`}>
        {invalid ? PORT_INVALID_MESSAGE : 'Solo cámbialo si está ocupado. Los clientes lo detectan al emparejar.'}
      </span>
    </div>
  )
}

function ListenRow({ tailscale }: { tailscale: TailscaleState }): React.JSX.Element {
  const [listen, setListen] = useState<ListenInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pairing, setPairing] = useState(false)

  useEffect(() => {
    const api = getApi().thisMachine
    let alive = true
    api
      .listen()
      .then((info) => alive && setListen(info))
      .catch((err: unknown) => alive && setError(errorMessage(err)))
    const off = api.onListenChanged(setListen)
    return () => {
      alive = false
      off()
    }
  }, [])

  async function update(patch: { enabled?: boolean; port?: number }): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      setListen(await getApi().thisMachine.setListen(patch))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const blocked = listenBlockedReason(tailscale.result, listen)
  const enabled = listen?.config.enabled === true
  const state = listen ? listenStateText(listen.state) : null

  return (
    <div className="flex flex-col gap-3">
      <SettingRow
        title="Permitir conexiones por Tailscale"
        help={blocked && !enabled ? <span className="text-warn">{blocked}</span> : LISTEN_HELP}
      >
        <Switch
          label="Permitir conexiones por Tailscale"
          checked={enabled}
          disabled={busy || listen === null || (blocked !== null && !enabled)}
          onChange={(checked) => void update({ enabled: checked })}
        />
      </SettingRow>
      {error && (
        <span role="alert" className="text-[11px] text-danger select-text">
          {error}
        </span>
      )}
      {enabled && listen && (
        <div className="flex max-w-[640px] flex-col gap-3.5 border-l-2 border-line pl-[18px]">
          {state && (
            <span className={`text-[11px] select-text ${state.tone === 'warn' ? 'text-warn' : 'text-muted'}`}>
              {state.text}
            </span>
          )}
          <PortField listen={listen} onSave={(port) => update({ port })} />
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2.5">
              <span className="text-muted">Emparejar un dispositivo nuevo</span>
              <button type="button" className={smallButton} onClick={() => setPairing(true)}>
                Mostrar código
              </button>
            </div>
            <span className="text-[11px] text-dim">
              Un código de un solo uso que caduca a los 5 minutos. Escríbelo en el otro ordenador.
            </span>
          </div>
        </div>
      )}
      {pairing && <PairCodeDialog onClose={() => setPairing(false)} />}
    </div>
  )
}

// ── Arrancar con el sistema ───────────────────────────────────────────────────────────────────────────────

function AutostartRow(): React.JSX.Element {
  const [info, setInfo] = useState<AutostartInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    getApi()
      .thisMachine.autostart()
      .then((next) => alive && setInfo(next))
      .catch((err: unknown) => alive && setError(errorMessage(err)))
    return () => {
      alive = false
    }
  }, [])

  async function set(enabled: boolean): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      setInfo(await getApi().thisMachine.setAutostart(enabled))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const help = autostartHelp(info)
  return (
    <div className="flex flex-col gap-1.5">
      <SettingRow
        title="Arrancar con el sistema"
        help={<span className={help.tone === 'warn' ? 'text-warn' : undefined}>{help.text}</span>}
      >
        {info?.disabledBySystem && (
          <button type="button" className={smallButton} disabled={busy} onClick={() => void set(true)}>
            Reactivar
          </button>
        )}
        <Switch
          label="Arrancar con el sistema"
          checked={info?.enabled === true}
          disabled={busy || info === null || !info.supported}
          onChange={(checked) => void set(checked)}
        />
      </SettingRow>
      {error && (
        <span role="alert" className="text-[11px] text-danger select-text">
          {error}
        </span>
      )}
    </div>
  )
}

// ── Parar este equipo ─────────────────────────────────────────────────────────────────────────────────────

/** «Parar este equipo»: cierra los agentes y servidores de esta máquina (siguen al cerrar la ventana) y sale. */
function StopRow(): React.JSX.Element {
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function stop(): Promise<void> {
    setStopping(true)
    setError(null)
    try {
      // Si se para, la app se cierra; si se cancela la confirmación, vuelve false.
      if (!(await getApi().thisMachine.stop())) setStopping(false)
    } catch (err) {
      setError(errorMessage(err))
      setStopping(false)
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <SettingRow
        title="Parar este equipo"
        help="Cerrar la ventana no para los agentes: siguen en segundo plano. Esto cierra el anfitrión, sus agentes y servidores (quedan «de la última vez» para reanudarlos) y sale de Orquesta. Hazlo antes de bajar de versión."
      >
        <button type="button" className={buttonClass.danger} disabled={stopping} onClick={() => void stop()}>
          {stopping ? 'Parando…' : 'Parar este equipo'}
        </button>
      </SettingRow>
      {error && (
        <span role="alert" className="text-[11px] text-danger select-text">
          No se pudo parar: {error}
        </span>
      )}
    </div>
  )
}

// ── Este equipo ───────────────────────────────────────────────────────────────────────────────────────────

function ThisMachineCard(): React.JSX.Element {
  const machine = useLocalMachine()
  const tailscale = useTailscale()
  const dns = magicDnsName(tailscale.result)
  const subtitle = [machine?.name, machine?.platform ? PLATFORM_LABEL[machine.platform] : null, dns]
    .filter((part): part is string => !!part)
    .join(' · ')

  return (
    <Card title="Este equipo" help={subtitle || undefined}>
      <div className="flex flex-col gap-1.5">
        <span className="text-fg">Tailscale</span>
        <TailscaleStatusLine tailscale={tailscale} />
        <span className="text-[11px] leading-snug text-dim">{TAILSCALE_HELP}</span>
      </div>
      <ListenRow tailscale={tailscale} />
      <AutostartRow />
      <StopRow />
    </Card>
  )
}

// ── Dispositivos emparejados ──────────────────────────────────────────────────────────────────────────────

function DeviceRow({
  device,
  now,
  onRevoke
}: {
  device: PairedDevice
  now: number
  onRevoke(): Promise<void>
}): React.JSX.Element {
  const [confirming, setConfirming] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const Icon = device.kind === 'web' ? GlobeIcon : MonitorIcon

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
      <div className="grid grid-cols-[24px_1fr_auto_auto] items-center gap-x-4 px-2 py-2.5">
        <Icon className="size-4 text-muted" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-fg">{device.name}</span>
          <span className="truncate text-[11px] text-dim select-text">{deviceDetailText(device, now)}</span>
        </div>
        <span
          className="rounded-md border border-accent/35 bg-accent/10 px-1.5 py-0.5 text-[10.5px] text-accent"
          title={SCOPE_FULL_HELP}
        >
          Todo
        </span>
        <button
          type="button"
          className={buttonClass.danger}
          title="Revocar: deja de poder conectarse al momento"
          aria-label={`Revocar ${device.name}`}
          disabled={confirming || revoking}
          onClick={() => setConfirming(true)}
        >
          Revocar
        </button>
      </div>
      {confirming && (
        <div role="alert" className="mx-2 mb-2.5 flex flex-wrap items-center gap-2.5 rounded-md bg-danger/7 px-3 py-2">
          <span className="flex-1 text-fg">¿Revocar «{device.name}»? Dejará de poder conectarse a este equipo al momento.</span>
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

function PairedDevicesCard(): React.JSX.Element {
  const [devices, setDevices] = useState<PairedDevice[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const api = getApi().thisMachine
    let alive = true
    api
      .devices()
      .then((list) => alive && setDevices(list))
      .catch((err: unknown) => alive && setError(errorMessage(err)))
    const off = api.onDevicesChanged((list) => {
      setNow(Date.now())
      setDevices(list)
    })
    // «visto hace…» al día.
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      alive = false
      off()
      clearInterval(timer)
    }
  }, [])

  const revoke = useCallback(async (deviceId: string) => {
    setError(null)
    try {
      setDevices(await getApi().thisMachine.revokeDevice(deviceId))
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [])

  return (
    <Card
      title="Dispositivos emparejados"
      help="Quién puede conectarse a este equipo. Revocar corta el acceso al momento."
    >
      {error && (
        <span role="alert" className="text-[11px] text-danger select-text">
          {error}
        </span>
      )}
      {devices === null ? (
        !error && <span className="text-dim">Cargando…</span>
      ) : devices.length === 0 ? (
        <span className="text-dim">{DEVICES_EMPTY_TEXT}</span>
      ) : (
        <ul aria-label="Dispositivos emparejados" className="-my-2 flex flex-col">
          {sortDevices(devices).map((device) => (
            <DeviceRow key={device.id} device={device} now={now} onRevoke={() => revoke(device.id)} />
          ))}
        </ul>
      )}
    </Card>
  )
}

/** Ajustes → Máquinas: este equipo (Tailscale, conexiones, arranque, parar) y los dispositivos emparejados con él. */
export function MachinesSection(): React.JSX.Element {
  return (
    <SectionFrame
      title="Máquinas"
      subtitle="Los ordenadores y servidores donde corren tus agentes. Cada uno tiene sus repos y su Claude Code."
    >
      {/* «Tus máquinas» y «＋ Conectar una máquina» van aquí encima (paso 11 del plan). */}
      <ThisMachineCard />
      <PairedDevicesCard />
    </SectionFrame>
  )
}
