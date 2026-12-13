// Abrir el TCP con otra máquina probando sus otras direcciones de Tailscale. Una VPN como Cloudflare WARP puede meter
// en su túnel todo 100.64.0.0/10 (las IPv4 de Tailscale) y bloquear en este equipo la conexión a la IPv4 de la otra
// máquina (`EACCES` al momento), o quedarse sin respuesta en el otro sentido, mientras su IPv6 de Tailscale
// (fd7a:115c:a1e0::/48) va bien. Así que:
//
// - `dial`: prueba las direcciones en orden. Si una falla (p. ej. con un error local: `EACCES`, `EPERM`,
//   `ENETUNREACH`, `EHOSTUNREACH`, `EADDRNOTAVAIL`), lanza la siguiente enseguida; si no conecta en
//   `DIAL_FALLBACK_DELAY_MS`, lanza también la siguiente sin cortar la primera. Gana la primera que conecte y las demás
//   se destruyen sin mandar nada. Las alternativas (`more`) solo se buscan si hacen falta. Nunca manda un byte: el
//   socket ganador se entrega tal cual a quien llama.
// - `createMachineDialer`: saca las alternativas de `tailscale status` (el peer cuyo `TailscaleIPs` o `DNSName`
//   coincide con la dirección guardada) y recuerda en memoria la dirección que funcionó con cada dirección guardada,
//   que se prueba primero en las reconexiones (y al conectar tras emparejar). La guardada no cambia.
// - Si fallan todas y alguna fue `EACCES` o `EPERM`, el resultado lo dice (`blocked`) y `dialBlockedMessage` da el
//   texto para la interfaz.
//
// `connect` y el reloj se inyectan para probarlo sin red. No usa Electron.

import { connect as netConnect } from 'node:net'
import type { Socket } from 'node:net'
import type { TailscaleStatus } from '@shared/types'
import { isTailscaleAddress, normalizeIp } from '../host/tailscale'

/** Sin conexión en este tiempo, se lanza también la siguiente dirección. */
export const DIAL_FALLBACK_DELAY_MS = 1500
/** Lo que valen las alternativas sacadas de `tailscale status` (las IPs de un nodo casi nunca cambian). */
export const DIAL_ALTERNATIVES_TTL_MS = 5 * 60_000

/** Errores de un bloqueo en este equipo (cortafuegos, VPN como Cloudflare WARP). */
const BLOCKED_ERRORS = new Set(['EACCES', 'EPERM'])

const DIAL_BLOCKED_TEXT = 'Este equipo bloquea la conexión a Tailscale. Suele ser una VPN como Cloudflare WARP'

export interface DialTarget {
  host: string
  port: number
}

/** Como `net.connect({ host, port })`. */
export type DialConnect = (target: DialTarget) => Socket

export interface DialTimers {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const SYSTEM_TIMERS: DialTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout)
}

const systemConnect: DialConnect = (target) => netConnect({ host: target.host, port: target.port })

/** Un intento que no conectó: la dirección y el código del error (null si se cerró sin error). */
export interface DialFailure {
  host: string
  code: string | null
}

export type DialResult =
  /** `socket` ya conectado y sin nada mandado; `host`, la dirección que ganó. */
  | { ok: true; socket: Socket; host: string; failures: DialFailure[] }
  /**
   * `aborted`: lo cortó la señal (el tope de quien llama) con intentos aún en marcha. `blocked`: alguno falló con
   * `EACCES` o `EPERM`. `tried`: todas las direcciones que se probaron, en orden.
   */
  | { ok: false; aborted: boolean; blocked: boolean; tried: string[]; failures: DialFailure[] }

/** Abre el TCP con `target` antes de que se aborte `signal` (el tope lo pone quien llama). Nunca lanza. */
export type TcpDial = (target: DialTarget, signal: AbortSignal) => Promise<DialResult>

export interface DialOptions {
  /** En orden: la preferida primero (la que funcionó la última vez, o la guardada). */
  hosts: readonly string[]
  port: number
  /** Más direcciones, que solo se buscan si las de `hosts` fallan o tardan. Si falla, ninguna. */
  more?: () => Promise<readonly string[]>
  fallbackDelayMs?: number
  connect?: DialConnect
  timers?: DialTimers
  signal?: AbortSignal
}

// ── Direcciones ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * La forma en que se comparan (y se marcan) las direcciones: una IP sin corchetes ni zona, la IPv6 comprimida y en
 * minúsculas; un nombre en minúsculas y sin el punto final.
 */
export function dialHostKey(host: string): string {
  const ip = normalizeIp(host)
  if (ip) return ip.family === 6 ? canonicalIpv6(ip.address) : ip.address
  return typeof host === 'string' ? host.trim().toLowerCase().replace(/\.$/, '') : ''
}

function canonicalIpv6(address: string): string {
  try {
    return new URL(`http://[${address}]/`).hostname.slice(1, -1)
  } catch {
    return address.toLowerCase()
  }
}

function familyOf(host: string): 4 | 6 | null {
  return normalizeIp(host)?.family ?? null
}

/** ¿Puede tener otras direcciones de Tailscale? Una IP de Tailscale o un nombre (MagicDNS); no loopback ni localhost. */
export function hasTailscaleAlternatives(host: string): boolean {
  const ip = normalizeIp(host)
  if (ip) return isTailscaleAddress(ip.address)
  const name = dialHostKey(host)
  return name !== '' && name !== 'localhost' && !name.endsWith('.localhost')
}

/**
 * Las otras IPs de Tailscale de la máquina de `host` según `tailscale status`: las del peer que tiene esa IP o ese
 * nombre (MagicDNS completo, o el corto: el primer trozo de su nombre o su `HostName`), sin `host`. Vacío si no hay
 * ninguno.
 */
export function tailscaleAlternatives(host: string, status: TailscaleStatus): string[] {
  const key = dialHostKey(host)
  if (key === '') return []
  const byAddress = normalizeIp(host) !== null
  const peer = status.peers.find((p) => {
    if (byAddress) return p.tailscaleIPs.some((ip) => dialHostKey(ip) === key)
    const dns = dialHostKey(p.dnsName)
    if (dns !== '' && dns === key) return true
    return !key.includes('.') && ((dns !== '' && dns.split('.')[0] === key) || p.hostName.trim().toLowerCase() === key)
  })
  if (!peer) return []
  const others: string[] = []
  for (const ip of peer.tailscaleIPs) {
    const address = dialHostKey(ip)
    if (address !== key && isTailscaleAddress(address) && !others.includes(address)) others.push(address)
  }
  return others
}

// ── Marcar ────────────────────────────────────────────────────────────────────────────────────────────────

export function isBlockedDialError(code: string | null | undefined): boolean {
  return typeof code === 'string' && BLOCKED_ERRORS.has(code)
}

function errorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : null
}

/** Prueba `hosts` (y después `more`) hasta que uno conecte. Ver la cabecera. */
export function dial(options: DialOptions): Promise<DialResult> {
  const connect = options.connect ?? systemConnect
  const timers = options.timers ?? SYSTEM_TIMERS
  const delayMs = options.fallbackDelayMs ?? DIAL_FALLBACK_DELAY_MS
  const queue: string[] = []
  const known = new Set<string>()
  const enqueue = (hosts: readonly unknown[]): void => {
    for (const host of hosts) {
      const key = typeof host === 'string' ? dialHostKey(host) : ''
      if (key === '' || known.has(key)) continue
      known.add(key)
      queue.push(key)
    }
  }
  enqueue(options.hosts)

  return new Promise<DialResult>((resolve) => {
    const live = new Set<Socket>()
    const tried: string[] = []
    const failures: DialFailure[] = []
    let more: 'unused' | 'pending' | 'done' = options.more ? 'unused' : 'done'
    let timer: unknown = null
    let settled = false

    const stopTimer = (): void => {
      if (timer !== null) timers.clearTimeout(timer)
      timer = null
    }
    const finish = (result: DialResult): void => {
      if (settled) return
      settled = true
      stopTimer()
      options.signal?.removeEventListener('abort', onAbort)
      for (const socket of live) socket.destroy()
      live.clear()
      resolve(result)
    }
    const failed = (aborted: boolean): DialResult => ({
      ok: false,
      aborted,
      blocked: failures.some((f) => isBlockedDialError(f.code)),
      tried: [...tried],
      failures: [...failures]
    })
    const onAbort = (): void => finish(failed(true))

    /** La siguiente dirección: ya (falló la anterior) o pasado `delayMs` (la anterior no contesta). */
    const next = (): void => {
      if (settled) return
      stopTimer()
      const host = queue.shift()
      if (host === undefined) {
        if (more === 'unused') fetchMore()
        else if (more === 'done' && live.size === 0) finish(failed(false))
        // Si no, se espera a las alternativas o a los intentos en marcha.
        return
      }
      attempt(host)
      timer = timers.setTimeout(() => {
        timer = null
        next()
      }, delayMs)
    }

    const fetchMore = (): void => {
      more = 'pending'
      let found: Promise<readonly unknown[]>
      try {
        found = Promise.resolve(options.more ? options.more() : [])
      } catch {
        found = Promise.resolve([])
      }
      void found
        .then((hosts) => (Array.isArray(hosts) ? hosts : []), () => [])
        .then((hosts) => {
          more = 'done'
          if (settled) return
          enqueue(hosts)
          next()
        })
    }

    const attempt = (host: string): void => {
      tried.push(host)
      let socket: Socket
      try {
        socket = connect({ host, port: options.port })
      } catch (error) {
        failures.push({ host, code: errorCode(error) })
        // Fuera de `next`, que aún tiene que poner su temporizador.
        queueMicrotask(next)
        return
      }
      live.add(socket)
      const lose = (error?: unknown): void => {
        if (!live.delete(socket)) return
        socket.destroy()
        failures.push({ host, code: errorCode(error) })
        next()
      }
      const onClose = (): void => lose()
      socket.on('error', lose)
      socket.on('close', onClose)
      socket.once('connect', () => {
        if (!live.delete(socket)) return
        socket.removeListener('error', lose)
        socket.removeListener('close', onClose)
        // Un error antes de que quien lo recibe ponga sus oyentes no tumba el proceso.
        socket.on('error', () => undefined)
        finish({ ok: true, socket, host, failures: [...failures] })
      })
    }

    if (options.signal?.aborted) {
      finish(failed(true))
      return
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    next()
  })
}

/** Una sola dirección, sin alternativas (lo de siempre: loopback en pruebas o sin `tailscale status`). */
export const directDial: TcpDial = (target, signal) => dial({ hosts: [target.host], port: target.port, signal })

/**
 * Texto para la interfaz si no se pudo conectar porque este equipo lo bloquea (`blocked`); null si no es eso. Dice si
 * también se probó la otra familia (la IPv6, cuando la bloqueada es la IPv4).
 */
export function dialBlockedMessage(result: DialResult): string | null {
  if (result.ok || !result.blocked) return null
  const blockedFamily =
    result.failures.filter((f) => isBlockedDialError(f.code)).map((f) => familyOf(f.host)).find((f) => f !== null) ?? 4
  const other = result.tried.map(familyOf).find((f) => f !== null && f !== blockedFamily)
  return other ? `${DIAL_BLOCKED_TEXT}; también se ha probado la IPv${other}.` : `${DIAL_BLOCKED_TEXT}.`
}

// ── Con memoria y alternativas de Tailscale ───────────────────────────────────────────────────────────────

export interface MachineDialerOptions {
  /** `tailscale status` de este equipo; null si no se puede saber (no está en marcha, sin anfitrión…). */
  tailscaleStatus(): Promise<TailscaleStatus | null>
  connect?: DialConnect
  timers?: DialTimers
  fallbackDelayMs?: number
  alternativesTtlMs?: number
  now?: () => number
}

export interface MachineDialer {
  /** Marca la dirección guardada `target.host`, con sus alternativas y empezando por la que funcionó la última vez. */
  readonly dial: TcpDial
  /** La dirección que funcionó la última vez con esa dirección guardada, si no es ella misma; null si no. */
  preferred(host: string): string | null
}

/** Uno para todas las máquinas de este visor (conexiones y emparejamientos comparten lo que funcionó). */
export function createMachineDialer(options: MachineDialerOptions): MachineDialer {
  const now = options.now ?? Date.now
  const ttlMs = options.alternativesTtlMs ?? DIAL_ALTERNATIVES_TTL_MS
  /** Dirección guardada → la que funcionó la última vez (solo si es otra). */
  const worked = new Map<string, string>()
  const cache = new Map<string, { hosts: string[]; at: number }>()

  const alternatives = async (key: string): Promise<string[]> => {
    const cached = cache.get(key)
    if (cached && now() - cached.at < ttlMs) return cached.hosts
    let status: TailscaleStatus | null
    try {
      status = await options.tailscaleStatus()
    } catch {
      status = null
    }
    if (!status) return []
    const hosts = tailscaleAlternatives(key, status)
    cache.set(key, { hosts, at: now() })
    return hosts
  }

  return {
    preferred: (host) => worked.get(dialHostKey(host)) ?? null,
    dial: async (target, signal) => {
      const key = dialHostKey(target.host)
      const remembered = worked.get(key)
      const dialOptions: DialOptions = {
        hosts: remembered ? [remembered, key] : [key],
        port: target.port,
        signal
      }
      if (hasTailscaleAlternatives(key)) dialOptions.more = () => alternatives(key)
      if (options.connect) dialOptions.connect = options.connect
      if (options.timers) dialOptions.timers = options.timers
      if (options.fallbackDelayMs !== undefined) dialOptions.fallbackDelayMs = options.fallbackDelayMs
      const result = await dial(dialOptions)
      if (result.ok) {
        if (result.host === key) {
          worked.delete(key)
        } else {
          if (remembered !== result.host) {
            const why = result.failures.map((f) => `${f.host}: ${f.code ?? 'sin respuesta'}`).join(', ')
            console.info(`[machine] ${key} conecta por ${result.host}${why ? ` (${why})` : ''}.`)
          }
          worked.set(key, result.host)
        }
      }
      return result
    }
  }
}
