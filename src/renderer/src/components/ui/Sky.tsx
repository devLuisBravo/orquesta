import { memo, useId } from 'react'
import { makeSky, type StarTone } from '@renderer/lib/sky'

const SKY = makeSky()

const TONE_FILL: Record<StarTone, string> = {
  cool: 'var(--sky-star-cool)',
  neutral: 'var(--sky-star)',
  warm: 'var(--sky-star-warm)'
}

/**
 * Cielo de constelaciones, el fondo de marca: una composición grande y fija (se recorta para cubrir su contenedor, sin
 * mosaico) con un leve velo de nebulosa, un campo de estrellas de varias magnitudes y unas pocas figuras de carta
 * celeste. Estático: se genera una sola vez al cargar el módulo y no se vuelve a pintar. Va detrás de todo (`ui-sky`):
 * el contenedor necesita `position: relative` y su contenido, `position: relative; z-index: 1`. Sus colores siguen al
 * tema (`--sky-*`).
 */
export const Sky = memo(function Sky(): React.JSX.Element {
  const { width, height, field, figures } = SKY
  // Sin los caracteres de `useId` que no valen en `url(#…)`.
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const nebA = `${id}-neb-a`
  const nebB = `${id}-neb-b`
  const halo = `${id}-halo`
  return (
    <svg className="ui-sky" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <radialGradient id={nebA} cx="0.22" cy="0.18" r="0.55">
          <stop offset="0" stopColor="var(--sky-nebula-a)" />
          <stop offset="1" stopColor="var(--sky-nebula-a)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={nebB} cx="0.82" cy="0.78" r="0.5">
          <stop offset="0" stopColor="var(--sky-nebula-b)" />
          <stop offset="1" stopColor="var(--sky-nebula-b)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={halo}>
          <stop offset="0" stopColor="var(--sky-star)" stopOpacity="0.5" />
          <stop offset="0.35" stopColor="var(--sky-star)" stopOpacity="0.12" />
          <stop offset="1" stopColor="var(--sky-star)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width={width} height={height} fill={`url(#${nebA})`} />
      <rect width={width} height={height} fill={`url(#${nebB})`} />
      <g className="ui-sky-field">
        {field.map((s, i) => (
          <circle key={i} cx={s.x} cy={s.y} r={s.r} fill={TONE_FILL[s.tone]} opacity={s.a} />
        ))}
        {field
          .filter((s) => s.halo)
          .map((s, i) => (
            <circle key={`h${i}`} cx={s.x} cy={s.y} r={s.r * 6} fill={`url(#${halo})`} />
          ))}
      </g>
      <g className="ui-sky-figures">
        {figures.map((f, i) => (
          <g key={i}>
            <g className="ui-sky-lines">
              {f.segments.map((l, j) => (
                <line key={j} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
              ))}
            </g>
            {f.stars
              .filter((s) => s.halo)
              .map((s, j) => (
                <circle key={`h${j}`} cx={s.x} cy={s.y} r={s.r * 7} fill={`url(#${halo})`} />
              ))}
            {f.stars.map((s, j) => (
              <circle key={j} cx={s.x} cy={s.y} r={s.r} fill={TONE_FILL[s.tone]} opacity={s.a} />
            ))}
          </g>
        ))}
      </g>
    </svg>
  )
})
