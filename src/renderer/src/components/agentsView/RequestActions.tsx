import type { VisibleState } from '@renderer/lib/agentState'

/**
 * Hueco del minimodal para lo que pide un agente que te necesita (permiso, pregunta o plan) con sus
 * botones (Permitir / Denegar, opciones, Aprobar…). Aún sin implementar: llega con el paso de las
 * peticiones, que sabrá qué pide cada agente. Por ahora no pinta nada.
 */
export function RequestActions({ agentId: _agentId, state: _state }: { agentId: string; state: VisibleState }): null {
  return null
}
