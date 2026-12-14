import type { FocusSubject } from '@renderer/lib/focus'

/**
 * Línea de tiempo del turno en «Más». Se pide bajo demanda al anfitrión (`agent:turn-timeline`) cuando esté
 * disponible; mientras tanto, nada.
 */
export function TurnTimelineList(_props: { subject: FocusSubject }): React.JSX.Element | null {
  return null
}
