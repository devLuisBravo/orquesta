import { STATE_STYLE, type VisibleState } from '@renderer/lib/agentState'
import type { SubagentStatus } from '@shared/types'
import { SUBAGENT_STYLE } from '@renderer/lib/subagents'
import { RobotSmallIcon, RobotSolidIcon } from './icons'

interface RobotLook {
  /** Color (los mismos tokens de estado que `STATE_STYLE`). */
  text: string
  /** Macizo o hueco. */
  solid: boolean
}

/**
 * Cómo se pinta cada estado: azul macizo trabajando y hueco esperando; verde intenso sin ver y apagado
 * visto; naranja te necesita; rojo error; gris en espera; atenuado y hueco cerrado. Sin animación.
 */
const LOOK: Record<VisibleState, RobotLook> = {
  working: { text: 'text-status-working', solid: true },
  waiting: { text: 'text-status-working/80', solid: false },
  'needs-input': { text: 'text-status-needs-input', solid: true },
  done: { text: 'text-status-done', solid: true },
  seen: { text: 'text-status-done/45', solid: true },
  failed: { text: 'text-status-error', solid: true },
  idle: { text: 'text-status-idle', solid: false },
  closing: { text: 'text-status-closing', solid: true },
  closed: { text: 'text-status-closed', solid: false }
}

const SUBAGENT_LOOK: Record<SubagentStatus, RobotLook> = {
  running: { text: 'text-status-working', solid: true },
  done: { text: 'text-status-done/70', solid: true },
  interrupted: { text: 'text-status-idle', solid: false }
}

function Robot({
  look,
  label,
  title,
  className
}: {
  look: RobotLook
  label: string
  title?: string
  className: string
}): React.JSX.Element {
  const Icon = look.solid ? RobotSolidIcon : RobotSmallIcon
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center ${look.text}`}
      title={title ?? label}
      aria-label={label}
      role="img"
    >
      <Icon className={className} />
    </span>
  )
}

/** Robot del agente con el color de su estado. `className` fija el tamaño (por defecto 14 px). */
export function AgentStateIcon({
  state,
  title,
  className = 'size-3.5'
}: {
  state: VisibleState
  title?: string
  className?: string
}): React.JSX.Element {
  return <Robot look={LOOK[state]} label={STATE_STYLE[state].label} title={title} className={className} />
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
