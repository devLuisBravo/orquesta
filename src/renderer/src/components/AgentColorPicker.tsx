import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AGENT_COLORS, type AgentColor } from '@shared/types'
import { AGENT_COLOR_LABEL, agentColorVar } from '@renderer/lib/agentColors'
import { Tooltip } from './ui/Tooltip'

const PANEL_WIDTH = 132
const MARGIN = 8

/** Rejilla con los 8 colores. Sirve en el selector desplegable y en el diálogo de nuevo agente. */
export function ColorSwatches({
  value,
  onChange,
  size = 'md'
}: {
  value: AgentColor
  onChange(color: AgentColor): void
  size?: 'sm' | 'md'
}): React.JSX.Element {
  const box = size === 'sm' ? 'size-5' : 'size-6'
  return (
    <div role="radiogroup" aria-label="Color del agente" className="flex flex-wrap gap-1.5">
      {AGENT_COLORS.map((color) => {
        const selected = color === value
        return (
          <button
            key={color}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={AGENT_COLOR_LABEL[color]}
            title={AGENT_COLOR_LABEL[color]}
            onClick={() => onChange(color)}
            className={`${box} shrink-0 rounded border-2 ${
              selected ? 'border-fg' : 'border-transparent hover:border-muted'
            }`}
            style={{ backgroundColor: agentColorVar(color) }}
          />
        )
      })}
    </div>
  )
}

/**
 * Muestra pequeña (un cuadrado, que no se confunde con el punto redondo del estado) con el color del agente que abre
 * un selector de los 8 colores. El panel va en una capa fija (no lo recortan la tarjeta ni el panel de la terminal).
 * `className`: p. ej. para que solo aparezca con el ratón encima de la tarjeta o la cabecera.
 */
export function AgentColorPicker({
  color,
  agentTitle,
  onChange,
  sizeClass = 'size-5',
  className = ''
}: {
  color: AgentColor
  agentTitle: string
  onChange(color: AgentColor): void
  sizeClass?: string
  className?: string
}): React.JSX.Element {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const open = position !== null

  useEffect(() => {
    if (!open) return
    const close = (): void => setPosition(null)
    const onMouseDown = (e: MouseEvent): void => {
      const target = e.target
      if (!(target instanceof Node)) return
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return
      close()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      close()
      buttonRef.current?.focus()
    }
    const onScroll = (e: Event): void => {
      if (!(e.target instanceof Node && panelRef.current?.contains(e.target))) close()
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  function toggle(): void {
    if (open || !buttonRef.current) {
      setPosition(null)
      return
    }
    const rect = buttonRef.current.getBoundingClientRect()
    const left = Math.max(MARGIN, Math.min(rect.left, window.innerWidth - PANEL_WIDTH - MARGIN))
    setPosition({ top: rect.bottom + 4, left })
  }

  const label = AGENT_COLOR_LABEL[color]

  return (
    <>
      <Tooltip content={`Color: ${label}. Clic para cambiarlo`}>
        <button
          ref={buttonRef}
          type="button"
          onClick={toggle}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`Color de ${agentTitle}: ${label}. Cambiar`}
          // Abierto, sigue a la vista aunque el ratón salga de la tarjeta.
          className={`flex shrink-0 items-center justify-center rounded hover:bg-hover ${sizeClass} ${
            open ? '' : className
          }`}
        >
          <span className="size-2.5 rounded-sm" style={{ backgroundColor: agentColorVar(color) }} />
        </button>
      </Tooltip>
      {position &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={`Color de ${agentTitle}`}
            className="fixed z-40 rounded-md border border-line bg-panel p-2 shadow-2xl shadow-black/60"
            style={{ top: position.top, left: position.left, width: PANEL_WIDTH }}
          >
            <ColorSwatches
              value={color}
              size="sm"
              onChange={(next) => {
                setPosition(null)
                if (next !== color) onChange(next)
              }}
            />
          </div>,
          document.body
        )}
    </>
  )
}
