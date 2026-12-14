export type SurfaceKind = 'glass' | 'glass-thin' | 'card'
export type SurfaceTone = 'needs' | 'error' | 'done'

const KIND_CLASS: Record<SurfaceKind, string> = {
  glass: 'ui-glass',
  'glass-thin': 'ui-glass ui-glass--thin',
  card: 'ui-card'
}

/** Clases de una superficie, para cuando el elemento ya existe (con su `ref`, su rol, etc.). */
export function surfaceClass(kind: SurfaceKind, tone?: SurfaceTone | null): string {
  return kind === 'card' && tone ? `${KIND_CLASS.card} ui-card--${tone}` : KIND_CLASS[kind]
}

/**
 * Superficie. `card`: la principal de una vista (la ficha de Foco), con contorno de estado opcional (`tone`, solo Te
 * necesita, Error y Listo). `glass`: cristal con desenfoque, solo para lo que flota encima (menús, hojas, popovers);
 * `glass-thin`, más transparente (la caja de escribir). Nunca cristal en lo que no flota: con muchas, el desenfoque
 * pesa.
 */
export function Surface({
  kind = 'card',
  tone = null,
  as: Tag = 'div',
  className = '',
  ...props
}: Omit<React.HTMLAttributes<HTMLElement>, 'className'> & {
  kind?: SurfaceKind
  tone?: SurfaceTone | null
  as?: 'div' | 'section' | 'aside' | 'article'
  className?: string
}): React.JSX.Element {
  const cls = surfaceClass(kind, tone)
  return <Tag className={className ? `${cls} ${className}` : cls} {...props} />
}
