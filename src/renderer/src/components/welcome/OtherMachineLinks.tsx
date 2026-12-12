import { useState } from 'react'
import { errorMessage, getApi } from '@renderer/lib/api'
import { connectedText } from '@renderer/lib/remoteMachines'
import { TAILSCALE_REQUIRED } from '@renderer/lib/thisMachine'
import { useWelcomeStore } from '@renderer/state/welcomeStore'
import { ConnectMachineWizard } from '../machines/ConnectMachineWizard'
import { PairCodeDialog } from '../thisMachine/PairCodeDialog'
import { Tooltip } from '../ui/Tooltip'

const link =
  'text-muted hover:text-fg hover:underline disabled:cursor-not-allowed disabled:text-dim disabled:no-underline'

const CONNECT_TIP = 'Maneja desde aquí los agentes de otro PC con Orquesta. Necesita Tailscale en los dos.'
const SHOW_CODE_TIP =
  'Para que otro PC maneje este: activa «Permitir conexiones» en este equipo y enseña un código de un solo uso.'

/**
 * Debajo de los pasos, discreto: «Conectar una máquina que ya tengo» (el asistente; si falta Tailscale, lo dice ahí
 * mismo) y «Mostrar código», para que otra máquina se conecte a esta (activa antes «Permitir conexiones»; sin
 * Tailscale no se puede). Conectar una máquina deja la bienvenida abierta hasta «Empezar».
 */
export function OtherMachineLinks({ tailscaleReady }: { tailscaleReady: boolean }): React.JSX.Element {
  const hold = useWelcomeStore((s) => s.hold)
  const [connecting, setConnecting] = useState(false)
  const [pairing, setPairing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [connected, setConnected] = useState<string | null>(null)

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
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px]">
        <Tooltip content={CONNECT_TIP}>
          <button
            type="button"
            className={link}
            onClick={() => {
              hold()
              setConnected(null)
              setConnecting(true)
            }}
          >
            Conectar una máquina que ya tengo
          </button>
        </Tooltip>
        <span aria-hidden="true" className="text-dim">
          ·
        </span>
        <Tooltip content={tailscaleReady ? SHOW_CODE_TIP : TAILSCALE_REQUIRED}>
          <span className="flex">
            <button type="button" className={link} disabled={!tailscaleReady || busy} onClick={() => void showCode()}>
              Mostrar código
            </button>
          </span>
        </Tooltip>
      </div>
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
      {pairing && <PairCodeDialog onClose={() => setPairing(false)} />}
      {connecting && (
        <ConnectMachineWizard
          onClose={() => setConnecting(false)}
          onConnected={(_machine, name) => setConnected(connectedText(name))}
        />
      )}
    </div>
  )
}
