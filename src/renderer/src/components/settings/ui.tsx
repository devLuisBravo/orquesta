// Piezas comunes de los editores de ajustes.
import { useId } from 'react'
import { SUBAGENT_MODELS } from '@shared/config'
import { EFFORT_LEVELS } from '@shared/types'
import { buttonClass as modalButtonClass } from '../dialogs/Modal'

/** Brillo interior suave de los bordes (casi invisible en el tema claro). */
const INNER_GLOW = 'shadow-[inset_0_1px_0_0_rgb(255_255_255/0.04)]'

/** Campo sin anchura: para combinar con un `w-*` propio. */
export const inputBase =
  'rounded-md border border-line bg-bg px-2.5 py-1.5 text-fg placeholder:text-dim hover:border-[color-mix(in_srgb,var(--color-accent)_25%,var(--color-line))] focus:border-accent/70 focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_18%,transparent)] focus:outline-none disabled:opacity-60'

export const inputClass = `w-full ${inputBase}`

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

/**
 * Bloque de ajustes con cabecera: título en versalitas, una línea de ayuda y el contenido.
 * `header` sustituye al título (p. ej. un interruptor que activa el bloque).
 */
export function Card({
  title,
  help,
  header,
  actions,
  children,
  className = ''
}: {
  title?: string
  help?: React.ReactNode
  header?: React.ReactNode
  actions?: React.ReactNode
  children?: React.ReactNode
  className?: string
}): React.JSX.Element {
  const hasHeader = title !== undefined || header !== undefined
  return (
    <section className={`${cardClass} ${className}`}>
      {hasHeader && (
        <div
          className={`flex items-start gap-3 px-4 py-3 ${headerGradient} ${
            children ? 'rounded-t-lg border-b border-line/70' : 'rounded-lg'
          }`}
        >
          <div className="min-w-0 flex-1">
            {header ?? (
              <>
                <h3 className="flex items-center gap-2 text-[10.5px] font-medium tracking-[0.14em] text-muted uppercase">
                  <span aria-hidden="true" className="h-2.5 w-0.5 rounded-full bg-accent/70" />
                  {title}
                </h3>
                {help && <p className="mt-1 text-[11px] leading-snug text-dim">{help}</p>}
              </>
            )}
          </div>
          {actions}
        </div>
      )}
      {children && <div className="flex flex-col gap-4 p-4">{children}</div>}
    </section>
  )
}

export function Field({
  label,
  help,
  children
}: {
  label: string
  help?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-muted">{label}</span>
      {children}
      {help && <span className="text-[11px] leading-snug text-dim">{help}</span>}
    </label>
  )
}

/** Grupo de controles con título (varios controles: no cabe en un <label>). */
export function FieldGroup({
  label,
  help,
  children
}: {
  label: string
  help?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const id = useId()
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1.5">
      <span id={id} className="text-muted">
        {label}
      </span>
      {children}
      {help && <span className="text-[11px] leading-snug text-dim">{help}</span>}
    </div>
  )
}

export function SectionHeader({
  title,
  subtitle,
  children
}: {
  title: string
  subtitle?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={`relative flex flex-wrap items-center gap-x-4 gap-y-3 px-6 py-4 ${headerGradient}`}>
      {/* Base `auto`: si el subtítulo no cabe junto a los controles, estos bajan a otra fila antes de cortarlo. */}
      <div className="min-w-[16rem] flex-[1_1_auto]">
        <h2 className="text-[14px] font-medium tracking-wide text-fg">{title}</h2>
        {subtitle && <div className="mt-1 truncate text-[11px] text-dim select-text">{subtitle}</div>}
      </div>
      {children}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-[linear-gradient(90deg,color-mix(in_srgb,var(--color-accent)_55%,transparent),var(--color-line)_45%)]"
      />
    </div>
  )
}

export interface SegmentOption<T extends string> {
  value: T
  label: string
}

/** Botones excluyentes (ámbito, modo de vista). */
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
    <div role="group" aria-label={label} className="flex gap-0.5 rounded-md border border-line bg-bg p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`rounded px-2.5 py-1 text-[11px] ${
            o.value === value
              ? 'bg-accent/15 text-accent shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-accent)_35%,transparent),0_0_10px_-3px_color-mix(in_srgb,var(--color-accent)_50%,transparent)]'
              : 'text-muted hover:bg-hover hover:text-fg'
          }`}
        >
          {o.label}
        </button>
      ))}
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
    <div className={`flex items-center gap-2 border-t border-line bg-panel px-6 py-3 ${INNER_GLOW}`}>
      <span className="flex-1 text-[11px] text-dim">{hint ?? (dirty ? 'Cambios sin guardar' : 'Sin cambios')}</span>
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
