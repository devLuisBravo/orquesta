import { useRef } from 'react'
import { insertAtSelection } from '@renderer/lib/settings/text'

const TAB = '  '

/** Textarea monoespaciado para archivos. Tab inserta dos espacios (Mayús+Tab sale del campo). */
export function CodeTextarea({
  value,
  onChange,
  ariaLabel,
  className = '',
  placeholder,
  minRows
}: {
  value: string
  onChange(value: string): void
  ariaLabel: string
  className?: string
  placeholder?: string
  minRows?: number
}): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
    e.preventDefault()
    const el = e.currentTarget
    const { text, cursor } = insertAtSelection(el.value, el.selectionStart, el.selectionEnd, TAB)
    onChange(text)
    requestAnimationFrame(() => {
      ref.current?.setSelectionRange(cursor, cursor)
    })
  }

  return (
    <textarea
      ref={ref}
      aria-label={ariaLabel}
      spellCheck={false}
      rows={minRows}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      className={`w-full resize-none rounded-md border border-line bg-bg px-3.5 py-2.5 font-mono text-[12px] leading-relaxed text-fg placeholder:text-dim transition-[border-color,box-shadow] duration-150 focus:border-accent/70 focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_18%,transparent)] focus:outline-none ${className}`}
    />
  )
}
