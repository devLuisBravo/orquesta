import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '@renderer/state/store'
import { seenState } from '@renderer/lib/agentState'
import { findAgent } from '@renderer/lib/machines'
import { peekBody, placePeek, type PeekSide } from '@renderer/lib/peek'
import { VoiceButton } from './VoiceButton'
import { AgentGlyph } from './ui/AgentGlyph'
import { Button } from './ui/Button'

interface AgentPeekPanelProps {
  /** Clave del agente (`agentKey`). */
  agentId: string
  /** Elemento junto al que se coloca. */
  anchor: HTMLElement
  /** Lado preferido; si no cabe, el otro. */
  side: PeekSide
  panelRef: React.RefObject<HTMLDivElement | null>
  onPointerEnter: () => void
  onPointerLeave: () => void
  width?: number
  maxHeight?: number
}

/**
 * Vistazo al resumen de un agente en un panel flotante (chip «Resumen» de su tarjeta): el nombre, el
 * resumen (o último mensaje, o una línea según el estado), el mensaje completo y el 🎤 para contestarle sin
 * abrirlo. Montarlo solo mientras está abierto.
 */
export function AgentPeekPanel({
  agentId,
  anchor,
  side,
  panelRef,
  onPointerEnter,
  onPointerLeave,
  width = 360,
  maxHeight = 440
}: AgentPeekPanelProps): React.JSX.Element | null {
  const agent = useStore((s) => findAgent(s.agents, agentId))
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
      aria-label={`Resumen: ${agent.record.title}`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      className={`ui-glass fixed z-40 flex flex-col gap-2.5 overflow-hidden rounded-menu p-4 text-[13px] leading-[18px] text-fg ${
        position ? '' : 'invisible'
      }`}
      style={{ top: position?.top ?? 0, left: position?.left ?? 0, width, maxHeight }}
    >
      <PeekContent key={agentId} agentId={agentId} />
    </div>,
    document.body
  )
}

function PeekContent({ agentId }: { agentId: string }): React.JSX.Element | null {
  const agent = useStore((s) => findAgent(s.agents, agentId))
  const seenSince = useStore((s) => s.seenDone[agentId])
  const [expanded, setExpanded] = useState(false)
  if (!agent) return null

  const { record, runtime } = agent
  const state = seenState(runtime, seenSince)
  const body = peekBody(state, runtime)
  const full = body.kind === 'summary' ? body.fullMessage : body.kind === 'message' && body.long ? body.full : null

  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <AgentGlyph record={record} size="sm" />
        <span className="truncate text-base font-semibold">{record.title}</span>
      </span>

      {body.kind === 'summary' && !(expanded && full && body.includesSummary) && (
        <p className="text-base text-fg select-text">{body.text}</p>
      )}
      {body.kind === 'message' && !expanded && (
        <div className="flex flex-col gap-1">
          <span className="text-[12px] font-semibold text-muted">Último mensaje</span>
          <p className="leading-relaxed text-muted select-text">{body.preview}</p>
        </div>
      )}
      {body.kind === 'status' && <p className="text-muted">{body.text}</p>}

      <div className="flex items-center gap-2">
        {full && (
          <Button variant="link" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {body.kind === 'summary'
              ? expanded
                ? 'Ocultar mensaje completo'
                : 'Ver mensaje completo'
              : expanded
                ? 'Ver menos'
                : 'Ver más'}
          </Button>
        )}
        <span className="ml-auto flex items-center gap-1">
          <VoiceButton agentId={agentId} agentTitle={record.title} label="Contestar" />
        </span>
      </div>

      {expanded && full && (
        <div className="min-h-0 overflow-y-auto rounded-[12px] bg-fill-soft px-3 py-2.5 leading-relaxed whitespace-pre-wrap text-muted select-text">
          {full}
        </div>
      )}
    </>
  )
}
