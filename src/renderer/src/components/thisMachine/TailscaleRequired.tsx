import { TAILSCALE_HELP, TAILSCALE_REQUIRED } from '@renderer/lib/thisMachine'
import { TailscaleStatusLine } from './TailscaleStatusLine'
import type { TailscaleState } from './useTailscale'

/**
 * Donde hace falta Tailscale para seguir (conectar otro PC): «Para conectar otro PC necesitas Tailscale» y, debajo,
 * qué le falta en este equipo con su botón (descargarlo, iniciar sesión o volver a comprobar). Se vuelve a mirar
 * solo cada pocos segundos (`useTailscale`): en cuanto está en marcha, quien lo usa deja seguir.
 */
export function TailscaleRequired({ tailscale }: { tailscale: TailscaleState }): React.JSX.Element {
  return (
    <div
      role="group"
      aria-label={TAILSCALE_REQUIRED}
      className="flex flex-col gap-2 rounded-row bg-needs-soft px-4 py-3"
    >
      <p className="text-[13px] text-fg">{TAILSCALE_REQUIRED}</p>
      <TailscaleStatusLine tailscale={tailscale} tip={TAILSCALE_HELP} />
    </div>
  )
}
