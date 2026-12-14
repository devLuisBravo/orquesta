import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { edgeOption, stepOption, typeahead } from '@renderer/lib/fxSelect'
import { CheckSmall, Chevron } from './UiIcons'

export interface SelectOption {
  value: string
  /** Texto (para leerlo y para «escribir para saltar»). */
  label: string
  /** Lo que se pinta, si no es solo el texto (p. ej. la dirección de un repo). */
  node?: React.ReactNode
  disabled?: boolean
}

/** Tiempo para seguir escribiendo en «escribir para saltar». */
const TYPEAHEAD_MS = 700
const MENU_GAP = 6
const MENU_MAX = 300

/**
 * Desplegable: una cápsula («Repo · orquesta ▾») que abre un menú flotante de cristal. Accesible como un `combobox` con
 * su `listbox`: Enter, Espacio o ↓ lo abren; ↑/↓, Inicio y Fin se mueven; Enter elige; Esc o Tab cierran; escribir
 * salta a la opción que empieza por ello. El menú se pinta en la raíz de la vista más cercana marcada con
 * `data-ui-portal` (fuera de un cristal, que recortaría su posición) o en `body`, y se abre hacia arriba si abajo no
 * cabe.
 */
export function Select({
  label,
  value,
  options,
  onChange,
  disabled = false,
  showLabel = true,
  className = ''
}: {
  /** Nombre del campo (se ve dentro de la cápsula y es su etiqueta accesible). */
  label: string
  value: string
  options: readonly SelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
  /** Sin el nombre dentro de la cápsula (cuando ya va al lado, como en las filas de las hojas). */
  showLabel?: boolean
  className?: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [root, setRoot] = useState<Element | null>(null)
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; width: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const typed = useRef({ text: '', at: 0 })
  const id = useId()
  const selected = options.findIndex((o) => o.value === value)
  const current = options[selected]

  const openMenu = (): void => {
    if (disabled) return
    setActive(selected >= 0 && !options[selected].disabled ? selected : edgeOption(options, 'first'))
    setRoot(buttonRef.current?.closest('[data-ui-portal]') ?? document.body)
    setOpen(true)
  }
  const close = (focusButton = true): void => {
    setOpen(false)
    if (focusButton) buttonRef.current?.focus()
  }
  const choose = (i: number): void => {
    const option = options[i]
    if (!option || option.disabled) return
    if (option.value !== value) onChange(option.value)
    close()
  }

  // Posición: debajo de la cápsula o, si no cabe, encima.
  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return
    const r = buttonRef.current.getBoundingClientRect()
    const width = Math.max(r.width, 220)
    const left = Math.min(r.left, window.innerWidth - width - 8)
    const below = window.innerHeight - r.bottom
    setPlace(
      below >= Math.min(MENU_MAX, options.length * 34 + 16) + MENU_GAP
        ? { left, top: r.bottom + MENU_GAP, width }
        : { left, bottom: window.innerHeight - r.top + MENU_GAP, width }
    )
  }, [open, options.length])

  useEffect(() => {
    if (open) listRef.current?.focus()
  }, [open, place])

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  // Un clic fuera lo cierra.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (listRef.current?.contains(t) || buttonRef.current?.contains(t)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [open])

  const onListKey = (e: React.KeyboardEvent): void => {
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        e.preventDefault()
        setActive((i) => stepOption(options, i < 0 ? edgeOption(options, 'first') : i, e.key === 'ArrowDown' ? 1 : -1))
        return
      case 'Home':
      case 'End':
        e.preventDefault()
        setActive(edgeOption(options, e.key === 'Home' ? 'first' : 'last'))
        return
      case 'Enter':
      case ' ':
        e.preventDefault()
        choose(active)
        return
      case 'Escape':
        e.preventDefault()
        e.stopPropagation()
        close()
        return
      case 'Tab':
        close(false)
        return
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = e.timeStamp
      const text = now - typed.current.at < TYPEAHEAD_MS ? typed.current.text + e.key : e.key
      typed.current = { text, at: now }
      const i = typeahead(options, text, active)
      if (i >= 0) setActive(i)
    }
  }

  const listId = `${id}-list`

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        className={className ? `ui-select ${className}` : "ui-select"}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            openMenu()
          }
        }}
      >
        {showLabel && <span className="ui-select-l">{label}</span>}
        <span className="ui-select-v">{current ? (current.node ?? current.label) : '—'}</span>
        <Chevron dir={open ? 'up' : 'down'} />
      </button>
      {open &&
        root &&
        createPortal(
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={label}
            tabIndex={-1}
            aria-activedescendant={active >= 0 ? `${id}-o${active}` : undefined}
            className="ui-glass ui-menu"
            style={{
              left: place?.left ?? 0,
              top: place?.top,
              bottom: place?.bottom,
              minWidth: place?.width,
              maxHeight: MENU_MAX,
              visibility: place ? 'visible' : 'hidden'
            }}
            onKeyDown={onListKey}
          >
            {options.map((o, i) => (
              <div
                key={o.value}
                id={`${id}-o${i}`}
                role="option"
                aria-selected={o.value === value}
                data-active={i === active}
                aria-disabled={o.disabled || undefined}
                className="ui-menu-o"
                onMouseMove={() => !o.disabled && setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
              >
                <span className="ui-menu-c">{o.value === value && <CheckSmall size={14} />}</span>
                <span className="ui-menu-t">{o.node ?? o.label}</span>
              </div>
            ))}
          </div>,
          root
        )}
    </>
  )
}
