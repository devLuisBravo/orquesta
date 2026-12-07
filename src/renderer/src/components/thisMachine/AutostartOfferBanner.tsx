import { useEffect, useState } from 'react'
import { errorMessage, getApi } from '@renderer/lib/api'

const bannerButton = 'rounded border border-accent/40 px-2 py-0.5 hover:bg-accent/15 disabled:opacity-50'

/**
 * A quien actualiza desde una versión sin arranque con el sistema se le ofrece una vez («Activar» / «Ahora no»).
 * En una instalación nueva ya viene activado y no sale.
 */
export function AutostartOfferBanner(): React.JSX.Element | null {
  const [offer, setOffer] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    getApi()
      .thisMachine.autostart()
      .then((info) => alive && setOffer(info.offer))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  async function answer(enabled: boolean): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const info = await getApi().thisMachine.setAutostart(enabled)
      setOffer(info.offer)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (!offer) return null
  return (
    <div
      role="region"
      aria-label="Arrancar con el sistema"
      className="flex shrink-0 flex-wrap items-center gap-3 border-b border-accent/30 bg-accent/10 px-4 py-2 text-accent"
    >
      <span className="min-w-0 flex-1">
        ¿Arrancar Orquesta con Windows? Al iniciar sesión, en segundo plano y sin ventana: tus agentes y las
        conexiones de otros equipos no dependen de abrir la app. Se cambia en Ajustes → Máquinas.
        {error && <span className="ml-2 text-danger select-text">{error}</span>}
      </span>
      <button type="button" className={bannerButton} disabled={busy} onClick={() => void answer(true)}>
        Activar
      </button>
      <button type="button" className={bannerButton} disabled={busy} onClick={() => void answer(false)}>
        Ahora no
      </button>
    </div>
  )
}
