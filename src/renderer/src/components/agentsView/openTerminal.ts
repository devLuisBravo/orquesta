import { useStore } from '@renderer/state/store'
import { useAgentsViewStore } from '@renderer/state/agentsViewStore'

/** Cierra el minimodal y lleva a la terminal del agente (doble clic en la tarjeta, «Abrir terminal ↗»). */
export function openAgentTerminal(agentId: string): void {
  useAgentsViewStore.getState().close()
  useStore.getState().activateAgent(agentId)
}
