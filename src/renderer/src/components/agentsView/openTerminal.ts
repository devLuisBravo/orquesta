import { useStore } from '@renderer/state/store'
import { useAgentsViewStore } from '@renderer/state/agentsViewStore'
import { useFocusStore } from '@renderer/state/focusStore'
import { titleOf } from '../focus/focusActions'

/** Cierra el minimodal y lleva a la terminal del agente (doble clic en la tarjeta, «Abrir terminal»). */
export function openAgentTerminal(agentId: string): void {
  useAgentsViewStore.getState().close()
  useStore.getState().activateAgent(agentId)
}

/**
 * Cierra el minimodal y lleva a Foco con ese agente en la ficha. Si en Foco había un borrador para otro, Foco pide
 * confirmar antes de cambiar (el destinatario no cambia sin que lo digas).
 */
export function openAgentInFocus(agentId: string): void {
  useAgentsViewStore.getState().close()
  useStore.getState().setCenterMode('focus')
  const focus = useFocusStore.getState()
  if (focus.currentKey === agentId) return
  focus.guard(() => useFocusStore.getState().pin(agentId, 'picked'), titleOf(agentId), titleOf(focus.currentKey))
}
