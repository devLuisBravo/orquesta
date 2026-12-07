import { useState } from 'react'
import { errorMessage, getApi } from '@renderer/lib/api'
import { connectedText } from '@renderer/lib/remoteMachines'
import { buttonClass } from '../dialogs/Modal'
import { ConnectMachineWizard } from '../machines/ConnectMachineWizard'
import { PairCodeDialog } from './PairCodeDialog'
import { TailscaleStatusLine } from './TailscaleStatusLine'
import type { TailscaleState } from './useTailscale'

/** Paso 4 de la bienvenida: Tailscale (opcional). Mientras no esté en marcha se vuelve a mirar solo. */
export function TailscaleStepBody({ tailscale }: { tailscale: TailscaleState }): React.JSX.Element {
  return (
    <>
      <span className="text-muted">
        No hace falta para usar solo este equipo; sí para conectar máquinas. Une tus dispositivos en una red privada,
        sin abrir puertos en el router.
      </span>
      <TailscaleStatusLine tailscale={tailscale} variant="welcome" />
    </>
  )
}

/**
 * Paso 5: otras máquinas. «Conectar una máquina» abre el asistente para usar otra desde aquí; «Mostrar código» deja
 * que otra máquina se conecte a esta (si hace falta, activa antes «Permitir conexiones por Tailscale»).
 */
export function OtherMachinesStepBody({ ready }: { ready: boolean }): React.JSX.Element {
  const [pairing, setPairing] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [connected, setConnected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function showCode(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const api = getApi().thisMachine
      const listen = await api.listen()
      if (!listen.config.enabled) await api.setListen({ enabled: true })
      setPairing(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <span className="text-muted">Conecta otro ordenador de tu red de Tailscale y maneja sus agentes desde aquí.</span>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass.ghost} disabled={!ready} onClick={() => setConnecting(true)}>
          Conectar una máquina
        </button>
        <button type="button" className={buttonClass.primary} disabled={!ready || busy} onClick={() => void showCode()}>
          Mostrar código
        </button>
      </div>
      {!ready && <span className="text-[11px] text-dim">Primero deja Tailscale conectado.</span>}
      {ready && (
        <span className="text-[11px] text-dim">
          «Mostrar código» activa «Permitir conexiones por Tailscale» en este equipo, para que la otra máquina pueda
          entrar.
        </span>
      )}
      {error && (
        <span role="alert" className="text-[11px] text-danger select-text">
          {error}
        </span>
      )}
      {connected && (
        <span role="status" className="text-[11px] text-status-done">
          {connected}
        </span>
      )}
      <span className="text-[11px] text-dim">Puedes añadir más máquinas luego en Ajustes de la app → Máquinas.</span>
      {pairing && <PairCodeDialog onClose={() => setPairing(false)} />}
      {connecting && (
        <ConnectMachineWizard
          onClose={() => setConnecting(false)}
          onConnected={(_machine, name) => setConnected(connectedText(name))}
        />
      )}
    </>
  )
}
