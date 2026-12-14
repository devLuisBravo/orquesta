import { focusShape, stateTone } from '@renderer/lib/focus'
import type { VisibleState } from '@renderer/lib/agentState'
import { StateShape } from '../focus/StateShape'
import { Chip } from './Chip'

/**
 * Estado de un agente con forma y palabra (`label`, p. ej. «Trabajando · 3 min»). Te necesita, Error y Listo, en una
 * cápsula de su color; los demás, la forma y la palabra en gris, sin cápsula. `compact`: solo la forma (la palabra,
 * para los lectores de pantalla y en `title`), para cuando no cabe.
 */
export function StateTag({
  state,
  label,
  compact = false,
  className = ''
}: {
  state: VisibleState
  label: string
  compact?: boolean
  className?: string
}): React.JSX.Element {
  const shape = focusShape(state)
  const tone = stateTone(shape)
  if (compact) {
    return (
      <span role="img" aria-label={`Estado: ${label}`} title={label} className={`ui-state ui-state--bare ${className}`}>
        <StateShape shape={shape} size={14} />
      </span>
    )
  }
  if (tone) {
    return (
      <Chip tone={tone} icon={<StateShape shape={shape} size={14} />} className={className}>
        {label}
      </Chip>
    )
  }
  return (
    <span className={`ui-state ${className}`}>
      <StateShape shape={shape} size={14} />
      <span className="ui-state-w">{label}</span>
    </span>
  )
}
