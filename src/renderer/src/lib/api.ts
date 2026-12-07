import type { MachineApi, OrquestaApi } from '@shared/ipc'
import { parseMachineKey } from './machineKey'

/**
 * Única vía al proceso principal. Se lee de forma perezosa para que, si el preload no cargó,
 * el fallo se vea como un error de la interfaz y no rompa la importación del módulo.
 * Lo del visor (`app`, `clipboard`, `updates`…) va aquí; lo de una máquina, por `machineApi`.
 */
export function getApi(): OrquestaApi {
  const api = (window as Partial<Window>).orquesta
  if (!api) throw new Error('No se pudo conectar con el proceso principal (falta el preload).')
  return api
}

const machineApis = new Map<string, MachineApi>()

/** El anfitrión de una máquina (la de esta ventana también va por aquí). Se arma una vez por máquina. */
export function machineApi(machineId: string): MachineApi {
  let api = machineApis.get(machineId)
  if (!api) {
    api = getApi().machine(machineId)
    machineApis.set(machineId, api)
  }
  return api
}

/** El anfitrión de la máquina de una clave (`machineId|id`, ver `machineKey`) y el id en esa máquina. */
export function apiFor(key: string): { api: MachineApi; machineId: string; id: string } {
  const parts = parseMachineKey(key)
  if (!parts) throw new Error(`Falta la máquina en «${key}».`)
  return { api: machineApi(parts.machineId), ...parts }
}

/** `machineId` de la máquina de esta ventana ('' si el preload no lo sabe). */
export function localMachineId(): string {
  try {
    return getApi().localMachineId
  } catch {
    return ''
  }
}

/** Mensaje legible de cualquier error lanzado por el preload. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}
