import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '@renderer/state/store'
import { useNow } from '@renderer/lib/clock'
import { seenState, stateLabel, STATE_STYLE } from '@renderer/lib/agentState'
import { agentPlace } from '@renderer/lib/tray'
import { peekBody, placePeek, type PeekSide } from '@renderer/lib/peek'
import { AgentStateIcon } from './AgentStateIcon'
import { VoiceButton } from './VoiceButton'

interface AgentPeekPanelProps {
  agentId: string
  /** Elemento junto al que se coloca. */
  anchor: HTMLElement
  /** Lado preferido; si no cabe, el otro. */
  side: PeekSide
  panelRef: React.RefObject<HTMLDivElement | null>
  onPointerEnter: () => void
  onPointerLeave: () => void
  /**
   * `full` (lista «Agentes»): cabecera con estado, sitio y tiempo, y «Abrir».
   * `summary` (chip de la tarjeta): solo el nombre, el resumen y el mensaje completo.
   */
  variant: 'full' | 'summary'
  /** «Abrir»: lo mismo que el clic en la fila. Solo en `full`. */
  onOpen?: () => void
  width?: number
  maxHeight?: number
}

/**
 * Vistazo a un agente en un panel flotante: resumen (o último mensaje, o una línea según el estado) y el
 * 🎤 para contestarle sin abrirlo. Montarlo solo mientras está abierto.
 */
export function AgentPeekPanel({
  agentId,
  anchor,
  side,
  panelRef,
  onPointerEnter,
  onPointerLeave,
  variant,
  onOpen,
  width = 360,
  maxHeight = 440
}: AgentPeekPanelProps): React.JSX.Element | null {
  const agent = useStore((s) => s.agents.find((a) => a.record.id === agentId))
  const exists = agent !== undefined
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)

  // Se mide el panel ya pintado (invisible) y se coloca; se recoloca si cambia de alto (p. ej. «Ver más»).
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const place = (): void => {
      const next = placePeek(
        anchor.getBoundingClientRect(),
        { width: panel.offsetWidth, height: panel.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        side
      )
      setPosition((prev) => (prev && prev.top === next.top && prev.left === next.left ? prev : next))
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [anchor, side, panelRef, exists])

  if (!agent) return null

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={variant === 'summary' ? `Resumen: ${agent.record.title}` : agent.record.title}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      className={`floating fixed z-40 flex flex-col gap-2 overflow-hidden rounded-md border border-line bg-panel p-3 text-fg ${
        position ? 'fade-in' : 'invisible'
      }`}
      style={{ top: position?.top ?? 0, left: position?.left ?? 0, width, maxHeight }}
    >
      <PeekContent key={agentId} agentId={agentId} variant={variant} onOpen={onOpen} />
    </div>,
    document.body
  )
}

function PeekContent({
  agentId,
  variant,
  onOpen
}: {
  agentId: string
  variant: 'full' | 'summary'
  onOpen?: () => void
}): React.JSX.Element | null {
  const agent = useStore((s) => s.agents.find((a) => a.record.id === agentId))
  const seenSince = useStore((s) => s.seenDone[agentId])
  const spaces = useStore((s) => s.spaces)
  const windows = useStore((s) => s.isWindows())
  const now = useNow()
  const [expanded, setExpanded] = useState(false)
  if (!agent) return null

  const { record, runtime } = agent
  const state = seenState(runtime, seenSince)
  const body = peekBody(state, runtime)
  const full = body.kind === 'summary' ? body.fullMessage : body.kind === 'message' && body.long ? body.full : null

  return (
    <>
      {variant === 'full' ? (
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <AgentStateIcon state={state} className="size-4" />
            <span className="min-w-0 truncate text-[13px] font-medium text-fg">{record.title}</span>
          </div>
          <div className="flex min-w-0 items-center gap-1.5 pl-[22px] text-[11px]">
            <span className="min-w-0 truncate text-dim">{agentPlace(record.projectPath, spaces, windows)}</span>
            <span className="text-dim">·</span>
            <span className={`shrink-0 tabular-nums ${STATE_STYLE[state].text}`}>{stateLabel(state, runtime, now)}</span>
          </div>
        </div>
      ) : (
        <span className="section-label truncate">{record.title}</span>
      )}

      {body.kind === 'summary' && <p className="text-sm leading-snug text-fg select-text">{body.text}</p>}
      {body.kind === 'message' && !expanded && (
        <div className="flex flex-col gap-1">
          <span className="section-label">Último mensaje</span>
          <p className="text-[12px] leading-relaxed text-muted select-text">{body.preview}</p>
        </div>
      )}
      {body.kind === 'status' && <p className="text-[12px] text-dim">{body.text}</p>}

      <div className="flex items-center gap-2">
        {full && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="rounded px-1 py-0.5 text-[11px] text-accent hover:bg-hover"
          >
            {body.kind === 'summary'
              ? expanded
                ? 'Ocultar mensaje completo'
                : 'Ver mensaje completo'
              : expanded
                ? 'Ver menos'
                : 'Ver más'}
          </button>
        )}
        <span className="ml-auto flex items-center gap-1">
          {variant === 'full' && onOpen && (
            <button
              type="button"
              onClick={onOpen}
              className="rounded px-2 py-1 text-[11px] text-muted hover:bg-hover hover:text-fg"
            >
              Abrir
            </button>
          )}
          <VoiceButton agentId={agentId} agentTitle={record.title} label="Contestar" />
        </span>
      </div>

      {expanded && full && (
        <div className="min-h-0 overflow-y-auto rounded border border-line bg-bg p-2 text-[12px] leading-relaxed whitespace-pre-wrap text-muted select-text">
          {full}
        </div>
      )}
    </>
  )
}
