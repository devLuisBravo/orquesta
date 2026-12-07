import { useMachineStore } from '@renderer/state/machineStore'

/** Franja arriba mientras no hay conexión con el anfitrión de este equipo. */
export function HostOfflineBanner(): React.JSX.Element | null {
  const online = useMachineStore((s) => s.hostOnline)
  if (online) return null
  return (
    <div role="status" className="shrink-0 border-b border-warn/30 bg-warn/10 px-4 py-1.5 text-warn">
      Sin conexión con el anfitrión de este equipo. Reintentando…
    </div>
  )
}
