// Ámbitos de las conexiones con el anfitrión y el ámbito mínimo de cada canal.
//
// De más a menos permisos (cada uno incluye a los siguientes):
// - `local`: el visor de esta misma máquina. Todo lo de `full` y lo que solo tiene sentido en local: rutas
//   elegidas en un diálogo nativo y parar el anfitrión (más adelante, emparejar y escuchar).
// - `full`: un visor de escritorio. Todo lo de la interfaz.
// - `respond` y `view`: reservados para la web móvil (responder y mirar). Hoy ningún canal baja a ellos; al
//   añadirla se reparten aquí, canal a canal.

import { HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import type { HostDispatchChannel, HostSendChannel } from '@shared/ipc'

export const HOST_SCOPES = ['local', 'full', 'respond', 'view'] as const
export type HostScope = (typeof HOST_SCOPES)[number]

const RANK: Record<HostScope, number> = { view: 0, respond: 1, full: 2, local: 3 }

/** ¿Una conexión con `scope` puede usar un canal que pide `required`? */
export function scopeAllows(scope: HostScope, required: HostScope): boolean {
  return RANK[scope] >= RANK[required]
}

function every<K extends string>(channels: Record<string, K>, scope: HostScope): Record<K, HostScope> {
  return Object.fromEntries(Object.values(channels).map((c) => [c, scope])) as Record<K, HostScope>
}

/**
 * Ámbito mínimo de cada canal con respuesta. Hoy lo del renderer pide `full` y lo de `HOST_LOCAL_INVOKE`,
 * `local`: un canal nuevo hereda el de su constante. Con la web móvil esta tabla se escribirá canal a canal,
 * para que uno sin clasificar no compile.
 */
export const INVOKE_SCOPES: Record<HostDispatchChannel, HostScope> = {
  ...every(HOST_INVOKE, 'full'),
  ...every(HOST_LOCAL_INVOKE, 'local')
}

/** Ámbito mínimo de cada canal sin respuesta. */
export const SEND_SCOPES: Record<HostSendChannel, HostScope> = every(HOST_SEND, 'full')
