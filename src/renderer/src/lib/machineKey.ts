/**
 * Claves compuestas de lo que es de una máquina: `machineId|id`. Dos máquinas pueden tener los mismos ids (o las
 * mismas rutas), así que en la interfaz todo se identifica por su máquina y su id. Sin dependencias: lo importan
 * `agentState`, `pending`, `machines`… Funciones puras.
 */

export const MACHINE_KEY_SEPARATOR = '|'

/** Clave de algo de una máquina: `machineId|id`. El `machineId` (un UUID) nunca lleva `|`; el id puede. */
export function machineKey(machineId: string, id: string): string {
  return `${machineId}${MACHINE_KEY_SEPARATOR}${id}`
}

/** La máquina y el id de una clave compuesta; null si no lo es. */
export function parseMachineKey(key: string): { machineId: string; id: string } | null {
  const at = key.indexOf(MACHINE_KEY_SEPARATOR)
  if (at <= 0) return null
  return { machineId: key.slice(0, at), id: key.slice(at + 1) }
}

export function agentKey(agent: { machineId: string; record: { id: string } }): string {
  return machineKey(agent.machineId, agent.record.id)
}

export function recordKey(record: { machineId: string; id: string }): string {
  return machineKey(record.machineId, record.id)
}

export function serverKey(server: { machineId: string; config: { id: string } }): string {
  return machineKey(server.machineId, server.config.id)
}

export function spaceKey(space: { machineId: string; id: string }): string {
  return machineKey(space.machineId, space.id)
}

/** El agente de esa clave (de cualquier máquina). */
export function findAgent<T extends { machineId: string; record: { id: string } }>(
  agents: readonly T[],
  key: string
): T | undefined {
  return agents.find((a) => agentKey(a) === key)
}
