// Quién hizo la petición que se está atendiendo (`hostServer.ts` la envuelve al llamar a `dispatch`): un dispositivo
// emparejado por TCP o el visor de esta máquina por el pipe local. Solo para anotarlo (el perfil de energía en
// `logs/audit.log`), nunca para decidir permisos: eso lo hace el ámbito de la conexión.

import { AsyncLocalStorage } from 'node:async_hooks'

export interface RequestOrigin {
  /** El dispositivo emparejado; null, el visor de esta máquina. */
  deviceId: string | null
}

const storage = new AsyncLocalStorage<RequestOrigin>()

/** Ejecuta `run` (y todo lo que espere) como una petición de `origin`. */
export function withRequestOrigin<T>(origin: RequestOrigin, run: () => T): T {
  return storage.run(origin, run)
}

/** Quién pidió lo que se está atendiendo; null fuera de una petición (un temporizador, el arranque). */
export function requestOrigin(): RequestOrigin | null {
  return storage.getStore() ?? null
}
