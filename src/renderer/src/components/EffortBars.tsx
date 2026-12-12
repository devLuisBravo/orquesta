import type { EffortLevel } from '@shared/types'
import { effortBars, effortLabelColor, effortRainbow, effortTooltip } from '@renderer/lib/effort'
import type { ResolvedTheme } from '@renderer/lib/theme'
import { useStore } from '@renderer/state/store'
import { Tooltip } from './ui/Tooltip'

interface EffortBarsProps {
  level: EffortLevel | null
  size?: 'sm' | 'md'
  showLabel?: boolean
}

/** Alto de cada barra (px), de la más baja a la más alta. */
const HEIGHTS: Record<'sm' | 'md', number[]> = {
  sm: [3, 4.5, 6, 7.5, 9],
  md: [4, 6, 8, 10, 12]
}
const WIDTH = { sm: 2.5, md: 3 }
const GAP = { sm: 1, md: 1.5 }

function rainbowText(theme: ResolvedTheme): React.CSSProperties {
  return {
    backgroundImage: `linear-gradient(90deg, ${effortRainbow(theme).join(', ')})`,
    backgroundClip: 'text',
    WebkitBackgroundClip: 'text',
    color: 'transparent'
  }
}

/**
 * Esfuerzo como un indicador de señal: 5 barras de altura creciente, rellenas según el nivel
 * (low 1 … max 5), sin brillo. Solo spans: puede ir dentro de un botón. Su explicación, en tooltip.
 */
export function EffortBars({ level, size = 'md', showLabel = false }: EffortBarsProps): React.JSX.Element {
  const theme = useStore((s) => s.resolvedTheme)
  const tooltip = effortTooltip(level)
  const labelColor = level ? effortLabelColor(level, theme) : null
  return (
    <Tooltip content={tooltip}>
      <span className="inline-flex shrink-0 items-center gap-1" aria-label={tooltip} role="img">
        <span className="inline-flex items-end" style={{ gap: GAP[size], height: HEIGHTS[size][4] }} aria-hidden>
          {effortBars(level, theme).map((bar, i) => (
            <span
              key={i}
              className={`block rounded-[1px] ${bar.filled ? '' : 'bg-dim/35'}`}
              style={{
                width: WIDTH[size],
                height: HEIGHTS[size][i],
                backgroundColor: bar.color ?? undefined
              }}
            />
          ))}
        </span>
        {showLabel && level && (
          <span
            className="text-[10px] leading-none"
            style={labelColor ? { color: labelColor } : rainbowText(theme)}
            aria-hidden
          >
            {level}
          </span>
        )}
      </span>
    </Tooltip>
  )
}
