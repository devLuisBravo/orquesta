import { useStore } from '@renderer/state/store'
import type { ProjectRef } from '@renderer/lib/machines'
import { DotsIcon, PlusIcon } from './icons'
import { Button, IconButton } from './ui/Button'

/**
 * «+ Nuevo agente»: lanza al momento «Agente N» con los valores por defecto. Al lado, un botón de icono abre el
 * diálogo con todas las opciones. Son hermanos (sin botones anidados). `primary`: la acción principal de su bloque
 * (el centro vacío); si no, secundario.
 */
export function NewAgentButton({
  project,
  wide = false,
  primary = false,
  disabled: off = false
}: {
  project: ProjectRef | null
  /** Sin acciones (p. ej. su máquina no está conectada). */
  disabled?: boolean
  /** Ocupa todo el ancho (inspector). */
  wide?: boolean
  primary?: boolean
}): React.JSX.Element {
  const quickLaunchAgent = useStore((s) => s.quickLaunchAgent)
  const openNewAgent = useStore((s) => s.openNewAgent)
  const launching = useStore((s) => s.quickLaunchingFor !== null)
  const disabled = project === null || launching || off

  return (
    <div className={`flex items-center gap-1 ${wide ? 'w-full' : ''}`}>
      <Button
        variant={primary ? 'primary' : 'secondary'}
        disabled={disabled}
        onClick={() => project && void quickLaunchAgent(project)}
        className={wide ? 'min-w-0 flex-1 justify-center' : ''}
      >
        <PlusIcon className="size-3.5" />
        {launching ? 'Lanzando…' : 'Nuevo agente'}
      </Button>
      <IconButton
        label="Nuevo agente con opciones…"
        tip="Con opciones"
        disabled={project === null || off}
        onClick={() => project && openNewAgent(project)}
      >
        <DotsIcon className="size-3.5" />
      </IconButton>
    </div>
  )
}
