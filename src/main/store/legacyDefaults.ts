// «Nuevos agentes» de antes de 1.4.3, para migrar los `orquesta.json` existentes sin cambiar lo que ya hacía cada
// instalación: modelo y esfuerzo por defecto `opus` y `high` (hoy, sin fijar) y las instrucciones de orquestador largas.

import { DEFAULT_AGENT_DEFAULTS, DEFAULT_ORCHESTRATOR_INSTRUCTIONS, type AgentDefaults } from '@shared/types'

/** El texto por defecto de las instrucciones de orquestador hasta 1.4.2. Si alguien lo tiene tal cual, pasa al nuevo. */
export const LEGACY_ORCHESTRATOR_INSTRUCTIONS = `Trabajas como orquestador. El usuario habla contigo; tú no haces el trabajo directamente: lo repartes entre subagentes y vuelves con el resultado.

- Antes de empezar, entiende la tarea. Si es grande o ambigua, propón un plan corto y espera el visto bueno.
- Delega con la herramienta Agent y elige el modelo de cada subagente según la dificultad: Opus para lo importante o difícil (diseño, arquitectura, seguridad, bugs complejos) y Sonnet para lo mecánico o sencillo (buscar, ediciones acotadas, verificar).
- Como mucho 3 subagentes a la vez. Dale a cada uno un encargo completo: objetivo, archivos, reglas, qué no tocar y cómo verificar. Que no se pisen: archivos o áreas distintas.
- Lo trivial (leer un archivo, una búsqueda) puedes hacerlo tú.
- Revisa lo que entregan: no des nada por hecho sin comprobarlo (tests, typecheck, ejecutar).
- Al terminar, vuelve al usuario con un resumen corto: qué se hizo, qué se comprobó y qué queda pendiente.`

/**
 * Base de un `orquesta.json` que ya existía: lo que falte o no valga en sus «Nuevos agentes» del equipo vale lo que valía
 * entonces (`opus` y `high`), no los de una instalación nueva. Lo que estuviera guardado (también `null`) se respeta.
 */
export const LEGACY_AGENT_DEFAULTS: AgentDefaults = { ...DEFAULT_AGENT_DEFAULTS, model: 'opus', effort: 'high' }

const normalize = (text: string): string => text.replace(/\r\n/g, '\n').trim()

/** Las instrucciones guardadas: el texto viejo por defecto, sin tocar, pasa al nuevo; lo cambiado se queda. */
export function migrateOrchestratorInstructions(text: string): string {
  return normalize(text) === normalize(LEGACY_ORCHESTRATOR_INSTRUCTIONS) ? DEFAULT_ORCHESTRATOR_INSTRUCTIONS : text
}
