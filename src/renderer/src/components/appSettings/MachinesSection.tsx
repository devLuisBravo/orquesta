import { useEffect, useState } from 'react'
import type { AutostartInfo, ListenInfo, MachineInfo } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { PLATFORM_LABEL } from '@renderer/lib/machines'
import { connectedText, devicesHelpText, renamedMachineName, renameTitle } from '@renderer/lib/remoteMachines'
import {
  AUTOSTART_HELP,
  PORT_INVALID_MESSAGE,
  TAILSCALE_HELP,
  autostartHelp,
  listenBlockedReason,
  listenStateText,
  magicDnsName,
  parsePort
} from '@renderer/lib/thisMachine'
import { useStore } from '@renderer/state/store'
import { PencilIcon, PlusIcon } from '../icons'
import { ConnectMachineWizard } from '../machines/ConnectMachineWizard'
import { MachineIconPicker } from '../machines/MachineIconPicker'
import { MachineNameInput } from '../machines/MachineNameField'
import { PairedDevices } from '../machines/PairedDevices'
import { YourMachinesCard } from '../machines/YourMachinesCard'
import { inputBase } from '../settings/ui'
import { Button, IconButton } from '../ui/Button'
import { PairCodeDialog } from '../thisMachine/PairCodeDialog'
import { TailscaleStatusLine } from '../thisMachine/TailscaleStatusLine'
import { useTailscale, type TailscaleState } from '../thisMachine/useTailscale'
import { MachineIcon } from '../ui/MachineIcon'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { Block, SectionFrame, SettingRow, Switch } from './parts'

const LISTEN_HELP =
  'Para usar este equipo desde otro dispositivo. Cada uno necesita un código.'
const PORT_HELP = 'Solo cámbialo si está ocupado.'
const PAIR_HELP = 'Código de un solo uso, caduca a los 5 minutos.'
const DEVICES_HINT = 'Activa «Permitir conexiones» y muestra un código.'
const STOP_HELP =
  'Cierra el anfitrión, sus agentes y servidores, y sale de Orquesta.'

/** La máquina de esta ventana (nombre, icono y sistema), de la lista de máquinas del visor. */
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

/** Error de una fila, siempre visible. */
function RowError({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span role="alert" className="pl-[200px] text-[12px] text-error select-text">
      {children}
    </span>
  )
}

// ── Nombre e icono ────────────────────────────────────────────────────────────────────────────────────────

/**
 * «Nombre»: el icono (abre el selector), el nombre y su sistema. El nombre se cambia con doble clic o con el lápiz:
 * Enter o salir del campo guarda (vacío no), Esc cancela. Lo guarda su anfitrión en `host.json`, como el icono.
 */
function NameRow({ machine }: { machine: MachineInfo | null }): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null)

  async function rename(draft: string | null, name: string): Promise<void> {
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
    <>
      <SettingRow title="Nombre">
        {machine ? (
          <span className="flex min-w-0 items-center gap-2" data-this-machine-name>
            <IconButton
              label="Cambiar el icono de este equipo"
              tip="Cambiar icono"
              aria-haspopup="dialog"
              aria-expanded={pickerAnchor !== null}
              className="size-8 shrink-0 aria-expanded:bg-selected"
              onClick={(e) => {
                const target = e.currentTarget
                setPickerAnchor((open) => (open ? null : target))
              }}
            >
              <MachineIcon icon={machine.icon} tone="online" size={16} />
            </IconButton>
            {editing ? (
              <span className="w-56 max-w-full">
                <MachineNameInput name={machine.name} onDone={(draft) => void rename(draft, machine.name)} />
              </span>
            ) : (
              <Tooltip content="Doble clic para renombrar">
                <span className="truncate text-[13px] text-fg" onDoubleClick={() => setEditing(true)}>
                  {machine.name}
                </span>
              </Tooltip>
            )}
            <IconButton
              label={renameTitle(machine.name)}
              className="size-7 shrink-0"
              disabled={busy || editing}
              onClick={() => setEditing(true)}
            >
              <PencilIcon className="size-3.5" />
            </IconButton>
            {machine.platform && <span className="shrink-0 text-dim">{PLATFORM_LABEL[machine.platform]}</span>}
          </span>
        ) : (
          <span className="text-dim">Cargando…</span>
        )}
      </SettingRow>
      {error && <RowError>{error}</RowError>}
      {machine && pickerAnchor && (
        <MachineIconPicker machine={machine} anchor={pickerAnchor} onClose={() => setPickerAnchor(null)} />
      )}
    </>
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
    <SettingRow
      title="Puerto"
      tip={PORT_HELP}
      help={invalid ? <span className="text-error">{PORT_INVALID_MESSAGE}</span> : undefined}
    >
      <input
        aria-label="Puerto"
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
    </SettingRow>
  )
}

/** «Permitir conexiones» (con «Mostrar código» al lado) y, activado, su puerto. */
function ListenRows({ tailscale }: { tailscale: TailscaleState }): React.JSX.Element {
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
  const help =
    blocked && !enabled ? (
      <span className="text-needs">{blocked}</span>
    ) : enabled && state ? (
      <span className={`select-text ${state.tone === 'warn' ? 'text-needs' : 'text-muted'}`}>{state.text}</span>
    ) : undefined

  return (
    <>
      <SettingRow title="Permitir conexiones" tip={`${LISTEN_HELP}\n${PAIR_HELP}`} help={help}>
        <Switch
          label="Permitir conexiones por Tailscale"
          checked={enabled}
          disabled={busy || listen === null || (blocked !== null && !enabled)}
          onChange={(checked) => void update({ enabled: checked })}
        />
        {enabled && (
          <Button size="sm" onClick={() => setPairing(true)}>
            Mostrar código
          </Button>
        )}
      </SettingRow>
      {error && <RowError>{error}</RowError>}
      {enabled && listen && <PortField listen={listen} onSave={(port) => update({ port })} />}
      {pairing && <PairCodeDialog onClose={() => setPairing(false)} />}
    </>
  )
}

// ── Arrancar con el sistema ───────────────────────────────────────────────────────────────────────────────

function AutostartRow(): React.JSX.Element {
  const platform = useStore((s) => s.appInfo?.platform ?? null)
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
  const title = platform === 'win32' ? 'Arrancar con Windows' : 'Arrancar con el sistema'
  return (
    <>
      <SettingRow
        title={title}
        tip={help.tone === 'warn' ? AUTOSTART_HELP : help.text}
        help={help.tone === 'warn' ? <span className="text-needs">{help.text}</span> : undefined}
      >
        <Switch
          label={title}
          checked={info?.enabled === true}
          disabled={busy || info === null || !info.supported}
          onChange={(checked) => void set(checked)}
        />
        {info?.disabledBySystem && (
          <Button size="sm" disabled={busy} onClick={() => void set(true)}>
            Reactivar
          </Button>
        )}
      </SettingRow>
      {error && <RowError>{error}</RowError>}
    </>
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
    <div className="flex flex-col gap-1.5 border-t border-hairline pt-3.5">
      <span className="flex items-center gap-2.5">
        <Button danger disabled={stopping} onClick={() => void stop()}>
          {stopping ? 'Parando…' : 'Parar este equipo'}
        </Button>
        <HelpTip label="Más información: Parar este equipo">{STOP_HELP}</HelpTip>
      </span>
      {error && (
        <span role="alert" className="text-[12px] text-error select-text">
          No se pudo parar: {error}
        </span>
      )}
    </div>
  )
}

// ── Este equipo ───────────────────────────────────────────────────────────────────────────────────────────

function ThisMachineCard({ tailscale }: { tailscale: TailscaleState }): React.JSX.Element {
  const machine = useLocalMachine()
  const machineCount = useStore((s) => s.machines.length)
  return (
    <Block title="Este equipo">
      <NameRow machine={machine} />
      <SettingRow title="Tailscale">
        <TailscaleStatusLine tailscale={tailscale} tip={TAILSCALE_HELP} />
      </SettingRow>
      <ListenRows tailscale={tailscale} />
      <SettingRow
        title="Dispositivos"
        tip={`${devicesHelpText(Math.max(machineCount, 1))}\n${DEVICES_HINT}`}
        tipBesideTitle
      >
        <PairedDevices />
      </SettingRow>
      <AutostartRow />
      <StopRow />
    </Block>
  )
}

/**
 * Ajustes → Máquinas: «Tus máquinas» (con «Conectar máquina» arriba) y este equipo (nombre e icono, Tailscale,
 * conexiones, dispositivos emparejados, arranque y parar).
 */
export function MachinesSection(): React.JSX.Element {
  const [wizard, setWizard] = useState<{ repair: MachineInfo | null } | null>(null)
  const [connected, setConnected] = useState<{ machineId: string; text: string } | null>(null)
  const tailscale = useTailscale()

  return (
    <SectionFrame
      title="Máquinas"
      actions={
        <Button variant="primary" onClick={() => setWizard({ repair: null })}>
          <PlusIcon className="size-3.5" />
          Conectar máquina
        </Button>
      }
    >
      <YourMachinesCard
        connected={connected}
        localAddress={magicDnsName(tailscale.result)}
        onRepair={(machine) => setWizard({ repair: machine })}
      />
      <ThisMachineCard tailscale={tailscale} />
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
