// «Nuevos agentes» en los ajustes de un nivel (máquina, space o repo): el formulario de siempre con el origen de cada
// campo y «↺ Usar el heredado». Se guarda en `orquesta.json` del anfitrión, sin diff (no es un archivo del repo).
import type { ConfigLevel } from '@shared/cascade'
import { AgentDefaultsSection } from '../appSettings/AgentDefaultsSection'
import { useLevelDefaultsDraft } from '../appSettings/useAgentDefaultsDraft'
import { Loading } from './ui'

const SUBTITLE: Record<ConfigLevel['kind'], string> = {
  machine: 'Cómo nacen los agentes que abras desde ahora en esta máquina.',
  space: 'Cambia solo lo que quieras para este space; lo demás viene de la máquina.',
  repo: 'Cambia solo lo que quieras para este repo; lo demás viene de encima.'
}

export function AgentDefaultsLevelSection({
  machineId,
  level
}: {
  machineId: string
  level: ConfigLevel
}): React.JSX.Element {
  const { draft, loadError } = useLevelDefaultsDraft(machineId, level)
  if (!draft) return <Loading error={loadError} />
  return <AgentDefaultsSection draft={draft} level={level.kind} subtitle={SUBTITLE[level.kind]} />
}
