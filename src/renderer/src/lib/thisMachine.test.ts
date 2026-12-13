import { describe, expect, it } from 'vitest'
import type { ListenInfo, PairedDevice, TailscaleResult, TailscaleStatus } from '@shared/types'
import {
  autostartHelp,
  deviceDetailText,
  deviceSeenText,
  hostPort,
  listenBlockedReason,
  listenStateText,
  magicDnsName,
  newestDevice,
  pairCodeGroups,
  pairCodeOutcome,
  pairCountdown,
  pairedText,
  parsePort,
  sortDevices,
  tailscaleLine,
  tailscaleReady
} from './thisMachine'

const status = (overrides: Partial<TailscaleStatus> = {}): TailscaleStatus => ({
  backendState: 'Running',
  self: {
    hostName: 'torre',
    dnsName: 'torre.tail1234.ts.net',
    tailscaleIPs: ['fd7a:115c:a1e0::1', '100.64.0.5'],
    os: 'windows',
    online: true
  },
  peers: [],
  magicDnsSuffix: 'tail1234.ts.net',
  tailnetName: 'ana@example.com',
  ...overrides
})
const running: TailscaleResult = { kind: 'running', status: status() }
const listen = (enabled: boolean): ListenInfo => ({
  config: { enabled, port: 47100 },
  state: enabled ? { kind: 'listening', addresses: ['100.64.0.5'], port: 47100 } : { kind: 'off' }
})

describe('tailscaleLine', () => {
  it('en marcha: la IPv4 y el nombre MagicDNS (Ajustes) o solo el nombre (bienvenida)', () => {
    expect(tailscaleLine(running)).toEqual({
      tone: 'ok',
      text: 'Tailscale detectado · 100.64.0.5 · torre.tail1234.ts.net',
      action: null
    })
    expect(tailscaleLine(running, 'welcome').text).toBe('Conectado · torre.tail1234.ts.net')
    expect(tailscaleLine({ kind: 'running', status: status({ self: null }) }).text).toBe('Tailscale detectado')
  })
  it('lo que le falta, con qué ofrecer al lado', () => {
    expect(tailscaleLine({ kind: 'not-installed' })).toEqual({
      tone: 'warn',
      text: 'Tailscale no está instalado',
      action: 'download'
    })
    // En la bienvenida, sin instalar o sin sesión: para qué sirve (el botón dice qué hacer).
    expect(tailscaleLine({ kind: 'not-installed' }, 'welcome')).toMatchObject({
      text: 'Para usar tus agentes desde otro PC.',
      action: 'download'
    })
    expect(tailscaleLine({ kind: 'needs-login', machineAuth: false }, 'welcome')).toMatchObject({
      text: 'Para usar tus agentes desde otro PC.',
      action: 'login'
    })
    expect(tailscaleLine({ kind: 'needs-login', machineAuth: true }, 'welcome').text).toBe(
      'Falta aprobar este equipo en Tailscale.'
    )
    expect(tailscaleLine({ kind: 'needs-login', machineAuth: false })).toMatchObject({
      text: 'Tailscale no ha iniciado sesión',
      action: 'login'
    })
    expect(tailscaleLine({ kind: 'needs-login', machineAuth: true }).text).toBe('Falta aprobar este equipo en Tailscale')
    expect(tailscaleLine({ kind: 'stopped' }, 'welcome')).toMatchObject({ text: 'Tailscale está parado.', action: 'login' })
    expect(tailscaleLine({ kind: 'error', message: 'No se pudo consultar Tailscale: x' })).toEqual({
      tone: 'warn',
      text: 'No se pudo consultar Tailscale: x',
      action: 'retry'
    })
    expect(tailscaleLine(null)).toEqual({ tone: 'pending', text: 'Comprobando Tailscale…', action: null })
  })
  it('listo y nombre MagicDNS solo en marcha', () => {
    expect(tailscaleReady(running)).toBe(true)
    expect(tailscaleReady({ kind: 'stopped' })).toBe(false)
    expect(tailscaleReady(null)).toBe(false)
    expect(magicDnsName(running)).toBe('torre.tail1234.ts.net')
    expect(magicDnsName({ kind: 'not-installed' })).toBeNull()
  })
})

describe('listenBlockedReason', () => {
  it('apagada: solo se puede activar con Tailscale en marcha (y lo dice: es para conectar otro PC)', () => {
    expect(listenBlockedReason(running, listen(false))).toBeNull()
    expect(listenBlockedReason({ kind: 'not-installed' }, listen(false))).toBe(
      'Para conectar otro PC necesitas Tailscale: instálalo.'
    )
    expect(listenBlockedReason({ kind: 'needs-login', machineAuth: false }, listen(false))).toBe(
      'Para conectar otro PC necesitas Tailscale: inicia sesión.'
    )
    expect(listenBlockedReason({ kind: 'needs-login', machineAuth: true }, listen(false))).toMatch(/aprueba este equipo/)
    expect(listenBlockedReason({ kind: 'stopped' }, listen(false))).toMatch(/ponlo en marcha/)
    expect(listenBlockedReason({ kind: 'error', message: 'x' }, listen(false))).toMatch(/no responde/)
    expect(listenBlockedReason(null, listen(false))).toBe('Comprobando Tailscale…')
    expect(listenBlockedReason(running, null)).toBe('Comprobando…')
  })
  it('activada: siempre se puede apagar', () => {
    expect(listenBlockedReason({ kind: 'not-installed' }, listen(true))).toBeNull()
  })
})

describe('listenStateText', () => {
  it('escuchando: cada dirección con su puerto (IPv6 entre corchetes)', () => {
    expect(hostPort('100.64.0.5', 47100)).toBe('100.64.0.5:47100')
    expect(hostPort('fd7a:115c:a1e0::1', 47100)).toBe('[fd7a:115c:a1e0::1]:47100')
    expect(listenStateText({ kind: 'listening', addresses: ['100.64.0.5', 'fd7a::1'], port: 47101 })).toEqual({
      tone: 'ok',
      text: 'Escuchando en 100.64.0.5:47101 · [fd7a::1]:47101'
    })
  })
  it('apagada: nada; sin poder escuchar: el motivo', () => {
    expect(listenStateText({ kind: 'off' })).toBeNull()
    expect(listenStateText({ kind: 'no-tailscale' })?.text).toBe('No escucha: Tailscale no está instalado.')
    expect(listenStateText({ kind: 'needs-login', reason: 'login' })?.text).toBe(
      'No escucha: Tailscale no ha iniciado sesión.'
    )
    expect(listenStateText({ kind: 'needs-login', reason: 'stopped' })?.text).toMatch(/parado/)
    expect(listenStateText({ kind: 'needs-login', reason: 'machine-auth' })?.text).toMatch(/aprobar/)
    expect(listenStateText({ kind: 'error', message: 'El puerto 47100 ya está en uso en este equipo.' })).toEqual({
      tone: 'warn',
      text: 'No escucha: El puerto 47100 ya está en uso en este equipo.'
    })
  })
})

describe('parsePort', () => {
  it('enteros de 1 a 65535', () => {
    expect(parsePort('47100')).toBe(47100)
    expect(parsePort(' 1 ')).toBe(1)
    expect(parsePort('65535')).toBe(65535)
    for (const bad of ['', '0', '65536', '-1', '1.5', '47 100', 'abc', '123456']) expect(parsePort(bad)).toBeNull()
  })
})

describe('código para emparejar', () => {
  it('dos grupos de tres', () => {
    expect(pairCodeGroups('7KD-9QX')).toBe('7KD 9QX')
    expect(pairCodeGroups('7KD9QX')).toBe('7KD 9QX')
  })
  it('cuenta atrás m:ss hasta caducar', () => {
    const now = 1_000_000
    expect(pairCountdown(now + 5 * 60_000, now)).toEqual({ text: '5:00', expired: false })
    expect(pairCountdown(now + 4 * 60_000 + 59_001, now)).toEqual({ text: '5:00', expired: false })
    expect(pairCountdown(now + 299_000, now)).toEqual({ text: '4:59', expired: false })
    expect(pairCountdown(now + 9_500, now)).toEqual({ text: '0:10', expired: false })
    expect(pairCountdown(now + 1, now)).toEqual({ text: '0:01', expired: false })
    expect(pairCountdown(now, now)).toEqual({ text: '0:00', expired: true })
    expect(pairCountdown(now - 10_000, now)).toEqual({ text: '0:00', expired: true })
  })
  it('qué hace el diálogo con cada aviso del código', () => {
    const ev = (reason: Parameters<typeof pairCodeOutcome>[0]['reason']) =>
      pairCodeOutcome({ active: reason === 'created', expiresAt: null, reason })
    expect(ev('created')).toEqual({ kind: 'ignore' })
    expect(ev('used')).toEqual({ kind: 'paired' })
    expect(ev('expired')).toEqual({ kind: 'expired' })
    expect(ev('replaced')).toEqual({ kind: 'ended', message: 'Este código ya no vale: se generó otro.' })
    expect(ev('exhausted').kind).toBe('ended')
    expect(ev('user').kind).toBe('ended')
  })
  it('el recién emparejado es el de token más reciente', () => {
    const d = (id: string, createdAt: string): PairedDevice => ({
      id,
      name: id,
      kind: 'desktop',
      scope: 'full',
      createdAt,
      lastSeenAt: createdAt,
      tailscale: null
    })
    expect(newestDevice([d('a', '2026-12-07T10:00:00Z'), d('b', '2026-12-07T11:00:00Z')])?.id).toBe('b')
    expect(newestDevice([])).toBeNull()
    expect(pairedText('portatil')).toBe('«portatil» se ha emparejado.')
    expect(pairedText(null)).toBe('Se ha emparejado un dispositivo.')
  })
})

describe('dispositivos emparejados', () => {
  const now = Date.parse('2026-12-07T12:00:00Z')
  const device = (lastSeenAt: string, tailscale: PairedDevice['tailscale'] = null): PairedDevice => ({
    id: lastSeenAt,
    name: 'portátil',
    kind: 'desktop',
    scope: 'full',
    createdAt: '2026-12-01T00:00:00Z',
    lastSeenAt,
    tailscale
  })
  it('conectado ahora (menos de un minuto) o visto hace…', () => {
    expect(deviceSeenText(device('2026-12-07T11:59:30Z'), now)).toBe('conectado ahora')
    expect(deviceSeenText(device('2026-12-07T11:55:00Z'), now)).toBe('visto hace 5 min')
    expect(deviceSeenText(device('2026-12-05T12:00:00Z'), now)).toBe('visto hace 2 días')
    expect(deviceSeenText(device('no es fecha'), now)).toBe('sin datos de conexión')
  })
  it('detalle: nodo y usuario de Tailscale, o «por Tailscale»', () => {
    expect(deviceDetailText(device('2026-12-07T11:59:30Z', { node: 'portatil', login: 'ana@example.com' }), now)).toBe(
      'portatil · ana@example.com · conectado ahora'
    )
    expect(deviceDetailText(device('2026-12-07T10:00:00Z'), now)).toBe('por Tailscale · visto hace 2 h')
  })
  it('los más recientes primero', () => {
    const list = [device('2026-12-07T10:00:00Z'), device('2026-12-07T11:00:00Z')]
    expect(sortDevices(list).map((d) => d.lastSeenAt)).toEqual(['2026-12-07T11:00:00Z', '2026-12-07T10:00:00Z'])
  })
})

describe('autostartHelp', () => {
  const info = { supported: true, unsupportedReason: null, enabled: true, offer: false, disabledBySystem: false }
  it('la ayuda, con el motivo si no se puede o el aviso si Windows lo desactivó', () => {
    expect(autostartHelp(info)).toEqual({ tone: 'normal', text: expect.stringMatching(/^Arranca en segundo plano/) })
    expect(
      autostartHelp({ ...info, supported: false, unsupportedReason: 'Por ahora, solo en Windows.' }).text
    ).toMatch(/Por ahora, solo en Windows\.$/)
    expect(autostartHelp({ ...info, disabledBySystem: true }).tone).toBe('warn')
    expect(autostartHelp(null).tone).toBe('normal')
  })
})
