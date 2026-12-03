import { STATE_STYLE, type VisibleState } from '@renderer/lib/agentState'

export function StatusDot({ state, title }: { state: VisibleState; title?: string }): React.JSX.Element {
  const style = STATE_STYLE[state]
  return (
    <span
      className={`inline-block size-2 shrink-0 rounded-full ${style.dot} ${style.pulse ? 'status-pulse' : ''}`}
      title={title ?? style.label}
    />
  )
}
