export type ChipTone = 'neutral' | 'needs' | 'error' | 'done'

/**
 * Cápsula pequeña (12 px): un estado o una etiqueta corta, con un icono opcional delante y un dato gris detrás
 * (`meta`, p. ej. «· 10 min»). Solo Te necesita, Error y Listo llevan color (`tone`); lo demás, neutro.
 */
export function Chip({
  tone = 'neutral',
  icon,
  meta,
  className = '',
  children
}: {
  tone?: ChipTone
  icon?: React.ReactNode
  meta?: React.ReactNode
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const cls = `ui-chip${tone === 'neutral' ? '' : ` ui-chip--${tone}`}${className ? ` ${className}` : ''}`
  return (
    <span className={cls}>
      {icon}
      {children}
      {meta && <span className="ui-chip-meta">{meta}</span>}
    </span>
  )
}
