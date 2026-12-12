import { useStore } from '@renderer/state/store'
import type { ProjectRef } from '@renderer/lib/machines'
import { DotsIcon, PlusIcon } from './icons'
import { Tooltip } from './ui/Tooltip'

/**
 * «+ Nuevo agente»: lanza al momento «Agente N» con los valores por defecto. Al lado, un botón pequeño
 * abre el diálogo con todas las opciones. Son hermanos (sin botones anidados).
 */
export function NewAgentButton({
  project,
  wide = false,
  disabled: off = false
}: {
  project: ProjectRef | null
  /** Sin acciones (p. ej. su máquina no está conectada). */
  disabled?: boolean
  /** Ocupa todo el ancho (panel derecho). */
  wide?: boolean
}): React.JSX.Element {
  const quickLaunchAgent = useStore((s) => s.quickLaunchAgent)
  const openNewAgent = useStore((s) => s.openNewAgent)
  const launching = useStore((s) => s.quickLaunchingFor !== null)
  const disabled = project === null || launching || off
  const shared =
    'flex items-center justify-center rounded border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 disabled:cursor-not-allowed disabled:border-line disabled:bg-transparent disabled:text-dim'

  return (
    <div className={`flex gap-1 ${wide ? 'w-full' : ''}`}>
      {/* En spans: deshabilitados, los botones no reciben el ratón y el tooltip no saldría. */}
      <Tooltip content="Lanza un agente con los valores por defecto. Luego puedes renombrarlo.">
        <span className={`flex ${wide ? 'flex-1' : ''}`}>
          <button
            type="button"
            disabled={disabled}
            onClick={() => project && void quickLaunchAgent(project)}
            className={`${shared} gap-2 py-2 ${wide ? 'flex-1' : 'px-4'}`}
          >
            <PlusIcon />
            {launching ? 'Lanzando…' : 'Nuevo agente'}
          </button>
        </span>
      </Tooltip>
      <Tooltip content="Nuevo agente con opciones…">
        <span className="flex shrink-0">
          <button
            type="button"
            disabled={project === null || off}
            onClick={() => project && openNewAgent(project)}
            className={`${shared} w-8 shrink-0`}
            aria-label="Nuevo agente con opciones…"
          >
            <DotsIcon />
          </button>
        </span>
      </Tooltip>
    </div>
  )
}
