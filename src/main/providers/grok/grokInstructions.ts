// Modo orquestador en Grok. Las instrucciones por defecto de «Nuevos agentes» hablan de Claude (herramienta Agent, Opus y
// Sonnet); Grok delega con `spawn_subagent` y tiene otros modelos, así que lleva las suyas, más cortas. Unas
// instrucciones que el usuario haya escrito a mano se pasan tal cual: son suyas.

import { DEFAULT_ORCHESTRATOR_INSTRUCTIONS, type AgentDefaults } from '@shared/types'

/** Lo que va por `--rules` con el modo orquestador y las instrucciones por defecto. */
export const GROK_ORCHESTRATOR_INSTRUCTIONS = `Reparte el trabajo grande e independiente entre subagentes (spawn_subagent) y haz tú lo sencillo. Dale a cada uno un encargo completo y comprueba lo que entregue.`

/** `defaults` con las instrucciones de Grok si son las de Claude por defecto. */
export function grokAgentDefaults(defaults: AgentDefaults): AgentDefaults {
  if (defaults.instructions.trim() !== DEFAULT_ORCHESTRATOR_INSTRUCTIONS.trim()) return defaults
  return { ...defaults, instructions: GROK_ORCHESTRATOR_INSTRUCTIONS }
}
