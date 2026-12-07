import { useEffect, useState } from 'react'
import type { AutostartInfo, ListenInfo, MachineInfo } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { PLATFORM_LABEL } from '@renderer/lib/machines'
import { connectedText, renamedMachineName, renameTitle } from '@renderer/lib/remoteMachines'
import {
  PORT_INVALID_MESSAGE,
  autostartHelp,
  listenBlockedReason,
  listenStateText,
  magicDnsName,
  parsePort
} from '@renderer/lib/thisMachine'
import { PencilIcon } from '../icons'
import { ConnectMachineWizard } from '../machines/ConnectMachineWizard'
import { MachineNameInput } from '../machines/MachineNameField'
import { PairedDevicesCard } from '../machines/PairedDevicesCard'
import { YourMachinesCard } from '../machines/YourMachinesCard'
import { buttonClass, Card, iconButton, inputBase, smallButton } from '../settings/ui'
import { PairCodeDialog } from '../thisMachine/PairCodeDialog'
import { TailscaleStatusLine } from '../thisMachine/TailscaleStatusLine'
import { useTailscale, type TailscaleState } from '../thisMachine/useTailscale'
import { SectionFrame, SettingRow } from './parts'

const LISTEN_HELP =
  'Para usar este equipo desde el móvil u otro ordenador. Desactivado por defecto; cada dispositivo necesita un código.'
const TAILSCALE_HELP =
  'Tailscale une tus dispositivos en una red privada, estés donde estés, sin abrir puertos en el router. Gratis para uso personal.'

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

/**
 * Subtítulo de «Este equipo»: «{nombre} · {SO} · {MagicDNS}». El nombre se cambia con doble clic o con el lápiz:
 * Enter o salir del campo guarda (vacío no), Esc cancela. Lo guarda su anfitrión en `host.json`.
 */
function ThisMachineSubtitle({ machine, rest }: { machine: MachineInfo | null; rest: string }): React.JSX.Element | null {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!machine) return rest ? <span>{rest}</span> : null
  const name = machine.name

  async function rename(draft: string | null): Promise<void> {
    setEditing(false)
    const next = renamedMachineName(draft, name)
    if (next === null) return
    setBusy(true)
    setError(null)
    try {
      await getApi().thisMachine.rename(next)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="flex flex-col gap-0.5" data-this-machine-name>
      <span className="flex min-w-0 items-center gap-1.5">
        {editing ? (
          <span className="w-56 max-w-full">
            <MachineNameInput name={name} onDone={(draft) => void rename(draft)} />
          </span>
        ) : (
          <span className="truncate" title={name} onDoubleClick={() => setEditing(true)}>
            {name}
          </span>
        )}
        <button
          type="button"
          className={iconButton}
          title={renameTitle(name)}
          aria-label={renameTitle(name)}
          disabled={busy || editing}
          onClick={() => setEditing(true)}
        >
          <PencilIcon className="size-3" />
        </button>
        {rest && <span className="truncate">· {rest}</span>}
      </span>
      {error && (
        <span role="alert" className="text-danger select-text">
          {error}
        </span>
      )}
    </span>
  )
}

function ThisMachineCard(): React.JSX.Element {
  const machine = useLocalMachine()
  const tailscale = useTailscale()
  const dns = magicDnsName(tailscale.result)
  const rest = [machine?.platform ? PLATFORM_LABEL[machine.platform] : null, dns]
    .filter((part): part is string => !!part)
    .join(' · ')

  return (
    <Card title="Este equipo" help={machine || rest ? <ThisMachineSubtitle machine={machine} rest={rest} /> : undefined}>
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

/**
 * Ajustes → Máquinas: «Tus máquinas» (con «＋ Conectar una máquina»), este equipo (Tailscale, conexiones, arranque,
 * parar) y los dispositivos emparejados con cada máquina.
 */
export function MachinesSection(): React.JSX.Element {
  const [wizard, setWizard] = useState<{ repair: MachineInfo | null } | null>(null)
  const [connected, setConnected] = useState<{ machineId: string; text: string } | null>(null)

  return (
    <SectionFrame
      title="Máquinas"
      subtitle="Los ordenadores y servidores donde corren tus agentes. Cada uno tiene sus repos y su Claude Code."
      actions={
        <button type="button" className={buttonClass.primary} onClick={() => setWizard({ repair: null })}>
          ＋ Conectar una máquina
        </button>
      }
    >
      <YourMachinesCard connected={connected} onRepair={(machine) => setWizard({ repair: machine })} />
      <ThisMachineCard />
      <PairedDevicesCard />
      {wizard && (
        <ConnectMachineWizard
          repair={wizard.repair}
          onClose={() => setWizard(null)}
          onConnected={(machine, name) => setConnected({ machineId: machine.machineId, text: connectedText(name) })}
        />
      )}
    </SectionFrame>
  )
}
