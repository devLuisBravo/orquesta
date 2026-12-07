import { useState } from 'react'
import { errorMessage, getApi } from '@renderer/lib/api'
import { buttonClass } from '../dialogs/Modal'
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
 * Paso 5: otras máquinas. «Mostrar código» deja que otra máquina se conecte a esta (si hace falta, activa antes
 * «Permitir conexiones por Tailscale»). «Conectar una máquina» llega más adelante.
 */
export function OtherMachinesStepBody({ ready }: { ready: boolean }): React.JSX.Element {
  const [pairing, setPairing] = useState(false)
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
        <button
          type="button"
          className={buttonClass.ghost}
          disabled
          title="Llega en una versión próxima. Mientras, desde el otro equipo puedes mostrar un código para este."
        >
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
      <span className="text-[11px] text-dim">Puedes añadir más máquinas luego en Ajustes de la app → Máquinas.</span>
      {pairing && <PairCodeDialog onClose={() => setPairing(false)} />}
    </>
  )
}
