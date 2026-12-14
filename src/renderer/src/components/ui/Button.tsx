import { Tooltip } from './Tooltip'

export type ButtonVariant = 'primary' | 'secondary' | 'text' | 'link'

type NativeButton = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className'>

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'ui-btn ui-btn--primary',
  secondary: 'ui-btn',
  text: 'ui-btn ui-btn--text',
  link: 'ui-link'
}

/** Clases de un botón del sistema, para cuando hace falta en otro elemento (un `<a>`, un `<label>`). */
export function buttonClass(variant: ButtonVariant = 'secondary', { size, danger }: { size?: 'sm'; danger?: boolean } = {}): string {
  const base = VARIANT_CLASS[variant]
  if (variant === 'link') return base
  return `${base}${size === 'sm' ? ' ui-btn--sm' : ''}${danger ? ' ui-btn--danger' : ''}`
}

/**
 * Botón en cápsula, siempre visible y con un verbo. `primary`: la acción principal (una por bloque; blanca en oscuro,
 * negra en claro, nunca azul). `secondary` (por defecto): gris translúcido. `text`: sin fondo, para lo secundario.
 * `link`: texto en el acento, para ir a otro sitio. `danger` solo cambia el color del texto (lo destructivo pide
 * confirmación aparte). Sin tooltip: si hace falta explicarlo, cambia la etiqueta.
 */
export function Button({
  variant = 'secondary',
  size,
  danger = false,
  className = '',
  type = 'button',
  ...props
}: NativeButton & {
  variant?: ButtonVariant
  size?: 'sm'
  danger?: boolean
  className?: string
}): React.JSX.Element {
  const cls = buttonClass(variant, { size, danger })
  return <button type={type} className={className ? `${cls} ${className}` : cls} {...props} />
}

/**
 * Botón de solo icono, redondo. `label` es su nombre accesible y su tooltip (el único sitio con tooltip, junto a los
 * valores abreviados y los atajos); `tip` lo cambia si hace falta más (p. ej. el atajo). Deshabilitado, sin tooltip.
 */
export function IconButton({
  label,
  tip,
  className = '',
  type = 'button',
  ...props
}: NativeButton & {
  label: string
  tip?: React.ReactNode
  className?: string
}): React.JSX.Element {
  const button = (
    <button type={type} aria-label={label} className={className ? `ui-icon-btn ${className}` : 'ui-icon-btn'} {...props} />
  )
  if (props.disabled) return button
  return <Tooltip content={tip ?? label}>{button}</Tooltip>
}
