import { useEffect, useState } from 'react'
import type { AutostartInfo, ListenInfo, MachineInfo } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { PLATFORM_LABEL } from '@renderer/lib/machines'
import { connectedText, devicesHelpText, renamedMachineName, renameTitle } from '@renderer/lib/remoteMachines'
import {
  AUTOSTART_HELP,
  PORT_INVALID_MESSAGE,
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
import { buttonClass, iconButton, inputBase, smallButton } from '../settings/ui'
import { PairCodeDialog } from '../thisMachine/PairCodeDialog'
import { TailscaleStatusLine } from '../thisMachine/TailscaleStatusLine'
import { useTailscale, type TailscaleState } from '../thisMachine/useTailscale'
import { MachineIcon } from '../ui/MachineIcon'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { Block, SectionFrame, SettingRow, Switch } from './parts'

const LISTEN_HELP =
  'Para usar este equipo desde el móvil u otro ordenador. Desactivado por defecto; cada dispositivo necesita un código.'
const TAILSCALE_HELP =
  'Tailscale une tus dispositivos en una red privada, estés donde estés, sin abrir puertos en el router. Gratis para uso personal.'
const PORT_HELP = 'Solo cámbialo si está ocupado. Los clientes lo detectan al emparejar.'
const PAIR_HELP = 'Un código de un solo uso que caduca a los 5 minutos. Escríbelo en el otro ordenador.'
const DEVICES_HINT = 'Para emparejar uno, activa «Permitir conexiones» y muestra un código.'
const STOP_HELP =
  'Cerrar la ventana no para los agentes: siguen en segundo plano. Esto cierra el anfitrión, sus agentes y servidores (quedan «de la última vez» para reanudarlos) y sale de Orquesta. Hazlo antes de bajar de versión.'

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
    <span role="alert" className="pl-[164px] text-[11px] text-danger select-text">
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
            <Tooltip content="Cambiar icono">
              <button
                type="button"
                aria-label="Cambiar el icono de este equipo"
                aria-haspopup="dialog"
                aria-expanded={pickerAnchor !== null}
                className="flex size-7 shrink-0 items-center justify-center rounded-md border border-line hover:bg-hover aria-expanded:bg-hover"
                onClick={(e) => {
                  const target = e.currentTarget
                  setPickerAnchor((open) => (open ? null : target))
                }}
              >
                <MachineIcon icon={machine.icon} tone="online" size={16} />
              </button>
            </Tooltip>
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
            <Tooltip content={renameTitle(machine.name)}>
              <button
                type="button"
                className={iconButton}
                aria-label={renameTitle(machine.name)}
                disabled={busy || editing}
                onClick={() => setEditing(true)}
              >
                <PencilIcon className="size-3" />
              </button>
            </Tooltip>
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
      help={invalid ? <span className="text-danger">{PORT_INVALID_MESSAGE}</span> : undefined}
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
      <span className="text-warn">{blocked}</span>
    ) : enabled && state ? (
      <span className={`select-text ${state.tone === 'warn' ? 'text-warn' : 'text-muted'}`}>{state.text}</span>
    ) : undefined

  return (
    <>
      <SettingRow title="Permitir conexiones" tip={LISTEN_HELP} help={help}>
        <Switch
          label="Permitir conexiones por Tailscale"
          checked={enabled}
          disabled={busy || listen === null || (blocked !== null && !enabled)}
          onChange={(checked) => void update({ enabled: checked })}
        />
        {enabled && (
          <Tooltip content={PAIR_HELP}>
            <button type="button" className={smallButton} onClick={() => setPairing(true)}>
              Mostrar código
            </button>
          </Tooltip>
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
        help={help.tone === 'warn' ? <span className="text-warn">{help.text}</span> : undefined}
      >
        <Switch
          label={title}
          checked={info?.enabled === true}
          disabled={busy || info === null || !info.supported}
          onChange={(checked) => void set(checked)}
        />
        {info?.disabledBySystem && (
          <button type="button" className={smallButton} disabled={busy} onClick={() => void set(true)}>
            Reactivar
          </button>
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
    <div className="flex flex-col gap-1.5 border-t border-line pt-3.5">
      <span className="flex items-center gap-2.5">
        <button type="button" className={buttonClass.danger} disabled={stopping} onClick={() => void stop()}>
          {stopping ? 'Parando…' : 'Parar este equipo'}
        </button>
        <HelpTip label="Más información: Parar este equipo">{STOP_HELP}</HelpTip>
      </span>
      {error && (
        <span role="alert" className="text-[11px] text-danger select-text">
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
        <button
          type="button"
          className={`${buttonClass.primary} flex items-center gap-1.5`}
          onClick={() => setWizard({ repair: null })}
        >
          <PlusIcon className="size-3" />
          Conectar máquina
        </button>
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
