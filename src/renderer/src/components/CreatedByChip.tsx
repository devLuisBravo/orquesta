// «creado por api-auth»: el chip de un agente que creó otro (tarjeta, fila y ficha de Foco). Clic: lleva al creador.
import type { AgentRecord } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { createdByChip, parentKeyOf } from '@renderer/lib/agentLinks'
import { agentKey, recordKey } from '@renderer/lib/machines'
import { Chip } from './ui/Chip'
import { Tooltip } from './ui/Tooltip'

/** Nombre del padre de un agente (de la sesión o de los dormidos); null si no está o lo creó el usuario. */
function useParentTitle(record: Pick<AgentRecord, 'createdBy'>): string | null {
  const key = parentKeyOf(record)
  return useStore((s) => {
    if (!key) return null
    return (
      s.agents.find((a) => agentKey(a) === key)?.record.title ??
      s.history.find((r) => recordKey(r) === key)?.title ??
      null
    )
  })
}

/**
 * El chip; nada si lo creó el usuario. `onGo`: qué hacer al pulsarlo (ir al creador); sin él, o si el creador ya no
 * está, es solo texto.
 */
export function CreatedByChip({
  record,
  onGo,
  className = ''
}: {
  record: Pick<AgentRecord, 'createdBy'>
  onGo?: (parentKey: string) => void
  className?: string
}): React.JSX.Element | null {
  const title = useParentTitle(record)
  const chip = createdByChip(record, () => title)
  if (!chip) return null
  const body = (
    <Chip className={className}>
      {chip.label}
    </Chip>
  )
  if (!onGo || !chip.parentKey) return <span data-created-by>{body}</span>
  const parentKey = chip.parentKey
  return (
    <Tooltip content={`Ir a ${chip.name ?? 'su creador'}`}>
      <button
        type="button"
        data-created-by
        aria-label={`${chip.label}: ir a ${chip.name ?? 'su creador'}`}
        className="inline-flex shrink-0 cursor-pointer rounded-pill"
        onClick={(e) => {
          e.stopPropagation()
          onGo(parentKey)
        }}
      >
        {body}
      </button>
    </Tooltip>
  )
}
