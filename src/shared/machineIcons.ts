// Icono de cada máquina: el catálogo (`MACHINE_ICONS`, en `types.ts`), el de por defecto según el tipo detectado
// (`machineKind.ts` del anfitrión) y cuál se enseña. Puro (sin Node ni DOM): lo usan el anfitrión, el visor y el
// renderer.
//
// - El dueño de una máquina lo elige en ella («Este equipo»): `icon` de su `host.json`, que va en su `welcome` y en
//   `machine:icon-changed`. Sin elegir, el de su tipo.
// - Otro visor puede ponerle uno suyo a una remota (`icon` de su `machines.json`), como con el nombre: manda sobre el
//   de la máquina; null vuelve al de ella.
// - Un id que no está en el catálogo (de una versión más nueva, o un archivo tocado a mano) cuenta como «ninguno».

import { MACHINE_ICONS } from './types'
import type { MachineIconChoice, MachineIconId, MachineKind } from './types'

export { MACHINE_ICONS }
export type { MachineIconChoice, MachineIconId }

const ICON_IDS: ReadonlySet<string> = new Set(MACHINE_ICONS)

/** Al guardar un icono que no es del catálogo (`host.json`, `machines.json`). */
export const MACHINE_ICON_INVALID_MESSAGE = 'Ese icono no existe.'

/** Icono de cada tipo de máquina. */
export const MACHINE_KIND_ICON: Readonly<Record<MachineKind, MachineIconId>> = {
  laptop: 'laptop',
  desktop: 'desktop',
  server: 'server'
}

export function isMachineIconId(value: unknown): value is MachineIconId {
  return typeof value === 'string' && ICON_IDS.has(value)
}

/** El icono tal como venga (de un archivo o del protocolo): uno del catálogo, o null si falta o no se conoce. */
export function parseMachineIcon(value: unknown): MachineIconId | null {
  return isMachineIconId(value) ? value : null
}

/**
 * El de por defecto según el tipo detectado; sin tipo conocido, el de sobremesa (como hasta ahora). También con un tipo
 * que no está en `MachineKind` (el anfitrión de otra máquina puede ser de una versión más nueva).
 */
export function defaultMachineIcon(kind: MachineKind | null): MachineIconId {
  return kind !== null && Object.hasOwn(MACHINE_KIND_ICON, kind) ? MACHINE_KIND_ICON[kind] : 'desktop'
}

/** El que se enseña: el elegido si es del catálogo; si no, el de su tipo. */
export function resolveMachineIcon(chosen: MachineIconId | null | undefined, kind: MachineKind | null): MachineIconId {
  return isMachineIconId(chosen) ? chosen : defaultMachineIcon(kind)
}

/**
 * El payload de `machine:icon-changed` (o la respuesta de `machine:set-icon`); null si no tiene la forma. Un icono que
 * no está en el catálogo cuenta como «ninguno» (el de su tipo).
 */
export function parseMachineIconChoice(payload: unknown): MachineIconChoice | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null
  const { machineId, icon } = payload as { machineId?: unknown; icon?: unknown }
  if (typeof machineId !== 'string' || machineId === '') return null
  return { machineId, icon: parseMachineIcon(icon) }
}
