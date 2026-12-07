import { useHoverPeek } from '@renderer/lib/useHoverPeek'
import { AgentPeekPanel } from './AgentPeekPanel'

interface SummaryPopoverProps {
  /** Clave del agente (`agentKey`). */
  agentId: string
  summary: string
}

/**
 * Chip «Resumen» de la tarjeta de un agente terminado. Al pasar el ratón (o con clic, para teclado y
 * táctil) abre al lado de la tarjeta el resumen en grande, el mensaje completo y el 🎤 para contestar.
 */
export function SummaryPopover({ agentId, summary }: SummaryPopoverProps): React.JSX.Element {
  const peek = useHoverPeek<string>()
  const open = peek.open

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open !== null}
        onMouseEnter={(e) => peek.hoverIn(agentId, e.currentTarget)}
        onMouseLeave={peek.hoverOut}
        onClick={(e) => {
          if (open?.pinned) peek.hide()
          else peek.show(agentId, e.currentTarget, true)
        }}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left hover:text-fg"
      >
        <span className="shrink-0 rounded bg-status-done/15 px-1.5 py-px text-[10px] font-medium text-status-done">
          Resumen
        </span>
        <span className="truncate text-muted">{summary}</span>
      </button>
      {open && (
        <AgentPeekPanel
          agentId={agentId}
          // Junto a la tarjeta (a su izquierda: el panel derecho está pegado al borde de la ventana).
          anchor={(open.trigger.closest('[data-agent-card]') as HTMLElement | null) ?? open.trigger}
          side="left"
          panelRef={peek.panelRef}
          onPointerEnter={peek.cancelClose}
          onPointerLeave={peek.hoverOut}
          width={380}
        />
      )}
    </>
  )
}
