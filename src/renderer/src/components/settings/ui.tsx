// Piezas comunes de los editores de ajustes.
import { useId } from 'react'
import { SUBAGENT_MODELS } from '@shared/config'
import { EFFORT_LEVELS } from '@shared/types'
import { buttonClass } from '../dialogs/Modal'

export const inputClass =
  'w-full rounded border border-line bg-bg px-2 py-1.5 text-fg placeholder:text-dim focus:border-accent/60 focus:outline-none disabled:opacity-60'

export const smallButton =
  'rounded border border-line px-2 py-1 text-[11px] text-muted hover:bg-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50'

export const iconButton =
  'flex h-6 w-6 shrink-0 items-center justify-center rounded text-dim hover:bg-hover hover:text-fg disabled:opacity-40'

export { buttonClass }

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
    <label className="flex flex-col gap-1">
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
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1">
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
    <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
      <div className="min-w-0 flex-1">
        <h2 className="text-[13px] text-fg">{title}</h2>
        {subtitle && <div className="mt-0.5 truncate text-[11px] text-dim select-text">{subtitle}</div>}
      </div>
      {children}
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
    <div role="group" aria-label={label} className="flex overflow-hidden rounded border border-line">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`px-2.5 py-1 text-[11px] ${
            o.value === value ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-hover hover:text-fg'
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
        : 'border-line bg-raised text-muted'
  return (
    <div role={tone === 'error' ? 'alert' : undefined} className={`rounded border px-3 py-2 leading-relaxed ${cls}`}>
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
      className="flex flex-wrap items-center gap-3 border-b border-warn/40 bg-warn/10 px-5 py-2 text-warn"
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
    <div className="flex items-center gap-2 border-t border-line px-5 py-2.5">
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
        className={`${inputClass} ${known ? '' : 'w-40 shrink-0'}`}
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
          className={inputClass}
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
    <div className="p-5">{error ? <Notice tone="error">{error}</Notice> : <span className="text-dim">Cargando…</span>}</div>
  )
}
