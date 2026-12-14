import { useMachineStore } from '@renderer/state/machineStore'
import { Banner } from './ui/Banner'

/** Franja arriba mientras no hay conexión con el anfitrión de este equipo. */
export function HostOfflineBanner(): React.JSX.Element | null {
  const online = useMachineStore((s) => s.hostOnline)
  if (online) return null
  return (
    <Banner tone="error" role="status" note="Reintentando…">
      Sin conexión con el anfitrión de este equipo.
    </Banner>
  )
}
