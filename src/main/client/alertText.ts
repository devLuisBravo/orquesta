// Avisos de los agentes de todas las máquinas en las notificaciones del sistema: cuáles se notifican y con qué texto.
// Los de cualquier máquina conectada; los de una desconectada (o que ya no está en la lista), nunca. Si no es la de
// esta ventana, el texto dice de qué máquina es.
//
// No usa Electron.

import type { AgentAlertKind, AgentInfo, MachineInfo } from '@shared/types'

const TITLES: Record<AgentAlertKind, (title: string) => string> = {
  attention: (t) => `«${t}» te necesita`,
  done: (t) => `«${t}» ha terminado`,
  error: (t) => `«${t}» ha fallado`
}

/** Último trozo de una ruta de cualquier sistema (la del agente es de su máquina, que puede ser otra). */
function lastSegment(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

/** Título y cuerpo: «Agente 1» te necesita · «repo · rama» (y «· en vps» si es de otra máquina). */
export function notificationText(
  info: AgentInfo,
  kind: AgentAlertKind,
  machineName: string | null = null
): { title: string; body: string } {
  const project = lastSegment(info.record.projectPath) || info.record.projectPath
  const branch = info.record.branch ? ` · ${info.record.branch}` : ''
  const machine = machineName ? ` · en ${machineName}` : ''
  return { title: TITLES[kind](info.record.title), body: `${project}${branch}${machine}` }
}

/**
 * ¿Se notifica un aviso de esa máquina? Solo si está en la lista y conectada. Devuelve el nombre que va en el texto
 * (null para la de esta ventana) o null si no se notifica.
 */
export function alertMachine(machines: readonly MachineInfo[], machineId: string): { name: string | null } | null {
  const machine = machines.find((m) => m.machineId === machineId)
  if (!machine || machine.status !== 'online') return null
  return { name: machine.isLocal ? null : machine.name }
}
