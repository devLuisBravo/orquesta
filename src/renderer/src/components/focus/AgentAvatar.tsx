import { useMemo } from 'react'
import type { AgentRecord } from '@shared/types'
import { agentColor, agentColorVar } from '@renderer/lib/agentColors'
import { agentGlyph } from '@renderer/lib/agentGlyph'

/**
 * Identidad de un agente en todas las vistas de Foco: su glifo (constelación de 4–5 puntos en una rejilla 3×3, en el
 * orden que sale de su id: no cambia al renombrarlo), pintado en el color del agente. Sin fondo de color: en la ficha (`lg`, 44 px) va sobre
 * una baldosa neutra; en las filas (`sm`, 22 px), suelto. Es el único sitio que decide cómo se ve.
 */
export function AgentAvatar({
  record,
  size
}: {
  record: Pick<AgentRecord, 'id' | 'color'>
  size: 'lg' | 'sm'
}): React.JSX.Element {
  const glyph = useMemo(() => agentGlyph(record.id), [record.id])
  return (
    <span
      aria-hidden
      className={`fx-av ${size === 'lg' ? 'fx-lg' : 'fx-sm'}`}
      style={{ color: agentColorVar(agentColor(record)) }}
    >
      <svg viewBox="0 0 24 24">
        <path
          d={glyph.path}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={0.55}
        />
        <g fill="currentColor">
          {glyph.dots.map((d, i) => (
            <circle key={i} cx={d.x} cy={d.y} r={i === 0 ? 2.5 : 1.7} />
          ))}
        </g>
      </svg>
    </span>
  )
}
