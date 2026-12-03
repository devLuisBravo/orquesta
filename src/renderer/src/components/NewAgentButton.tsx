import { useStore } from '@renderer/state/store'
import { DotsIcon, PlusIcon } from './icons'

/**
 * «+ Nuevo agente»: lanza al momento «Agente N» con los valores por defecto. Al lado, un botón pequeño
 * abre el diálogo con todas las opciones. Son hermanos (sin botones anidados).
 */
export function NewAgentButton({
  projectPath,
  wide = false
}: {
  projectPath: string | null
  /** Ocupa todo el ancho (panel derecho). */
  wide?: boolean
}): React.JSX.Element {
  const quickLaunchAgent = useStore((s) => s.quickLaunchAgent)
  const openNewAgent = useStore((s) => s.openNewAgent)
  const launching = useStore((s) => s.quickLaunchingFor !== null)
  const disabled = projectPath === null || launching
  const shared =
    'flex items-center justify-center rounded border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 disabled:cursor-not-allowed disabled:border-line disabled:bg-transparent disabled:text-dim'

  return (
    <div className={`flex gap-1 ${wide ? 'w-full' : ''}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => projectPath && void quickLaunchAgent(projectPath)}
        className={`${shared} gap-2 py-2 ${wide ? 'flex-1' : 'px-4'}`}
        title="Lanza un agente con los valores por defecto. Luego puedes renombrarlo."
      >
        <PlusIcon />
        {launching ? 'Lanzando…' : 'Nuevo agente'}
      </button>
      <button
        type="button"
        disabled={projectPath === null}
        onClick={() => projectPath && openNewAgent(projectPath)}
        className={`${shared} w-8 shrink-0`}
        title="Nuevo agente con opciones…"
        aria-label="Nuevo agente con opciones…"
      >
        <DotsIcon />
      </button>
    </div>
  )
}
