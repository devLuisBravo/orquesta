import { describe, expect, it } from 'vitest'
import {
  ADDRESS_EMPTY_MESSAGE,
  ADDRESS_IPV6_PORT_MESSAGE,
  ADDRESS_PORT_MESSAGE,
  ADDRESS_SPACES_MESSAGE,
  addressBadIpMessage,
  addressInvalidMessage,
  addressNotTailscaleMessage,
  DEFAULT_MACHINE_PORT,
  formatMachineAddress,
  parseMachineAddress
} from './machineAddress'
import type { MachineAddress } from './machineAddress'

function parsed(input: string): MachineAddress {
  const result = parseMachineAddress(input)
  if (!result.ok) throw new Error(result.error)
  return result.address
}

function error(input: string): string {
  const result = parseMachineAddress(input)
  if (result.ok) throw new Error(`Se aceptó «${input}»`)
  return result.error
}

describe('parseMachineAddress', () => {
  it('nombres de Tailscale (MagicDNS): en minúsculas, sin punto final y con el puerto de siempre', () => {
    expect(DEFAULT_MACHINE_PORT).toBe(47100)
    expect(parsed('torre')).toEqual({ host: 'torre', port: 47100, kind: 'name', display: 'torre' })
    expect(parsed('  Torre.Tail1234.TS.net.  ')).toEqual({
      host: 'torre.tail1234.ts.net',
      port: 47100,
      kind: 'name',
      display: 'torre.tail1234.ts.net'
    })
    expect(parsed('mi-vps-2.tail1234.ts.net:47200')).toEqual({
      host: 'mi-vps-2.tail1234.ts.net',
      port: 47200,
      kind: 'name',
      display: 'mi-vps-2.tail1234.ts.net:47200'
    })
    // El puerto de siempre escrito a mano no se enseña.
    expect(parsed('torre:47100').display).toBe('torre')
  })

  it('IPv4 de Tailscale (y loopback), con o sin puerto', () => {
    expect(parsed('100.101.102.103')).toEqual({ host: '100.101.102.103', port: 47100, kind: 'ipv4', display: '100.101.102.103' })
    expect(parsed('100.64.0.1:8080')).toEqual({ host: '100.64.0.1', port: 8080, kind: 'ipv4', display: '100.64.0.1:8080' })
    expect(parsed('127.0.0.1:5000').host).toBe('127.0.0.1')
  })

  it('IPv6 de Tailscale: suelta sin puerto o entre corchetes con puerto', () => {
    expect(parsed('fd7a:115c:a1e0::1')).toEqual({ host: 'fd7a:115c:a1e0::1', port: 47100, kind: 'ipv6', display: 'fd7a:115c:a1e0::1' })
    expect(parsed('[FD7A:115C:A1E0::AB]:47200')).toEqual({
      host: 'fd7a:115c:a1e0::ab',
      port: 47200,
      kind: 'ipv6',
      display: '[fd7a:115c:a1e0::ab]:47200'
    })
    expect(parsed('[fd7a:115c:a1e0::1]')).toMatchObject({ port: 47100, display: 'fd7a:115c:a1e0::1' })
    expect(parsed('[::1]:9000')).toMatchObject({ host: '::1', port: 9000, display: '[::1]:9000' })
    // IPv4 mapeada: como IPv4.
    expect(parsed('[::ffff:100.64.0.9]:47100')).toMatchObject({ host: '100.64.0.9', kind: 'ipv4' })
  })

  it('quita lo que sobra al pegar una URL', () => {
    expect(parsed('tcp://torre.tail1234.ts.net:47200/')).toMatchObject({ host: 'torre.tail1234.ts.net', port: 47200 })
    expect(parsed('http://100.64.0.1/algo?x=1')).toMatchObject({ host: '100.64.0.1', port: 47100 })
  })

  it('errores en español: vacía, espacios, puerto, IP, nombre e IPv6 con puerto sin corchetes', () => {
    expect(error('')).toBe(ADDRESS_EMPTY_MESSAGE)
    expect(error('   ')).toBe(ADDRESS_EMPTY_MESSAGE)
    expect(error('torre tail')).toBe(ADDRESS_SPACES_MESSAGE)
    for (const input of ['torre:', 'torre:0', 'torre:65536', 'torre:http', 'torre:047100', '[fd7a:115c:a1e0::1]:']) {
      expect(error(input)).toBe(ADDRESS_PORT_MESSAGE)
    }
    expect(error('300.1.2.3')).toBe(addressBadIpMessage('300.1.2.3'))
    expect(error('100.64.1')).toBe(addressBadIpMessage('100.64.1'))
    expect(error('[fd7a::zz]:47100')).toBe(addressBadIpMessage('fd7a::zz'))
    for (const input of ['-torre', 'torre-', 'to_rre', 'máquina', 'a..b', 'ana@torre', `${'a'.repeat(64)}.ts.net`]) {
      expect(error(input)).toBe(addressInvalidMessage(input))
    }
    expect(error('fd7a:115c:a1e0::1:99999')).toBe(ADDRESS_IPV6_PORT_MESSAGE)
    expect(error('x'.repeat(400))).toMatch(/no es una dirección válida/)
  })

  it('una IP que no es de Tailscale nunca llegaría: error que lo explica', () => {
    for (const ip of ['192.168.1.20', '10.0.0.5', '8.8.8.8', '0.0.0.0', '2001:db8::1']) {
      expect(error(ip)).toBe(addressNotTailscaleMessage(ip))
    }
    expect(error('192.168.1.20:47100')).toBe(addressNotTailscaleMessage('192.168.1.20'))
    expect(addressNotTailscaleMessage('192.168.1.20')).toContain('solo acepta conexiones por Tailscale')
  })

  it('nunca lanza, tampoco con algo que no es texto', () => {
    expect(parseMachineAddress(undefined as unknown as string)).toEqual({ ok: false, error: ADDRESS_EMPTY_MESSAGE })
  })
})

describe('formatMachineAddress', () => {
  it('sin el puerto de siempre; IPv6 con puerto, entre corchetes', () => {
    expect(formatMachineAddress('torre.tail1234.ts.net', 47100)).toBe('torre.tail1234.ts.net')
    expect(formatMachineAddress('100.64.0.1', 47200)).toBe('100.64.0.1:47200')
    expect(formatMachineAddress('fd7a:115c:a1e0::1', 47100)).toBe('fd7a:115c:a1e0::1')
    expect(formatMachineAddress('fd7a:115c:a1e0::1', 47200)).toBe('[fd7a:115c:a1e0::1]:47200')
  })
})
