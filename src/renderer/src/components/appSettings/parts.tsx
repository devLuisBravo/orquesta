// Piezas comunes de las secciones de «Ajustes de la app» (también las usan «Este equipo» y los asistentes).
import { cardClass, headerGradient, SectionHeader } from '../settings/ui'
import { HelpTip } from '../ui/Tooltip'

/** Selector compacto de una fila. */
export const rowSelect =
  'w-56 min-w-0 rounded-md border border-line bg-bg px-2 py-1 text-fg hover:border-[color-mix(in_srgb,var(--color-accent)_25%,var(--color-line))] focus:border-accent/70 focus:outline-none'

/** Línea de ayuda visible (como mucho una por bloque; el resto va en un «?»). */
export const helpLine = 'text-[11px] leading-snug text-dim'

/** Columnas de una fila de ajuste: etiqueta de ancho fijo y, a continuación, el control. */
export const ROW_COLUMNS = 'grid grid-cols-[148px_minmax(0,1fr)] gap-x-4'

/** Cabecera de la sección (con acciones a la derecha, si las hay), contenido con scroll y, si lo hay, un pie fijo (Guardar). */
export function SectionFrame({
  title,
  subtitle,
  actions,
  footer,
  children
}: {
  title: string
  /** Una línea, como mucho; si no hace falta, nada. */
  subtitle?: React.ReactNode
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
        <div className="flex flex-col gap-4">{children}</div>
      </div>
      {footer}
    </div>
  )
}

/**
 * Bloque de ajustes: tarjeta con un título corto (con su «?», si hace falta) y acciones a la derecha. `toggle`: un
 * interruptor delante del título que activa el bloque (el título es su etiqueta).
 */
export function Block({
  title,
  tip,
  help,
  actions,
  toggle,
  children,
  className = ''
}: {
  title: string
  tip?: React.ReactNode
  /** Una línea de ayuda bajo el título (como mucho). */
  help?: React.ReactNode
  actions?: React.ReactNode
  toggle?: { checked: boolean; disabled?: boolean; onChange(checked: boolean): void }
  children?: React.ReactNode
  className?: string
}): React.JSX.Element {
  const heading = (
    <h3 className="min-w-0 text-[12.5px] font-medium text-fg">
      {toggle ? (
        <Switch label={title} checked={toggle.checked} disabled={toggle.disabled} onChange={toggle.onChange}>
          {title}
        </Switch>
      ) : (
        title
      )}
    </h3>
  )
  return (
    <section className={`${cardClass} ${className}`}>
      <div
        className={`flex min-h-10 items-center gap-2 px-4 py-2 ${headerGradient} ${
          children ? 'rounded-t-lg border-b border-line/70' : 'rounded-lg'
        }`}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            {heading}
            {tip && <HelpTip label={`Más información: ${title}`}>{tip}</HelpTip>}
          </span>
          {help && <p className={helpLine}>{help}</p>}
        </div>
        {actions}
      </div>
      {children && <div className="flex flex-col gap-3.5 p-4">{children}</div>}
    </section>
  )
}

/**
 * Fila de ajuste en dos columnas: la etiqueta (ancho fijo) y, justo a continuación, el control con su «?» (`tip`).
 * `help`: una línea visible bajo el control (un estado o un aviso; la explicación va en `tip`).
 */
export function SettingRow({
  title,
  help,
  tip,
  tipLabel,
  tipBesideTitle = false,
  disabled = false,
  children
}: {
  title: React.ReactNode
  help?: React.ReactNode
  tip?: React.ReactNode
  /** Nombre del «?» (por defecto, «Más información: {title}» si el título es texto). */
  tipLabel?: string
  /** El «?» junto al título en vez de tras el control (para controles que ocupan todo el ancho, como una lista). */
  tipBesideTitle?: boolean
  disabled?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  const label = tipLabel ?? (typeof title === 'string' ? `Más información: ${title}` : 'Más información')
  const helpTip = tip ? <HelpTip label={label}>{tip}</HelpTip> : null
  return (
    <div className={`${ROW_COLUMNS} items-start ${disabled ? 'opacity-50' : ''}`}>
      <span className="flex min-w-0 items-center gap-1.5 pt-[5px] leading-snug text-muted">
        {title}
        {tipBesideTitle && helpTip}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-h-[26px] min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
          {children}
          {!tipBesideTitle && helpTip}
        </div>
        {help && <div className={helpLine}>{help}</div>}
      </div>
    </div>
  )
}

/**
 * Interruptor accesible (`role="switch"`, Espacio o Enter lo cambian), sin animación. Con `children`, el texto va
 * pegado a su derecha y también lo cambia al pulsarlo. `label`: su nombre accesible (por defecto, el texto).
 */
export function Switch({
  label,
  checked,
  disabled = false,
  onChange,
  children
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange(checked: boolean): void
  children?: React.ReactNode
}): React.JSX.Element {
  const button = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`flex h-[18px] w-[30px] shrink-0 items-center rounded-full border p-[2px] disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? 'justify-end border-accent bg-accent' : 'justify-start border-line bg-raised hover:border-dim'
      }`}
    >
      <span aria-hidden="true" className={`size-3 rounded-full ${checked ? 'bg-bg' : 'bg-muted'}`} />
    </button>
  )
  if (!children) return button
  return (
    <label className={`inline-flex min-w-0 items-center gap-2 ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
      {button}
      <span className={`min-w-0 ${disabled ? 'opacity-60' : ''}`}>{children}</span>
    </label>
  )
}
