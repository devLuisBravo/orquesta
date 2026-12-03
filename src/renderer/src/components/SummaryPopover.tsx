import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { VoiceButton } from './VoiceButton'

interface SummaryPopoverProps {
  agentId: string
  agentTitle: string
  summary: string
  lastMessage: string | null
}

const PANEL_WIDTH = 380
const PANEL_MAX_HEIGHT = 440
const MARGIN = 8
const OPEN_DELAY_MS = 150
const CLOSE_DELAY_MS = 200

/**
 * Chip «Resumen» de la tarjeta de un agente terminado. Al pasar el ratón (o con clic, para teclado y
 * táctil) abre al lado de la tarjeta el resumen en grande, el mensaje completo y el 🎤 para contestar.
 */
export function SummaryPopover({ agentId, agentTitle, summary, lastMessage }: SummaryPopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  /** Abierto con clic: no se cierra al sacar el ratón. */
  const [pinned, setPinned] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function clearTimer(): void {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }

  function place(): void {
    const button = buttonRef.current
    if (!button) return
    // Junto a la tarjeta (a su izquierda: el panel derecho está pegado al borde de la ventana).
    const anchor = (button.closest('[data-agent-card]') as HTMLElement | null) ?? button
    const rect = anchor.getBoundingClientRect()
    const top = Math.max(MARGIN, Math.min(rect.top, window.innerHeight - PANEL_MAX_HEIGHT - MARGIN))
    setPosition({ top, right: window.innerWidth - rect.left + MARGIN })
  }

  function show(): void {
    clearTimer()
    place()
    setOpen(true)
  }

  function hide(): void {
    clearTimer()
    setOpen(false)
    setPinned(false)
    setExpanded(false)
  }

  function hoverIn(): void {
    clearTimer()
    if (!open) timer.current = setTimeout(show, OPEN_DELAY_MS)
  }

  function hoverOut(): void {
    clearTimer()
    if (!pinned) timer.current = setTimeout(hide, CLOSE_DELAY_MS)
  }

  useEffect(() => clearTimer, [])

  useEffect(() => {
    if (!open) return
    // Como `hide`, pero solo con refs y setters (estables) para no rehacer la suscripción.
    const close = (): void => {
      if (timer.current !== null) clearTimeout(timer.current)
      timer.current = null
      setOpen(false)
      setPinned(false)
      setExpanded(false)
    }
    const inside = (target: EventTarget | null): boolean =>
      target instanceof Node &&
      ((buttonRef.current?.contains(target) ?? false) || (panelRef.current?.contains(target) ?? false))
    const onMouseDown = (e: MouseEvent): void => {
      if (!inside(e.target)) close()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        close()
        buttonRef.current?.focus()
      }
    }
    const onScroll = (e: Event): void => {
      if (!inside(e.target)) close()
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

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onMouseEnter={hoverIn}
        onMouseLeave={hoverOut}
        onClick={() => {
          if (open && pinned) hide()
          else {
            show()
            setPinned(true)
          }
        }}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left hover:text-fg"
      >
        <span className="shrink-0 rounded bg-status-done/15 px-1.5 py-px text-[10px] font-medium text-status-done">
          Resumen
        </span>
        <span className="truncate text-muted">{summary}</span>
      </button>
      {open &&
        position &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={`Resumen: ${agentTitle}`}
            onMouseEnter={clearTimer}
            onMouseLeave={hoverOut}
            className="fixed z-40 flex flex-col gap-2 overflow-hidden rounded-md border border-line bg-panel p-3 text-fg shadow-2xl shadow-black/60"
            style={{ top: position.top, right: position.right, width: PANEL_WIDTH, maxHeight: PANEL_MAX_HEIGHT }}
          >
            <span className="section-label">{agentTitle}</span>
            <p className="text-sm leading-snug text-fg select-text">{summary}</p>
            <div className="flex items-center gap-2">
              {lastMessage && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((v) => !v)}
                  className="rounded px-1 py-0.5 text-[11px] text-accent hover:bg-hover"
                >
                  {expanded ? 'Ocultar mensaje completo' : 'Ver mensaje completo'}
                </button>
              )}
              <span className="ml-auto">
                <VoiceButton agentId={agentId} agentTitle={agentTitle} label="Contestar" />
              </span>
            </div>
            {expanded && lastMessage && (
              <div className="min-h-0 overflow-y-auto rounded border border-line bg-bg p-2 text-[12px] leading-relaxed whitespace-pre-wrap text-muted select-text">
                {lastMessage}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  )
}
