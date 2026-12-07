// La dirección de otra máquina tal como la escribe el usuario en «Conectar una máquina»:
// - nombre de Tailscale (MagicDNS): `torre` o `torre.tail1234.ts.net` (se admite el punto final);
// - IPv4: `100.101.102.103`;
// - cualquiera de las dos con puerto: `torre:47100`, `100.101.102.103:47100`;
// - IPv6: `fd7a:115c:a1e0::1`, y con puerto entre corchetes: `[fd7a:115c:a1e0::1]:47100`.
// Sin puerto, el de siempre (47100). Lo que sobra al pegar una URL (`tcp://`, `http://`, una `/` final) se quita.
//
// Las IPs tienen que ser de Tailscale (100.64.0.0/10, fd7a:115c:a1e0::/48) o loopback (pruebas): el anfitrión solo
// escucha en las suyas, así que una IP de la LAN o pública nunca llegaría. Un nombre no se comprueba aquí (habría
// que resolverlo): si no existe, lo dirá la conexión.
//
// Solo texto: sin red y sin Electron.

import { isIP } from 'node:net'
import { DEFAULT_LISTEN_PORT } from '@shared/types'
import { isLoopback, isTailscaleAddress, normalizeIp } from '../host/tailscale'

/** Puerto si no se escribe ninguno (el de la escucha por defecto del anfitrión). */
export const DEFAULT_MACHINE_PORT = DEFAULT_LISTEN_PORT

/** Más largo no puede ser una dirección (un nombre DNS mide como mucho 253). */
const MAX_INPUT_LENGTH = 300
const MAX_NAME_LENGTH = 253
const NAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export const ADDRESS_EMPTY_MESSAGE = 'Escribe la dirección o elige un equipo de la lista.'
export const ADDRESS_SPACES_MESSAGE = 'La dirección no puede llevar espacios.'
export const ADDRESS_PORT_MESSAGE = 'El puerto tiene que ser un número del 1 al 65535.'
export const ADDRESS_IPV6_PORT_MESSAGE = 'Una IPv6 con puerto va entre corchetes, así: [fd7a:115c:a1e0::1]:47100.'

export function addressInvalidMessage(input: string): string {
  return (
    `«${input}» no es una dirección válida. Escribe el nombre de la máquina en Tailscale (torre o ` +
    'torre.tail1234.ts.net) o su IP de Tailscale (100.x.y.z).'
  )
}

export function addressBadIpMessage(input: string): string {
  return `«${input}» no es una IP válida.`
}

export function addressNotTailscaleMessage(ip: string): string {
  return (
    `${ip} no es una IP de Tailscale, y la otra máquina solo acepta conexiones por Tailscale. Usa su IP de ` +
    'Tailscale (100.x.y.z) o su nombre en tu red de Tailscale.'
  )
}

export type MachineAddressKind = 'name' | 'ipv4' | 'ipv6'

export interface MachineAddress {
  /** Para conectar: el nombre en minúsculas y sin punto final, o la IP (la IPv6, sin corchetes). */
  host: string
  port: number
  kind: MachineAddressKind
  /** Para mostrar: sin el puerto si es el de siempre; la IPv6 con puerto, entre corchetes. */
  display: string
}

export type MachineAddressResult = { ok: true; address: MachineAddress } | { ok: false; error: string }

/** Cómo se enseña una dirección guardada: `torre.tail1234.ts.net`, `100.64.0.7:47200`, `[fd7a::1]:47200`. */
export function formatMachineAddress(host: string, port: number): string {
  const v6 = isIP(host) === 6
  if (port === DEFAULT_MACHINE_PORT) return host
  return v6 ? `[${host}]:${port}` : `${host}:${port}`
}

/** Interpreta lo que escribe el usuario. Nunca lanza. */
export function parseMachineAddress(input: string): MachineAddressResult {
  let text = typeof input === 'string' ? input.trim() : ''
  if (text === '') return fail(ADDRESS_EMPTY_MESSAGE)
  if (text.length > MAX_INPUT_LENGTH) return fail(addressInvalidMessage(`${text.slice(0, 40)}…`))
  // Lo que sobra al pegar una URL: el esquema y lo que va desde la primera `/`.
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
  const slash = text.search(/[/?#]/)
  if (slash >= 0) text = text.slice(0, slash)
  if (text === '') return fail(addressInvalidMessage(input.trim()))
  if (/\s/.test(text)) return fail(ADDRESS_SPACES_MESSAGE)

  let hostText: string
  let portText: string | null = null
  if (text.startsWith('[')) {
    const match = /^\[([^\]]*)\](?::(.*))?$/.exec(text)
    if (!match) return fail(addressInvalidMessage(text))
    hostText = match[1]
    portText = match[2] ?? null
    if (isIP(hostText) === 0) return fail(addressBadIpMessage(hostText))
  } else {
    const colons = text.split(':').length - 1
    if (colons === 1) {
      const at = text.indexOf(':')
      hostText = text.slice(0, at)
      portText = text.slice(at + 1)
    } else if (colons > 1) {
      // Varios `:` sin corchetes: solo puede ser una IPv6 sin puerto.
      if (isIP(text) !== 6) return fail(ADDRESS_IPV6_PORT_MESSAGE)
      hostText = text
    } else {
      hostText = text
    }
  }

  let port = DEFAULT_MACHINE_PORT
  if (portText !== null) {
    if (!/^\d{1,5}$/.test(portText)) return fail(ADDRESS_PORT_MESSAGE)
    port = Number(portText)
    if (port < 1 || port > 65535) return fail(ADDRESS_PORT_MESSAGE)
  }
  if (hostText === '') return fail(addressInvalidMessage(text))

  if (isIP(hostText) !== 0) {
    const ip = normalizeIp(hostText)
    if (!ip) return fail(addressBadIpMessage(hostText))
    if (!isTailscaleAddress(ip.address) && !isLoopback(ip.address)) return fail(addressNotTailscaleMessage(ip.address))
    const kind: MachineAddressKind = ip.family === 4 ? 'ipv4' : 'ipv6'
    const host = ip.family === 6 ? ip.address.toLowerCase() : ip.address
    return ok({ host, port, kind, display: formatMachineAddress(host, port) })
  }
  // Solo números y puntos, pero no es una IPv4 (`300.1.2.3`, `100.64.1`): no se toma por un nombre.
  if (/^[\d.]+$/.test(hostText)) return fail(addressBadIpMessage(hostText))

  const name = hostText.toLowerCase().replace(/\.$/, '')
  if (name.length === 0 || name.length > MAX_NAME_LENGTH || !name.split('.').every((label) => NAME_LABEL.test(label))) {
    return fail(addressInvalidMessage(hostText))
  }
  return ok({ host: name, port, kind: 'name', display: formatMachineAddress(name, port) })
}

function ok(address: MachineAddress): MachineAddressResult {
  return { ok: true, address }
}

function fail(error: string): MachineAddressResult {
  return { ok: false, error }
}
