// Piezas comunes de los editores de ajustes.
import { useId } from 'react'
import { SUBAGENT_MODELS } from '@shared/config'
import { EFFORT_LEVELS } from '@shared/types'
import { buttonClass as uiButtonClass } from '../ui/Button'
import { Select, type SelectOption } from '../ui/Select'
import { OneLine } from '../ui/OneLine'
import { HelpTip, Tooltip } from '../ui/Tooltip'


/** Campo sin anchura: para combinar con un `w-*` propio. */
export const inputBase =
  'rounded-control border border-hairline-strong bg-fill-soft px-3 py-[5px] text-[13px] leading-[18px] text-fg placeholder:text-dim hover:bg-fill focus:border-accent focus:outline-none disabled:opacity-60 [&_option]:bg-card'

/**
 * Campo a todo el ancho. El ancho va en `:where()` (sin especificidad): un `w-*` añadido al lado gana siempre, sea
 * cual sea el orden de las clases en el CSS.
 */
export const inputClass = `[:where(&)]:w-full ${inputBase}`

/** Botón pequeño del sistema (cápsula secundaria). */
export const smallButton = uiButtonClass('secondary', { size: 'sm' })

/** Botón de solo icono (redondo, 28 px): con su `Tooltip` y su `aria-label`. */
export const iconButton = 'ui-icon-btn size-7 shrink-0 disabled:opacity-40'

/** Bloque de ajustes: relleno translúcido y esquinas de las secciones de las hojas, sin borde marcado. */
export const cardClass = 'rounded-[18px] border border-hairline bg-row-glass'

/** Antes, el degradado de las cabeceras; el sistema nuevo no lo usa. */
export const headerGradient = ''

/** Ítem de una lista lateral (índice de Ajustes): como una opción de menú, seleccionado con relleno y filo. */
export function navItemClass(active: boolean): string {
  return `relative flex w-full min-h-8 rounded-[10px] px-3 py-[7px] text-left text-[13px] leading-[18px] ${
    active
      ? 'bg-selected font-semibold text-fg shadow-[inset_0_0_0_1px_var(--color-hairline-strong)]'
      : 'text-muted hover:bg-fill-soft hover:text-fg'
  }`
}

/** Botones de los editores: la acción principal (`cta`), la secundaria y la destructiva, todos en cápsula. */
export const buttonClass = {
  primary: uiButtonClass('primary'),
  danger: uiButtonClass('secondary', { danger: true }),
  ghost: uiButtonClass('secondary')
}

/** Texto de la ayuda visible (una línea, como mucho, por bloque). */
const FIELD_HELP = 'text-[12px] leading-4 text-dim'

/**
 * Campo con su etiqueta encima. `tip`: la explicación, en un «?» junto a la etiqueta; `help`: una línea visible
 * debajo (un estado, p. ej. la carpeta que saldrá). El «?» queda fuera del `<label>`, así no entra en el nombre del
 * control: la etiqueta usa `display: contents` y sus piezas se colocan en la rejilla junto a él.
 */
export function Field({
  label,
  help,
  tip,
  children
}: {
  label: string
  help?: React.ReactNode
  tip?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-1.5 gap-y-1.5">
      <label className="contents">
        <span className="text-muted">{label}</span>
        <div className="col-span-2 min-w-0">{children}</div>
        {help && <span className={`col-span-2 ${FIELD_HELP}`}>{help}</span>}
      </label>
      {tip && (
        <span className="col-start-2 row-start-1 flex">
          <HelpTip label={`Más información: ${label}`}>{tip}</HelpTip>
        </span>
      )}
    </div>
  )
}

/** Grupo de controles con título (varios controles: no cabe en un <label>). `tip` y `help`, como en `Field`. */
export function FieldGroup({
  label,
  help,
  tip,
  children
}: {
  label: string
  help?: React.ReactNode
  tip?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const id = useId()
  return (
    <div role="group" aria-labelledby={id} className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-center gap-1.5">
        <span id={id} className="text-muted">
          {label}
        </span>
        {tip && <HelpTip label={`Más información: ${label}`}>{tip}</HelpTip>}
      </span>
      {children}
      {help && <span className={FIELD_HELP}>{help}</span>}
    </div>
  )
}

/**
 * Cabecera de una sección: título (con su «?», si hace falta) y una línea debajo (una ruta, un estado); si no cabe,
 * entera en un tooltip. Los controles van a la derecha y bajan a otra fila antes de cortar el título.
 */
export function SectionHeader({
  title,
  tip,
  subtitle,
  children
}: {
  title: string
  /** La explicación de la sección, en un «?» junto al título. */
  tip?: React.ReactNode
  subtitle?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="relative flex flex-wrap items-center gap-x-4 gap-y-3 px-8 pt-6 pb-4">
      {/* Base `auto`: si el subtítulo no cabe junto a los controles, estos bajan a otra fila antes de cortarlo. */}
      <div className="min-w-[16rem] flex-[1_1_auto]">
        <span className="flex items-center gap-2">
          <h2 className="font-display text-[20px] leading-7 font-semibold tracking-[-0.01em] text-fg">{title}</h2>
          {tip && <HelpTip label={`Más información: ${title}`}>{tip}</HelpTip>}
        </span>
        {subtitle && <OneLine className="mt-0.5 text-[12px] text-dim select-text">{subtitle}</OneLine>}
      </div>
      {children}
    </div>
  )
}

/** Título de un grupo dentro de una sección («Activos», «Desactivados», «Servidores»), con su «?» y acciones. */
export function GroupTitle({
  title,
  tip,
  detail,
  children
}: {
  title: string
  tip?: React.ReactNode
  /** Junto al título, atenuado (p. ej. el archivo, en mono). */
  detail?: React.ReactNode
  /** Acciones a la derecha. */
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-h-7 items-center gap-2">
      <h3 className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] font-semibold text-fg">
        <span className="shrink-0">{title}</span>
        {detail && <span className="min-w-0 truncate font-normal text-dim">{detail}</span>}
        {tip && <HelpTip label={`Más información: ${title}`}>{tip}</HelpTip>}
      </h3>
      {children}
    </div>
  )
}

export interface SegmentOption<T extends string> {
  value: T
  label: string
  /** Tooltip de la opción (p. ej. el archivo que edita). */
  tip?: React.ReactNode
  /** La etiqueta es un nombre de archivo: en mono. */
  mono?: boolean
}

/** Botones excluyentes (ámbito, modo de vista). Cada etiqueta, en una línea. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange
}: {
  label: string
  options: readonly SegmentOption<NoInfer<T>>[]
  value: T
  onChange(value: NoInfer<T>): void
}): React.JSX.Element {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 gap-0.5 rounded-pill bg-track p-[3px]">
      {options.map((o) => {
        const button = (
          <button
            key={o.value}
            type="button"
            aria-pressed={o.value === value}
            onClick={() => onChange(o.value)}
            className={`flex h-[26px] items-center rounded-pill px-3 text-[12px] whitespace-nowrap ${o.mono ? 'font-mono' : ''} ${
              o.value === value ? 'bg-track-on font-semibold text-fg' : 'text-muted hover:bg-fill-soft hover:text-fg'
            }`}
          >
            {o.label}
          </button>
        )
        return o.tip ? (
          <Tooltip key={o.value} content={o.tip}>
            {button}
          </Tooltip>
        ) : (
          button
        )
      })}
    </div>
  )
}

export type ViewMode = 'form' | 'raw'

export const VIEW_MODES: SegmentOption<ViewMode>[] = [
  { value: 'form', label: 'Formulario' },
  { value: 'raw', label: 'Archivo' }
]

export function Notice({
  tone = 'info',
  children
}: {
  tone?: 'info' | 'warn' | 'error'
  children: React.ReactNode
}): React.JSX.Element {
  const cls =
    tone === 'error' ? 'bg-error-soft text-error' : tone === 'warn' ? 'bg-needs-soft text-fg' : 'bg-fill-soft text-muted'
  return (
    <div role={tone === 'error' ? 'alert' : undefined} className={`rounded-row px-4 py-2.5 leading-[20px] ${cls}`}>
      {children}
    </div>
  )
}

export function ErrorList({ errors }: { errors: string[] }): React.JSX.Element | null {
  if (errors.length === 0) return null
  return (
    <Notice tone="error">
      <ul className="flex flex-col gap-0.5">
        {errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </Notice>
  )
}

/** Aviso de cambio externo con cambios sin guardar. */
export function ExternalChangeBanner({
  onReload,
  onKeep
}: {
  onReload(): void
  onKeep(): void
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 bg-needs-soft px-8 py-2.5 text-fg"
    >
      <span className="flex-1">Cambió fuera de la app. Tienes cambios sin guardar.</span>
      <button type="button" className={smallButton} onClick={onReload}>
        Recargar
      </button>
      <button type="button" className={smallButton} onClick={onKeep}>
        Mantener mis cambios
      </button>
    </div>
  )
}

/** Barra inferior: Descartar + Guardar (que abre la vista previa). */
export function SaveBar({
  dirty,
  onSave,
  onDiscard,
  saveLabel = 'Guardar…',
  disabled = false,
  hint
}: {
  dirty: boolean
  onSave(): void
  onDiscard?: () => void
  saveLabel?: string
  disabled?: boolean
  hint?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-hairline bg-page px-8 py-3">
      <span className="min-w-0 flex-1 text-[12px] text-dim">{hint ?? (dirty ? 'Cambios sin guardar' : 'Sin cambios')}</span>
      {onDiscard && (
        <button type="button" className={buttonClass.ghost} disabled={!dirty} onClick={onDiscard}>
          Descartar
        </button>
      )}
      <button type="button" className={buttonClass.primary} disabled={disabled} onClick={onSave}>
        {saveLabel}
      </button>
    </div>
  )
}

export const MODEL_LABELS: Record<string, string> = {
  inherit: 'inherit (el de la sesión)',
  sonnet: 'sonnet',
  opus: 'opus',
  haiku: 'haiku',
  fable: 'fable'
}

const CUSTOM = '__custom__'

/**
 * Modelo: «por defecto» (''), los alias conocidos o un ID libre. `aliases` permite quitar
 * `inherit` donde no tiene sentido (el `model` de la sesión).
 */
export function ModelPicker({
  value,
  onChange,
  defaultLabel,
  aliases = SUBAGENT_MODELS,
  ariaLabel
}: {
  value: string
  onChange(value: string): void
  defaultLabel: string
  aliases?: readonly string[]
  ariaLabel: string
}): React.JSX.Element {
  const known = value === '' || aliases.includes(value)
  const options: SelectOption[] = [
    { value: '', label: defaultLabel },
    ...aliases.map((m) => ({ value: m, label: MODEL_LABELS[m] ?? m })),
    { value: CUSTOM, label: 'Otro ID…' }
  ]
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select
        label={ariaLabel}
        showLabel={false}
        value={known ? value : CUSTOM}
        options={options}
        onChange={(next) => onChange(next === CUSTOM ? 'claude-' : next)}
      />
      {!known && (
        <input
          aria-label={`${ariaLabel}: ID del modelo`}
          className={`${inputBase} w-56 min-w-0 font-mono`}
          value={value}
          placeholder="claude-…"
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  )
}

export function EffortSelect({
  value,
  onChange,
  defaultLabel,
  ariaLabel
}: {
  value: string
  onChange(value: string): void
  defaultLabel: string
  ariaLabel?: string
}): React.JSX.Element {
  const options: SelectOption[] = [{ value: '', label: defaultLabel }, ...EFFORT_LEVELS.map((e) => ({ value: e, label: e }))]
  return <Select label={ariaLabel ?? 'Esfuerzo'} showLabel={false} value={value} options={options} onChange={onChange} />
}

export function Loading({ error }: { error?: string | null }): React.JSX.Element {
  return (
    <div className="px-8 py-5">{error ? <Notice tone="error">{error}</Notice> : <span className="text-dim">Cargando…</span>}</div>
  )
}
