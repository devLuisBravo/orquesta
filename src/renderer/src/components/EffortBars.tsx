import type { AgentEffort } from '@shared/types'
import { effortBars, effortTooltip } from '@renderer/lib/effort'
import { Tooltip } from './ui/Tooltip'

interface EffortBarsProps {
  level: AgentEffort | null
  size?: 'sm' | 'md'
  showLabel?: boolean
}

/** Alto de cada barra (px), de la más baja a la más alta. */
const HEIGHTS: Record<'sm' | 'md', number[]> = {
  sm: [4, 6, 8, 10, 12],
  md: [4, 6, 8, 10, 12]
}
const WIDTH = { sm: 2.5, md: 3 }
const GAP = { sm: 1.5, md: 1.5 }

/**
 * Esfuerzo como un indicador de señal: 5 barras de altura creciente, rellenas según el nivel (low 1 … max 5), en gris
 * (el color es de los estados). Solo spans: puede ir dentro de un botón. Es un valor abreviado: su explicación, en
 * tooltip.
 */
export function EffortBars({ level, size = 'md', showLabel = false }: EffortBarsProps): React.JSX.Element {
  const tooltip = effortTooltip(level)
  return (
    <Tooltip content={tooltip}>
      <span className="inline-flex shrink-0 items-center gap-1.5" aria-label={tooltip} role="img">
        <span className="inline-flex items-end" style={{ gap: GAP[size], height: HEIGHTS[size][4] }} aria-hidden>
          {effortBars(level).map((filled, i) => (
            <span
              key={i}
              className={`block rounded-[1px] ${filled ? 'bg-muted' : 'bg-track-on'}`}
              style={{ width: WIDTH[size], height: HEIGHTS[size][i] }}
            />
          ))}
        </span>
        {showLabel && level && (
          <span className="text-[12px] leading-none text-muted" aria-hidden>
            {level}
          </span>
        )}
      </span>
    </Tooltip>
  )
}
