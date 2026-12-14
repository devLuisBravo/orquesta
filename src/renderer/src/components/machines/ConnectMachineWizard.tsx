import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MachineInfo, MachinePeer } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { useNow } from '@renderer/lib/clock'
import {
  addressError,
  cleanPairCodeInput,
  connectingText,
  machineNameOrDefault,
  machineStatusLine,
  machineSystemText,
  pairCodeError,
  PAIR_CODE_LENGTH,
  peerTitle,
  repairIntroText,
  spacesFoundHelp,
  WIZARD_STEP_NAMES,
  wizardStepText,
  wizardVersionsText,
  type WizardStep
} from '@renderer/lib/remoteMachines'
import { machineTone } from '@renderer/lib/machineIcons'
import { TAILSCALE_DOWNLOAD_URL, TAILSCALE_REQUIRED, tailscaleReady } from '@renderer/lib/thisMachine'
import { setHiddenSpaces } from '@renderer/state/remoteMachines'
import { useStore } from '@renderer/state/store'
import { CheckIcon, FolderIcon, MonitorIcon } from '../icons'
import { useDialogFocus } from '../dialogs/useDialogFocus'
import '../dialogs/dialogs.css'
import { inputBase } from '../settings/ui'
import { Button, IconButton } from '../ui/Button'
import { CloseSmall } from '../ui/UiIcons'
import { MachineIcon } from '../ui/MachineIcon'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { TailscaleRequired } from '../thisMachine/TailscaleRequired'
import { useTailscale, type TailscaleState } from '../thisMachine/useTailscale'

const STEPS: WizardStep[] = [1, 2, 3]

/** Los equipos de la tailnet en línea (del anfitrión de este equipo), cuando Tailscale está en marcha. */
function usePeers(enabled: boolean): { peers: MachinePeer[] | null; error: string | null } {
  const [peers, setPeers] = useState<MachinePeer[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    getApi()
      .machines.peers()
      .then((list) => {
        if (!alive) return
        setPeers(list)
        setError(null)
      })
      .catch((err: unknown) => alive && setError(errorMessage(err)))
    return () => {
      alive = false
    }
  }, [enabled])
  return { peers, error }
}

function StepBar({ step }: { step: WizardStep }): React.JSX.Element {
  return (
    <ol aria-label="Pasos" className="grid grid-cols-3 gap-2 px-6 pt-2">
      {STEPS.map((n) => (
        <li key={n} aria-current={n === step ? 'step' : undefined} className="flex flex-col gap-1">
          <span className={`h-[3px] rounded-pill ${n <= step ? 'bg-fg' : 'bg-track'} ${n < step ? 'opacity-40' : ''}`} />
          <span className={`text-[12px] ${n === step ? 'font-semibold text-fg' : 'text-dim'}`}>{WIZARD_STEP_NAMES[n]}</span>
        </li>
      ))}
    </ol>
  )
}

// ── Paso 1 · Elige ────────────────────────────────────────────────────────────────────────────────────────

function ChooseStep({
  tailscale,
  address,
  error,
  onAddress,
  onNext
}: {
  tailscale: TailscaleState
  address: string
  error: string | null
  onAddress(address: string): void
  onNext(): void
}): React.JSX.Element {
  const ready = tailscaleReady(tailscale.result)
  const { peers, error: peersError } = usePeers(ready)
  const fieldId = useId()
  const errorId = useId()

  // Sin Tailscale listo en este equipo no se llega a ninguna: se dice aquí mismo, con el botón para arreglarlo, y no
  // se deja seguir hasta que esté (se vuelve a mirar solo).
  if (!ready) {
    return tailscale.result === null ? (
      <span className="text-dim">Comprobando Tailscale…</span>
    ) : (
      <TailscaleRequired tailscale={tailscale} />
    )
  }

  return (
    <>
      <p className="flex items-center gap-2 text-[13px] text-fg">
        ¿A qué máquina te conectas?
        <HelpTip label="Más información: qué necesita la otra máquina" maxWidth={340}>
          Orquesta abierto, «Permitir conexiones» activado y en tu red de Tailscale.{'\n'}Código: Ajustes → Máquinas →
          Este equipo → «Mostrar código».
        </HelpTip>
        <Button
          variant="link"
          className="ml-auto text-[12px]"
          onClick={() => void getApi().shell.openExternal(TAILSCALE_DOWNLOAD_URL)}
        >
          ↗ Instalar Tailscale
        </Button>
      </p>
      <div className="flex flex-col gap-1.5">
        <span className="text-muted">En tu red de Tailscale:</span>
        {peersError ? (
          <span className="text-[12px] text-error select-text">{peersError}</span>
        ) : peers === null ? (
          <span className="text-[12px] text-dim">Buscando equipos…</span>
        ) : peers.length === 0 ? (
          <span className="text-[12px] text-dim">No hay otros equipos en línea en tu red de Tailscale.</span>
        ) : (
          <ul aria-label="Equipos de tu red de Tailscale" className="flex flex-wrap gap-1.5">
            {peers.map((peer) => {
              const selected = peer.address === address.trim()
              const taken = peer.connectedAs !== null
              return (
                <li key={peer.id}>
                  <Tooltip content={peerTitle(peer)}>
                    <span className="flex">
                      <button
                        type="button"
                        aria-pressed={selected}
                        disabled={taken}
                        onClick={() => onAddress(peer.address)}
                        className={`flex h-7 items-center gap-1.5 rounded-pill px-3 text-[13px] disabled:cursor-default disabled:opacity-50 ${
                          selected
                            ? 'bg-selected text-fg shadow-[inset_0_0_0_1px_var(--color-accent)]'
                            : 'bg-chip text-muted hover:bg-chip-hover hover:text-fg'
                        }`}
                      >
                        <MonitorIcon className="size-3.5" />
                        {peer.hostName || peer.dnsName}
                        {taken && <span className="text-dim">· ya conectada</span>}
                      </button>
                    </span>
                  </Tooltip>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <label htmlFor={fieldId} className="flex flex-col gap-1.5">
        <span className="text-muted">Dirección</span>
        <input
          id={fieldId}
          className={`${inputBase} w-full font-mono ${error ? 'border-error' : ''}`}
          placeholder="nombre.tail1234.ts.net o 100.x.y.z"
          autoFocus
          spellCheck={false}
          value={address}
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => onAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onNext()
          }}
        />
        {error && (
          <span id={errorId} role="alert" className="text-[12px] text-error">
            {error}
          </span>
        )}
      </label>
    </>
  )
}

// ── Paso 2 · Código ───────────────────────────────────────────────────────────────────────────────────────

function CodeStep({
  repairName,
  address,
  code,
  error,
  busy,
  onCode,
  onSubmit
}: {
  repairName: string | null
  address: string
  code: string
  error: string | null
  busy: boolean
  onCode(code: string): void
  onSubmit(): void
}): React.JSX.Element {
  const fieldId = useId()
  const errorId = useId()
  return (
    <>
      {repairName !== null && <p className="text-muted">{repairIntroText(repairName)}</p>}
      <div className="flex flex-col items-center gap-2 pt-4">
        <span className="flex items-center gap-1.5">
          <label htmlFor={fieldId} className="text-muted">
            Código de emparejamiento
          </label>
          <HelpTip label="Más información: código de emparejamiento">
            El que muestra la otra máquina. Caduca a los 5 minutos.
          </HelpTip>
        </span>
        <input
          id={fieldId}
          className={`${inputBase} w-[200px] text-center font-mono text-[22px] tracking-[.35em] uppercase ${
            error ? 'border-error' : ''
          }`}
          placeholder="······"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          maxLength={PAIR_CODE_LENGTH + 4}
          value={code}
          disabled={busy}
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => onCode(cleanPairCodeInput(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSubmit()
          }}
        />
        {busy && (
          <span role="status" className="flex items-center gap-2 text-[12px] text-muted">
            <span aria-hidden="true" className="inline-block size-2 rounded-pill bg-muted" />
            {connectingText(address)}
          </span>
        )}
        {error && (
          <span id={errorId} role="alert" className="max-w-[460px] text-center text-[12px] text-error select-text">
            {error}
          </span>
        )}
      </div>
    </>
  )
}

// ── Paso 3 · Listo ────────────────────────────────────────────────────────────────────────────────────────

function DoneStep({
  machine,
  name,
  unchecked,
  error,
  onName,
  onToggle,
  onDone
}: {
  machine: MachineInfo
  name: string
  unchecked: ReadonlySet<string>
  error: string | null
  onName(name: string): void
  onToggle(spaceId: string): void
  onDone(): void
}): React.JSX.Element {
  const spaces = useStore((s) => s.spaces).filter((s) => s.machineId === machine.machineId)
  const status = machineStatusLine(machine, useNow())
  const system = machineSystemText(machine)
  const versions = wizardVersionsText(machine)
  const nameId = useId()
  const shownName = machineNameOrDefault(name)

  return (
    <>
      <div className="flex items-center gap-4">
        <span className="relative flex size-14 shrink-0 items-center justify-center rounded-row bg-fill-soft">
          <MachineIcon icon={machine.icon} tone={machineTone(machine)} size={28} />
          <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-pill bg-done text-bg">
            <CheckIcon className="size-3" />
          </span>
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-[12px] text-dim">{status.text}</span>
          <input
            id={nameId}
            aria-label="Nombre de la máquina"
            className={`${inputBase} w-full text-[14px]`}
            autoFocus
            maxLength={200}
            value={name}
            placeholder="Máquina nueva"
            onChange={(e) => onName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onDone()
            }}
          />
          <span className="truncate text-[12px] text-muted">
            {system && `${system} · `}
            <span className="font-mono select-text">{machine.remote?.address}</span>
          </span>
          {versions && <span className="text-[12px] text-dim">{versions}</span>}
        </div>
      </div>
      <div role="group" aria-label="Spaces encontrados" className="flex flex-col gap-1.5">
        <span className="text-muted">Spaces encontrados</span>
        {spaces.length === 0 ? (
          <span className="text-[12px] text-dim">
            {machine.status === 'online' ? 'Esta máquina aún no tiene spaces.' : 'Buscando spaces…'}
          </span>
        ) : (
          <ul className="flex flex-col gap-1">
            {spaces.map((space) => (
              <li key={space.id}>
                <label className="flex min-w-0 items-center gap-2 rounded-control px-1.5 py-1 hover:bg-fill">
                  <input
                    type="checkbox"
                    className="accent-accent"
                    checked={!unchecked.has(space.id)}
                    onChange={() => onToggle(space.id)}
                  />
                  <FolderIcon className="size-3.5 shrink-0 text-muted" />
                  <span className="shrink-0 text-fg">{space.name}</span>
                  <Tooltip content={space.path}>
                    <span className="min-w-0 truncate font-mono text-[12px] text-dim">{space.path}</span>
                  </Tooltip>
                </label>
              </li>
            ))}
          </ul>
        )}
        <span className="text-[12px] text-dim">{spacesFoundHelp(shownName)}</span>
      </div>
      {error && (
        <span role="alert" className="text-[12px] text-error select-text">
          {error}
        </span>
      )}
    </>
  )
}

// ── Asistente ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * «Conectar una máquina» en tres pasos: elegir el equipo (de la tailnet o con su dirección), escribir el código que
 * muestra y ponerle nombre y elegir qué spaces se ven. Con `repair`, «Volver a emparejar» una que ya no acepta a este
 * equipo: empieza en el código y termina al conectar. Esc, cerrar o clic fuera cancelan sin guardar (lo emparejado se
 * queda: el código ya se gastó). Va encima de los ajustes (o de la bienvenida).
 */
export function ConnectMachineWizard({
  repair = null,
  onClose,
  onConnected
}: {
  repair?: MachineInfo | null
  onClose(): void
  /** Al terminar: la máquina y el nombre con el que se quedó. */
  onConnected(machine: MachineInfo, name: string): void
}): React.JSX.Element {
  const [step, setStep] = useState<WizardStep>(repair ? 2 : 1)
  const [address, setAddress] = useState(repair?.remote?.address ?? '')
  const [addressErr, setAddressErr] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [codeErr, setCodeErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [paired, setPaired] = useState<MachineInfo | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [unchecked, setUnchecked] = useState<ReadonlySet<string> | null>(null)
  const [doneErr, setDoneErr] = useState<string | null>(null)
  const tailscale = useTailscale()
  const dialogRef = useRef<HTMLDivElement>(null)
  const alive = useRef(true)
  const titleId = useId()
  const onKeyDown = useDialogFocus(dialogRef, onClose)
  const live = useStore((s) => (paired ? s.machines.find((m) => m.machineId === paired.machineId) : undefined))
  const machine = live ?? paired

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  function next(): void {
    // Sin Tailscale en marcha en este equipo no se llega a ninguna (lo dice el paso, con el botón para arreglarlo).
    if (!tailscaleReady(tailscale.result)) return
    const error = addressError(address)
    setAddressErr(error)
    if (error === null) setStep(2)
  }

  async function connect(): Promise<void> {
    if (busy) return
    const error = pairCodeError(code)
    setCodeErr(error)
    if (error !== null) return
    setBusy(true)
    try {
      const api = getApi().machines
      const result = repair ? await api.repair(repair.machineId, code) : await api.pair(address.trim(), code)
      if (!alive.current) return
      if (repair) {
        onConnected(result, result.name)
        onClose()
        return
      }
      setPaired(result)
      setStep(3)
    } catch (err) {
      if (alive.current) setCodeErr(errorMessage(err))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  async function finish(): Promise<void> {
    if (!machine || busy) return
    const finalName = machineNameOrDefault(name ?? machine.name)
    // Se ocultan los desmarcados (de los spaces que se conocen ahora).
    const off = unchecked ?? hiddenOf(machine)
    const hidden = useStore
      .getState()
      .spaces.filter((s) => s.machineId === machine.machineId && off.has(s.id))
      .map((s) => s.id)
    setBusy(true)
    setDoneErr(null)
    try {
      if (finalName !== machine.name) await getApi().machines.rename(machine.machineId, finalName)
      const before = machine.remote?.hiddenSpaces ?? []
      if (hidden.length > 0 || before.length > 0) await setHiddenSpaces(machine.machineId, hidden)
      if (!alive.current) return
      onConnected(machine, finalName)
      onClose()
    } catch (err) {
      if (alive.current) setDoneErr(errorMessage(err))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  function toggleSpace(spaceId: string): void {
    if (!machine) return
    const next = new Set(unchecked ?? hiddenOf(machine))
    if (next.has(spaceId)) next.delete(spaceId)
    else next.add(spaceId)
    setUnchecked(next)
  }

  let body: React.ReactNode
  let footer: React.ReactNode
  const back = (to: WizardStep): React.ReactNode => (
    <Button variant="text" disabled={busy} onClick={() => setStep(to)}>
      Atrás
    </Button>
  )

  if (step === 1) {
    body = (
      <ChooseStep
        tailscale={tailscale}
        address={address}
        error={addressErr}
        onAddress={(value) => {
          setAddress(value)
          setAddressErr(null)
        }}
        onNext={next}
      />
    )
    footer = (
      <>
        {!tailscaleReady(tailscale.result) && (
          <span className="min-w-0 flex-1 truncate text-[12px] text-dim">{TAILSCALE_REQUIRED}</span>
        )}
        <Button variant="primary" disabled={!tailscaleReady(tailscale.result)} onClick={next}>
          Siguiente
        </Button>
      </>
    )
  } else if (step === 2 || !machine) {
    body = (
      <CodeStep
        repairName={repair?.name ?? null}
        address={address}
        code={code}
        error={codeErr}
        busy={busy}
        onCode={(value) => {
          setCode(value)
          setCodeErr(null)
        }}
        onSubmit={() => void connect()}
      />
    )
    footer = (
      <>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-dim">{address.trim()}</span>
        {!repair && back(1)}
        <Button variant="primary" disabled={busy} onClick={() => void connect()}>
          {busy ? 'Conectando…' : 'Conectar'}
        </Button>
      </>
    )
  } else {
    body = (
      <DoneStep
        machine={machine}
        name={name ?? machine.name}
        unchecked={unchecked ?? hiddenOf(machine)}
        error={doneErr}
        onName={setName}
        onToggle={toggleSpace}
        onDone={() => void finish()}
      />
    )
    footer = (
      <>
        <span className="flex-1" />
        <Button variant="primary" disabled={busy} onClick={() => void finish()}>
          Listo
        </Button>
      </>
    )
  }

  return createPortal(
    <div
      className="dlg-scrim fixed inset-0 z-[60] flex items-start justify-center pt-[9vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        // Las teclas no siguen hasta el modal de ajustes de debajo (su Tab y su Esc son los suyos).
        onKeyDown={(e) => {
          onKeyDown(e)
          e.stopPropagation()
        }}
        className="ui-glass dlg flex max-h-[82vh] w-[620px] max-w-[92vw] flex-col outline-none"
      >
        <div className="dlg-head">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="dlg-title">
              {repair ? 'Volver a emparejar' : 'Conectar una máquina'}
            </h2>
            <p className="dlg-sub truncate">{wizardStepText(step)}</p>
          </div>
          <IconButton label="Cerrar" tip="Cerrar (Esc)" onClick={onClose}>
            <CloseSmall />
          </IconButton>
        </div>
        <StepBar step={step} />
        <div className="flex min-h-[220px] flex-col gap-3.5 overflow-y-auto px-6 py-4">{body}</div>
        <div className="dlg-foot">{footer}</div>
      </div>
    </div>,
    document.body
  )
}

/** Los spaces que esa máquina ya tenía ocultos (si se vuelve a emparejar una que estaba en la lista). */
function hiddenOf(machine: MachineInfo): ReadonlySet<string> {
  return new Set(machine.remote?.hiddenSpaces ?? [])
}
