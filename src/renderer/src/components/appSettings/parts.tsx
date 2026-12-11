// Piezas comunes de las secciones de «Ajustes de la app».
import { SectionHeader } from '../settings/ui'
import { HelpTip } from '../ui/Tooltip'

/** Selector compacto (alineado a la derecha de una fila). */
export const rowSelect =
  'w-56 min-w-0 rounded-md border border-line bg-bg px-2 py-1 text-fg hover:border-[color-mix(in_srgb,var(--color-accent)_25%,var(--color-line))] focus:border-accent/70 focus:outline-none'

/** Cabecera de la sección (con acciones a la derecha, si las hay), contenido con scroll y, si lo hay, un pie fijo (Guardar). */
export function SectionFrame({
  title,
  subtitle,
  actions,
  footer,
  children
}: {
  title: string
  subtitle: string
  actions?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader title={title} subtitle={subtitle}>
        {actions}
      </SectionHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="flex flex-col gap-5">{children}</div>
      </div>
      {footer}
    </div>
  )
}

/**
 * Fila de ajuste: título y ayuda a la izquierda, el control a la derecha. `tip`: explicación en un «?» junto al
 * título (en vez de, o además de, la línea de ayuda).
 */
export function SettingRow({
  title,
  help,
  tip,
  tooltip,
  disabled = false,
  children
}: {
  title: string
  help?: React.ReactNode
  tip?: React.ReactNode
  tooltip?: string
  disabled?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={`flex items-start justify-between gap-6 ${disabled ? 'opacity-50' : ''}`} title={tooltip}>
      <div className="flex min-w-0 flex-col gap-0.5">
        {tip ? (
          <span className="flex items-center gap-1.5 text-fg">
            {title}
            <HelpTip label={`Más información: ${title}`}>{tip}</HelpTip>
          </span>
        ) : (
          <span className="text-fg">{title}</span>
        )}
        {help && <span className="text-[11px] leading-snug text-dim">{help}</span>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  )
}
