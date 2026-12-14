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
      className={`w-full resize-none rounded-control border border-hairline bg-well px-4 py-3 font-mono text-[13px] leading-[20px] text-fg placeholder:text-dim focus:border-accent focus:outline-none ${className}`}
    />
  )
}
