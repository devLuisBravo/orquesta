import type { AgentStatus } from '@shared/types'
import { STATUS_STYLE } from '@renderer/lib/format'

export function StatusDot({ status }: { status: AgentStatus }): React.JSX.Element {
  return (
    <span
      className={`inline-block size-2 shrink-0 rounded-full ${STATUS_STYLE[status].dot}`}
      title={STATUS_STYLE[status].label}
    />
  )
}
