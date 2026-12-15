// Ámbitos de las conexiones con el anfitrión y el ámbito mínimo de cada canal y de cada evento.
//
// De más a menos permisos (cada uno incluye a los siguientes):
// - `local`: el visor de esta misma máquina (pipe local con el token local). Todo lo de `full` y lo que solo tiene
//   sentido en local: rutas elegidas en un diálogo nativo, parar el anfitrión, la escucha por Tailscale y los
//   códigos de emparejamiento. Por TCP nunca se llega a `local`.
// - `full`: un visor de escritorio (los dispositivos emparejados de escritorio). Todo lo de la interfaz.
// - `respond` y `view`: reservados para la web móvil (responder y mirar). Hoy ningún canal baja a ellos y ningún
//   dispositivo los tiene; al añadirla se reparten los canales aquí, uno a uno. Los eventos ya están repartidos.

import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import type { HostDispatchChannel, HostEventChannel, HostSendChannel } from '@shared/ipc'

export const HOST_SCOPES = ['local', 'full', 'respond', 'view'] as const
export type HostScope = (typeof HOST_SCOPES)[number]

const RANK: Record<HostScope, number> = { view: 0, respond: 1, full: 2, local: 3 }

/** ¿Una conexión con `scope` puede usar un canal que pide `required`? */
export function scopeAllows(scope: HostScope, required: HostScope): boolean {
  return RANK[scope] >= RANK[required]
}

/** El más exigente de los dos. */
export function strictestScope(a: HostScope, b: HostScope): HostScope {
  return RANK[a] >= RANK[b] ? a : b
}

function every<K extends string>(channels: Record<string, K>, scope: HostScope): Record<K, HostScope> {
  return Object.fromEntries(Object.values(channels).map((c) => [c, scope])) as Record<K, HostScope>
}

/**
 * Ámbito mínimo de cada canal con respuesta. Hoy lo del renderer pide `full` y lo de `HOST_LOCAL_INVOKE`,
 * `local`: un canal nuevo hereda el de su constante. Con la web móvil esta tabla se escribirá canal a canal,
 * para que uno sin clasificar no compile.
 * Los ajustes por nivel y la cascada (`config:level-*`, `cascade:*`, `agent-defaults:*-level`) piden `full`, como
 * `config:*`: leen y escriben la configuración de los repos, de los spaces y del equipo, también desde otra máquina
 * emparejada de escritorio (los ajustes del equipo viven en su anfitrión). Lo comprueba `dispatch.test.ts`.
 */
export const INVOKE_SCOPES: Record<HostDispatchChannel, HostScope> = {
  ...every(HOST_INVOKE, 'full'),
  ...every(HOST_LOCAL_INVOKE, 'local')
}

/** Ámbito mínimo de cada canal sin respuesta. */
export const SEND_SCOPES: Record<HostSendChannel, HostScope> = every(HOST_SEND, 'full')

/**
 * Ámbito mínimo para recibir cada evento (canal a canal: uno nuevo sin clasificar no compila). El criterio para la
 * web móvil: `view` ve el estado de los agentes y cuándo le necesitan (incluido lo que piden, para `respond`) y los
 * límites; lo que puede llevar datos de la máquina o de las cuentas (terminales, servidores, tareas de instalación
 * o de login, config de los repos, cuentas, dispositivos) pide `full`; la escucha y los códigos, `local`.
 * Las terminales, además, solo llegan a quien se suscribe, con el ámbito más exigente entre este y el de su buffer.
 */
export const EVENT_SCOPES: Record<HostEventChannel, HostScope> = {
  [HOST_EVENT.agentData]: 'full',
  // Como su salida: solo a quien sigue esa terminal.
  [HOST_EVENT.agentSize]: 'full',
  [HOST_EVENT.agentUpdate]: 'view',
  // El resumen del turno: estado, lo que pediste y lo que hizo (rutas y comandos, como `runtime.request`).
  [HOST_EVENT.agentTurn]: 'view',
  [HOST_EVENT.agentAlert]: 'view',
  [HOST_EVENT.rateLimits]: 'view',
  [HOST_EVENT.procData]: 'full',
  [HOST_EVENT.procSize]: 'full',
  [HOST_EVENT.serverUpdate]: 'full',
  [HOST_EVENT.serverRemoved]: 'full',
  [HOST_EVENT.setupUpdate]: 'full',
  // Archivos de configuración de cualquier nivel (repo, space o equipo).
  [HOST_EVENT.configChanged]: 'full',
  [HOST_EVENT.accountsChanged]: 'full',
  [HOST_EVENT.listenChanged]: 'local',
  [HOST_EVENT.pairChanged]: 'local',
  [HOST_EVENT.devicesChanged]: 'full',
  // El nombre de este equipo solo lo usan sus visores locales (las remotas le ponen el suyo).
  [HOST_EVENT.machineRenamed]: 'local',
  // El icono, en cambio, lo enseñan todos los visores (salvo los que le pusieron uno suyo), como el del `welcome`, que
  // va a cualquier ámbito: solo es un id del catálogo.
  [HOST_EVENT.machineIconChanged]: 'view',
  // GitHub de esta máquina (cuenta y código del inicio de sesión): como las cuentas de Claude.
  [HOST_EVENT.githubChanged]: 'full',
  [HOST_EVENT.githubDevice]: 'full',
  // Código del inicio de sesión de una cuenta (Grok): como las cuentas.
  [HOST_EVENT.accountDevice]: 'full',
  // Salud de la máquina (CPU, GPU, discos, red): datos de la máquina, como sus cuentas y servidores.
  [HOST_EVENT.machineHealth]: 'full',
  // Disponibilidad (energía, arranques, esperas): igual que la salud.
  [HOST_EVENT.machineAvailability]: 'full',
  // El micro de esta máquina: su estado y lo dictado solo van al visor local (nunca a otra máquina).
  [HOST_EVENT.dictationState]: 'local',
  [HOST_EVENT.dictationTranscript]: 'local',
  // Copia en GitHub de los repos (rutas, ramas y archivos excluidos): como la config de los repos.
  [HOST_EVENT.backupChanged]: 'full',
  // Cambios en los docs (rutas de las notas): como la config de los repos.
  [HOST_EVENT.docsChanged]: 'full',
  // Assist: lo que propone y hace con los agentes de todas las máquinas, y sus permisos: como la config.
  [HOST_EVENT.assistChanged]: 'full',
  [HOST_EVENT.assistSeen]: 'full'
}

/** Ámbito de un evento; uno desconocido, el más exigente. */
export function eventScope(channel: string): HostScope {
  return Object.hasOwn(EVENT_SCOPES, channel) ? EVENT_SCOPES[channel as HostEventChannel] : 'local'
}
