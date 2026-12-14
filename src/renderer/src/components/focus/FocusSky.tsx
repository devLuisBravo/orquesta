import { memo } from 'react'
import { makeSky, type StarTone } from '@renderer/lib/sky'

const SKY = makeSky()

const TONE_FILL: Record<StarTone, string> = {
  cool: 'var(--sky-star-cool)',
  neutral: 'var(--sky-star)',
  warm: 'var(--sky-star-warm)'
}

/**
 * Cielo de fondo de Foco: una composición grande y fija (se recorta para cubrir la ventana, sin mosaico) con un leve
 * velo de nebulosa, un campo de estrellas de varias magnitudes y unas pocas figuras de carta celeste. Estático: se
 * genera una sola vez al cargar el módulo y no se vuelve a pintar.
 */
export const FocusSky = memo(function FocusSky(): React.JSX.Element {
  const { width, height, field, figures } = SKY
  return (
    <svg className="fx-sky" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <radialGradient id="fx-neb-a" cx="0.22" cy="0.18" r="0.55">
          <stop offset="0" stopColor="var(--sky-nebula-a)" />
          <stop offset="1" stopColor="var(--sky-nebula-a)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="fx-neb-b" cx="0.82" cy="0.78" r="0.5">
          <stop offset="0" stopColor="var(--sky-nebula-b)" />
          <stop offset="1" stopColor="var(--sky-nebula-b)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="fx-halo">
          <stop offset="0" stopColor="var(--sky-star)" stopOpacity="0.5" />
          <stop offset="0.35" stopColor="var(--sky-star)" stopOpacity="0.12" />
          <stop offset="1" stopColor="var(--sky-star)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width={width} height={height} fill="url(#fx-neb-a)" />
      <rect width={width} height={height} fill="url(#fx-neb-b)" />
      <g className="fx-sky-field">
        {field.map((s, i) => (
          <circle key={i} cx={s.x} cy={s.y} r={s.r} fill={TONE_FILL[s.tone]} opacity={s.a} />
        ))}
        {field
          .filter((s) => s.halo)
          .map((s, i) => (
            <circle key={`h${i}`} cx={s.x} cy={s.y} r={s.r * 6} fill="url(#fx-halo)" />
          ))}
      </g>
      <g className="fx-sky-figures">
        {figures.map((f, i) => (
          <g key={i}>
            <g className="fx-sky-lines">
              {f.segments.map((l, j) => (
                <line key={j} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
              ))}
            </g>
            {f.stars
              .filter((s) => s.halo)
              .map((s, j) => (
                <circle key={`h${j}`} cx={s.x} cy={s.y} r={s.r * 7} fill="url(#fx-halo)" />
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
