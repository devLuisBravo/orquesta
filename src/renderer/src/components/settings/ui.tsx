// Piezas comunes de los editores de ajustes.
import { useId } from 'react'
import { SUBAGENT_MODELS } from '@shared/config'
import { EFFORT_LEVELS } from '@shared/types'
import { buttonClass as modalButtonClass } from '../dialogs/Modal'
import { OneLine } from '../ui/OneLine'
import { HelpTip, Tooltip } from '../ui/Tooltip'

/** Brillo interior suave de los bordes (casi invisible en el tema claro). */
const INNER_GLOW = 'shadow-[inset_0_1px_0_0_rgb(255_255_255/0.04)]'

/** Campo sin anchura: para combinar con un `w-*` propio. */
export const inputBase =
  'rounded-md border border-line bg-bg px-2.5 py-1.5 text-fg placeholder:text-dim hover:border-[color-mix(in_srgb,var(--color-accent)_25%,var(--color-line))] focus:border-accent/70 focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_18%,transparent)] focus:outline-none disabled:opacity-60'

/**
 * Campo a todo el ancho. El ancho va en `:where()` (sin especificidad): un `w-*` añadido al lado gana siempre, sea
 * cual sea el orden de las clases en el CSS.
 */
export const inputClass = `[:where(&)]:w-full ${inputBase}`

export const smallButton =
  'rounded-md border border-line bg-panel px-2.5 py-1 text-[11px] text-muted shadow-[inset_0_1px_0_0_rgb(255_255_255/0.04)] hover:border-[color-mix(in_srgb,var(--color-accent)_35%,var(--color-line))] hover:bg-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50'

export const iconButton =
  'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg disabled:opacity-40'

/** Tarjeta de un bloque de ajustes: borde de 1 px con brillo interior. */
export const cardClass = 'rounded-lg border border-line bg-panel shadow-[inset_0_1px_0_0_rgb(255_255_255/0.04)]'

/** Degradado muy sutil de las cabeceras (tarjetas y secciones). */
export const headerGradient =
  'bg-[linear-gradient(180deg,color-mix(in_srgb,var(--color-accent)_6%,transparent),transparent)]'

/** Ítem de una lista lateral: barra de acento a la izquierda y fondo sutil si está activo. */
export function navItemClass(active: boolean): string {
  return `relative flex w-full rounded-md px-3 py-2 text-left before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full ${
    active
      ? 'bg-[color-mix(in_srgb,var(--color-accent)_10%,transparent)] text-fg before:bg-accent before:shadow-[0_0_6px_color-mix(in_srgb,var(--color-accent)_60%,transparent)]'
      : 'text-muted before:bg-transparent hover:bg-hover hover:text-fg'
  }`
}

export const buttonClass = {
  ...modalButtonClass,
  primary: `${modalButtonClass.primary} shadow-[0_0_14px_-4px_color-mix(in_srgb,var(--color-accent)_55%,transparent)]`
}

/** Texto de la ayuda visible (una línea, como mucho, por bloque). */
const FIELD_HELP = 'text-[11px] leading-snug text-dim'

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
    <div className={`relative flex flex-wrap items-center gap-x-4 gap-y-3 px-6 py-4 ${headerGradient}`}>
      {/* Base `auto`: si el subtítulo no cabe junto a los controles, estos bajan a otra fila antes de cortarlo. */}
      <div className="min-w-[16rem] flex-[1_1_auto]">
        <span className="flex items-center gap-2">
          <h2 className="text-[14px] font-medium tracking-wide text-fg">{title}</h2>
          {tip && <HelpTip label={`Más información: ${title}`}>{tip}</HelpTip>}
        </span>
        {subtitle && <OneLine className="mt-1 text-[11px] text-dim select-text">{subtitle}</OneLine>}
      </div>
      {children}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-[linear-gradient(90deg,color-mix(in_srgb,var(--color-accent)_55%,transparent),var(--color-line)_45%)]"
      />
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
      <h3 className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] font-medium text-fg">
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
    <div role="group" aria-label={label} className="flex shrink-0 gap-0.5 rounded-md border border-line bg-bg p-0.5">
      {options.map((o) => {
        const button = (
          <button
            key={o.value}
            type="button"
            aria-pressed={o.value === value}
            onClick={() => onChange(o.value)}
            className={`rounded px-2.5 py-1 text-[11px] whitespace-nowrap ${o.mono ? 'font-mono' : ''} ${
              o.value === value
                ? 'bg-accent/15 text-accent shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-accent)_35%,transparent),0_0_10px_-3px_color-mix(in_srgb,var(--color-accent)_50%,transparent)]'
                : 'text-muted hover:bg-hover hover:text-fg'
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
  { value: 'raw', label: 'JSON / texto crudo' }
]

export function Notice({
  tone = 'info',
  children
}: {
  tone?: 'info' | 'warn' | 'error'
  children: React.ReactNode
}): React.JSX.Element {
  const cls =
    tone === 'error'
      ? 'border-danger/40 bg-danger/10 text-danger'
      : tone === 'warn'
        ? 'border-warn/40 bg-warn/10 text-warn'
        : 'border-line border-l-accent/60 bg-raised/60 text-muted'
  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className={`rounded-md border border-l-2 px-3.5 py-2.5 leading-relaxed ${INNER_GLOW} ${cls}`}
    >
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
      className="flex flex-wrap items-center gap-3 border-b border-warn/40 bg-warn/10 px-6 py-2.5 text-warn"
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
    <div className={`flex flex-wrap items-center gap-2 border-t border-line bg-panel px-6 py-3 ${INNER_GLOW}`}>
      <span className="min-w-0 flex-1 text-[11px] text-dim">{hint ?? (dirty ? 'Cambios sin guardar' : 'Sin cambios')}</span>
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
  return (
    <div className="flex gap-2">
      <select
        aria-label={ariaLabel}
        className={known ? inputClass : `${inputBase} w-40 shrink-0`}
        value={known ? value : CUSTOM}
        onChange={(e) => onChange(e.target.value === CUSTOM ? 'claude-' : e.target.value)}
      >
        <option value="">{defaultLabel}</option>
        {aliases.map((m) => (
          <option key={m} value={m}>
            {MODEL_LABELS[m] ?? m}
          </option>
        ))}
        <option value={CUSTOM}>Otro ID…</option>
      </select>
      {!known && (
        <input
          aria-label={`${ariaLabel}: ID del modelo`}
          className={`${inputClass} font-mono`}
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
  return (
    <select aria-label={ariaLabel} className={inputClass} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{defaultLabel}</option>
      {EFFORT_LEVELS.map((e) => (
        <option key={e} value={e}>
          {e}
        </option>
      ))}
    </select>
  )
}

export function Loading({ error }: { error?: string | null }): React.JSX.Element {
  return (
    <div className="px-6 py-5">{error ? <Notice tone="error">{error}</Notice> : <span className="text-dim">Cargando…</span>}</div>
  )
}
