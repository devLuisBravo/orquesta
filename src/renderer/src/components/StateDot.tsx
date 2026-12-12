import { DORMANT_STYLE, STATE_STYLE, type VisibleState } from '@renderer/lib/agentState'

/**
 * Punto del estado de un agente (vocabulario único de `STATE_STYLE`): relleno, o aro en «Esperando» (azul) y en
 * «Cerrado» (gris). Decorativo: la palabra o el tooltip dicen el estado.
 */
export function StateDot({ state, className = '' }: { state: VisibleState; className?: string }): React.JSX.Element {
  return <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${STATE_STYLE[state].dot} ${className}`} />
}

/** Aro gris de un agente dormido (se puede reanudar). */
export function DormantDot({ className = '' }: { className?: string }): React.JSX.Element {
  return <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${DORMANT_STYLE.dot} ${className}`} />
}
