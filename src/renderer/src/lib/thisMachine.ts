// «Este equipo» (Ajustes → Máquinas y bienvenida): Tailscale, «Permitir conexiones por Tailscale», el código para
// emparejar y los dispositivos emparejados. Textos y estados, sin React. Funciones puras.
import type {
  AutostartInfo,
  ListenInfo,
  ListenState,
  PairChangedEvent,
  PairedDevice,
  TailscaleResult
} from '@shared/types'
import { agoText } from './machines'

export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download'

/** Cada cuánto se vuelve a mirar Tailscale mientras no está en marcha (bienvenida, Ajustes → Máquinas). */
export const TAILSCALE_POLL_MS = 5000

// ── Tailscale ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * La línea de estado de Tailscale. `ok`: en marcha. `action`: qué ofrecer al lado (descargarlo, iniciar sesión o
 * volver a comprobar).
 */
export interface TailscaleLine {
  tone: 'ok' | 'warn' | 'pending'
  text: string
  action: 'download' | 'login' | 'retry' | null
}

/** La IPv4 de Tailscale de este equipo (o la primera que tenga). */
function primaryIp(ips: readonly string[]): string | null {
  return ips.find((ip) => ip.includes('.')) ?? ips[0] ?? null
}

/** Para qué sirve Tailscale (la línea del paso de la bienvenida mientras falta). */
export const TAILSCALE_PURPOSE = 'Para usar tus agentes desde otro PC.'

/** Lo que dice la app donde hace falta Tailscale: solo para conectar otro PC (para usar este equipo, no). */
export const TAILSCALE_REQUIRED = 'Para conectar otro PC necesitas Tailscale.'

/** Qué es Tailscale. */
export const TAILSCALE_ABOUT =
  'Une tus equipos en una red privada, estés donde estés, sin abrir puertos en el router. Gratis para uso personal.'

/** Qué es y cuándo hace falta (el «?» de «Este equipo» y del aviso del asistente). */
export const TAILSCALE_HELP = `Recomendado; obligatorio para conectar otro PC. ${TAILSCALE_ABOUT}`

/**
 * Para Ajustes: «Tailscale detectado · 100.x.y.z · nombre.tailnet.ts.net», o qué le falta. `welcome`: los textos del
 * paso de la bienvenida (bajo su título «Tailscale»): «Conectado · nombre»; sin instalar o sin sesión, para qué sirve
 * (el botón ya dice qué hacer); lo demás, con punto final.
 */
export function tailscaleLine(result: TailscaleResult | null, variant: 'settings' | 'welcome' = 'settings'): TailscaleLine {
  const welcome = variant === 'welcome'
  const end = welcome ? '.' : ''
  if (result === null) return { tone: 'pending', text: 'Comprobando Tailscale…', action: null }
  switch (result.kind) {
    case 'running': {
      const self = result.status.self
      if (welcome) {
        const name = self?.dnsName || self?.hostName
        return { tone: 'ok', text: name ? `Conectado · ${name}` : 'Conectado', action: null }
      }
      const parts = ['Tailscale detectado']
      const ip = primaryIp(self?.tailscaleIPs ?? [])
      if (ip) parts.push(ip)
      if (self?.dnsName) parts.push(self.dnsName)
      return { tone: 'ok', text: parts.join(' · '), action: null }
    }
    case 'not-installed':
      return { tone: 'warn', text: welcome ? TAILSCALE_PURPOSE : 'Tailscale no está instalado', action: 'download' }
    case 'needs-login':
      if (result.machineAuth) return { tone: 'warn', text: `Falta aprobar este equipo en Tailscale${end}`, action: 'login' }
      return { tone: 'warn', text: welcome ? TAILSCALE_PURPOSE : 'Tailscale no ha iniciado sesión', action: 'login' }
    case 'stopped':
      return { tone: 'warn', text: `Tailscale está parado${end}`, action: 'login' }
    case 'error':
      return { tone: 'warn', text: result.message, action: 'retry' }
  }
}

export function tailscaleReady(result: TailscaleResult | null): boolean {
  return result?.kind === 'running'
}

/** El nombre MagicDNS de este equipo (para el subtítulo de «Este equipo»), si Tailscale está en marcha. */
export function magicDnsName(result: TailscaleResult | null): string | null {
  return result?.kind === 'running' ? result.status.self?.dnsName || null : null
}

// ── Permitir conexiones por Tailscale ─────────────────────────────────────────────────────────────────────

/**
 * Por qué no se puede activar «Permitir conexiones por Tailscale» (null si se puede): sin Tailscale listo, qué falta
 * (el botón para arreglarlo está en la fila «Tailscale», justo encima). Ya activada, nunca se bloquea: siempre se
 * puede apagar.
 */
export function listenBlockedReason(tailscale: TailscaleResult | null, listen: ListenInfo | null): string | null {
  if (listen === null) return 'Comprobando…'
  if (listen.config.enabled) return null
  if (tailscale === null) return 'Comprobando Tailscale…'
  switch (tailscale.kind) {
    case 'running':
      return null
    case 'not-installed':
      return 'Para conectar otro PC necesitas Tailscale: instálalo.'
    case 'needs-login':
      return tailscale.machineAuth
        ? 'Para conectar otro PC necesitas Tailscale: aprueba este equipo.'
        : 'Para conectar otro PC necesitas Tailscale: inicia sesión.'
    case 'stopped':
      return 'Para conectar otro PC necesitas Tailscale: ponlo en marcha.'
    case 'error':
      return 'Tailscale no responde: no se puede activar ahora.'
  }
}

/** `100.64.0.1:47100`; una IPv6, entre corchetes. */
export function hostPort(address: string, port: number): string {
  return address.includes(':') ? `[${address}]:${port}` : `${address}:${port}`
}

export interface ListenStateText {
  tone: 'ok' | 'warn'
  text: string
}

/** Cómo está la escucha ahora (debajo del interruptor). null si está apagada. */
export function listenStateText(state: ListenState): ListenStateText | null {
  switch (state.kind) {
    case 'off':
      return null
    case 'listening':
      return { tone: 'ok', text: `Escuchando en ${state.addresses.map((a) => hostPort(a, state.port)).join(' · ')}` }
    case 'no-tailscale':
      return { tone: 'warn', text: 'No escucha: Tailscale no está instalado.' }
    case 'needs-login':
      if (state.reason === 'stopped') return { tone: 'warn', text: 'No escucha: Tailscale está parado.' }
      if (state.reason === 'machine-auth') {
        return { tone: 'warn', text: 'No escucha: falta aprobar este equipo en Tailscale.' }
      }
      return { tone: 'warn', text: 'No escucha: Tailscale no ha iniciado sesión.' }
    case 'error':
      return { tone: 'warn', text: `No escucha: ${state.message}` }
  }
}

/** El puerto que se escribe en el campo: entero de 1 a 65535 (null si no vale). */
export function parsePort(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d{1,5}$/.test(trimmed)) return null
  const port = Number(trimmed)
  return port >= 1 && port <= 65535 ? port : null
}

export const PORT_INVALID_MESSAGE = 'Puerto no válido: de 1 a 65535.'

// ── Código para emparejar ─────────────────────────────────────────────────────────────────────────────────

/** `7KD-9QX` (como lo da el anfitrión) → `7KD 9QX`: dos grupos de tres. */
export function pairCodeGroups(display: string): string {
  const compact = display.replace(/[\s-]+/g, '')
  const half = Math.ceil(compact.length / 2)
  return `${compact.slice(0, half)} ${compact.slice(half)}`
}

export interface PairCountdown {
  /** `m:ss` (`0:00` al caducar). */
  text: string
  expired: boolean
}

/** Lo que le queda al código (`expiresAt`, epoch ms, del reloj del anfitrión de este equipo). */
export function pairCountdown(expiresAt: number, now: number): PairCountdown {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  const text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return { text, expired: seconds === 0 }
}

/**
 * Qué hacer con un aviso `pair:changed` mientras el diálogo enseña un código. `ignore`: no es del nuestro (creado,
 * aquí o en otra ventana: el nuestro se anula con `replaced`). El resto termina el código mostrado.
 */
export type PairCodeOutcome =
  | { kind: 'ignore' }
  | { kind: 'paired' }
  | { kind: 'expired' }
  | { kind: 'ended'; message: string }

export function pairCodeOutcome(event: PairChangedEvent): PairCodeOutcome {
  switch (event.reason) {
    case 'created':
      return { kind: 'ignore' }
    case 'used':
      return { kind: 'paired' }
    case 'expired':
      return { kind: 'expired' }
    case 'replaced':
      return { kind: 'ended', message: 'Este código ya no vale: se generó otro.' }
    case 'exhausted':
      return { kind: 'ended', message: 'Demasiados intentos fallidos: el código se anuló.' }
    case 'user':
      return { kind: 'ended', message: 'El código se anuló.' }
  }
}

/** El dispositivo recién emparejado: el de token más reciente. */
export function newestDevice(devices: readonly PairedDevice[]): PairedDevice | null {
  let newest: PairedDevice | null = null
  for (const d of devices) if (!newest || Date.parse(d.createdAt) > Date.parse(newest.createdAt)) newest = d
  return newest
}

export function pairedText(name: string | null): string {
  return name ? `«${name}» se ha emparejado.` : 'Se ha emparejado un dispositivo.'
}

// ── Dispositivos emparejados ──────────────────────────────────────────────────────────────────────────────

/** Los más recientes primero (por última conexión). */
export function sortDevices(devices: readonly PairedDevice[]): PairedDevice[] {
  return [...devices].sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt))
}

/** «conectado ahora» (visto hace menos de un minuto) o «visto hace 5 min». */
export function deviceSeenText(device: Pick<PairedDevice, 'lastSeenAt'>, now: number): string {
  const seen = Date.parse(device.lastSeenAt)
  if (!Number.isFinite(seen)) return 'sin datos de conexión'
  return now - seen < 60_000 ? 'conectado ahora' : `visto ${agoText(seen, now)}`
}

/** «portatil · ana@example.com · conectado ahora». */
export function deviceDetailText(device: PairedDevice, now: number): string {
  const parts: string[] = []
  if (device.tailscale) {
    if (device.tailscale.node) parts.push(device.tailscale.node)
    if (device.tailscale.login) parts.push(device.tailscale.login)
  } else {
    parts.push('por Tailscale')
  }
  parts.push(deviceSeenText(device, now))
  return parts.join(' · ')
}

// ── Arrancar con el sistema ───────────────────────────────────────────────────────────────────────────────

export const AUTOSTART_HELP =
  'Al iniciar sesión, Orquesta arranca en segundo plano, sin ventana, y los agentes siguen vivos aunque cierres la app.'

/** La ayuda del interruptor: por qué no se puede, o si Windows lo tiene desactivado (con «Reactivar» al lado). */
export function autostartHelp(info: AutostartInfo | null): { tone: 'normal' | 'warn'; text: string } {
  if (info && !info.supported && info.unsupportedReason) {
    return { tone: 'normal', text: `${AUTOSTART_HELP} ${info.unsupportedReason}` }
  }
  if (info?.disabledBySystem) {
    return {
      tone: 'warn',
      text: 'Está desactivado en «Aplicaciones de arranque» de Windows: no arrancará hasta que lo reactives.'
    }
  }
  return { tone: 'normal', text: AUTOSTART_HELP }
}
