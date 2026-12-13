// Abrir en el navegador de este visor el servidor de desarrollo de cualquier máquina (`server:view`).
//
// El anfitrión solo sabe su puerto (`server:open` da `{ port, url }` con `http://localhost:<puerto>`). Lo que hay que
// abrir lo decide el visor:
// - En su máquina, esa URL tal cual.
// - En otra, `http://<dirección>:<puerto>` con la dirección con la que este visor llega a ella por Tailscale (su
//   nombre de MagicDNS o su IP, la de `machines.json`, o la otra IP de Tailscale por la que conectó si la guardada la
//   bloquea este equipo: `RemoteMachine.reachableAddress`). Antes se comprueba que responde desde aquí: muchos
//   servidores de desarrollo (Vite, Next, Angular…) solo escuchan en el localhost de su máquina y desde fuera no se
//   ven. Si no responde, no se abre nada y la interfaz explica cómo arrancarlo para que escuche fuera
//   (`--host 0.0.0.0`).
//   Un túnel por la conexión del anfitrión queda para más adelante.
//
// No usa Electron.

import { connect } from 'node:net'
import { HOST_INVOKE } from '@shared/ipc'
import type { HostInvokeChannel, IpcResult } from '@shared/ipc'
import type { DevServerOpenTarget, ServerViewResult } from '@shared/types'

/** Lo que se espera a que el servidor de otra máquina acepte la conexión. */
export const SERVER_PROBE_TIMEOUT_MS = 2500

export const SERVER_NO_ADDRESS_MESSAGE = 'No se sabe la dirección de esa máquina: vuelve a conectarla.'
export const SERVER_BAD_TARGET_MESSAGE = 'El anfitrión no dio una dirección válida para ese servidor.'

/** `http://<dirección>:<puerto>`; una IPv6 va entre corchetes. */
export function remoteServerUrl(address: string, port: number): string {
  const host = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address
  return `http://${host}:${port}`
}

/** ¿Acepta conexiones `host:port` antes de `timeoutMs`? Nunca lanza. */
export function probeTcp(host: string, port: number, timeoutMs: number = SERVER_PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolveProbe) => {
    const socket = connect({ host: host.replace(/^\[|\]$/g, ''), port })
    let settled = false
    const done = (ok: boolean): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolveProbe(ok)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

export interface ServerViewDeps {
  /** El canal `server:open` del anfitrión de esa máquina (el router). Nunca lanza. */
  invoke(machineId: string, channel: HostInvokeChannel, args: readonly unknown[]): Promise<IpcResult<unknown>>
  /** ¿Es la máquina de esta ventana? */
  isLocal(machineId: string): boolean
  /** Dirección de otra máquina (nombre de Tailscale o IP, sin puerto); null si no se sabe. */
  address(machineId: string): string | null
  probe(host: string, port: number): Promise<boolean>
  /** Abre la URL en el navegador del sistema. */
  open(url: string): Promise<void>
}

function isTarget(value: unknown): value is DevServerOpenTarget {
  const v = value as DevServerOpenTarget | null
  return (
    typeof v === 'object' &&
    v !== null &&
    Number.isInteger(v.port) &&
    v.port >= 1 &&
    v.port <= 65535 &&
    typeof v.url === 'string'
  )
}

/** Abre el servidor `serverId` de esa máquina o dice por qué no se ve desde aquí. Lanza con el error del anfitrión. */
export async function viewServer(deps: ServerViewDeps, machineId: string, serverId: string): Promise<ServerViewResult> {
  const result = await deps.invoke(machineId, HOST_INVOKE.serverOpen, [serverId])
  if (!result.ok) throw new Error(result.error)
  if (!isTarget(result.value)) throw new Error(SERVER_BAD_TARGET_MESSAGE)
  const { port } = result.value

  if (deps.isLocal(machineId)) {
    // La URL la pone el anfitrión de esta máquina, pero solo se abre una local.
    const url = new URL(result.value.url)
    if (url.protocol !== 'http:' || url.hostname !== 'localhost') throw new Error(SERVER_BAD_TARGET_MESSAGE)
    await deps.open(result.value.url)
    return { kind: 'opened', url: result.value.url }
  }

  const address = deps.address(machineId)
  if (!address) throw new Error(SERVER_NO_ADDRESS_MESSAGE)
  const url = remoteServerUrl(address, port)
  if (!(await deps.probe(address, port))) return { kind: 'unreachable', url, port }
  await deps.open(url)
  return { kind: 'opened', url }
}
