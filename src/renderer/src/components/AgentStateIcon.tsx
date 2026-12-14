import type { SubagentStatus } from '@shared/types'
import { SUBAGENT_STYLE } from '@renderer/lib/subagents'
import { RobotSmallIcon, RobotSolidIcon } from './icons'

interface RobotLook {
  /** Color: neutro mientras trabaja o si se interrumpió; verde solo al terminar (Listo). */
  text: string
  /** Macizo o hueco. */
  solid: boolean
}

const SUBAGENT_LOOK: Record<SubagentStatus, RobotLook> = {
  running: { text: 'text-muted', solid: true },
  done: { text: 'text-done', solid: true },
  interrupted: { text: 'text-dim', solid: false }
}

function Robot({
  look,
  label,
  className
}: {
  look: RobotLook
  label: string
  className: string
}): React.JSX.Element {
  const Icon = look.solid ? RobotSolidIcon : RobotSmallIcon
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center ${look.text}`}
      aria-label={label}
      role="img"
    >
      <Icon className={className} />
    </span>
  )
}

/** Robot pequeño de un subagente con el color de su estado. */
export function SubagentStateIcon({
  status,
  className = 'size-3'
}: {
  status: SubagentStatus
  className?: string
}): React.JSX.Element {
  return <Robot look={SUBAGENT_LOOK[status]} label={SUBAGENT_STYLE[status].label} className={className} />
}
