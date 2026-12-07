// Tailscale: detección de la CLI, estado, whois y direcciones permitidas.
// Tailscale es el único camino entre máquinas. Este módulo no importa Electron y todo lo
// externo (execFile, exists, entorno, plataforma) se inyecta para poder probarlo.
//
// Campos del JSON comprobados en el código fuente oficial:
// - `tailscale status --json` = `ipnstate.Status` (ipn/ipnstate/ipnstate.go): BackendState,
//   TailscaleIPs, Self (*PeerStatus), Peer (mapa clave de nodo → PeerStatus), User (mapa UserID →
//   tailcfg.UserProfile), MagicDNSSuffix, CurrentTailnet (Name, MagicDNSSuffix). PeerStatus: ID,
//   HostName, DNSName (con punto final), OS, UserID, TailscaleIPs, Online. PeerStatus no trae el login:
//   se busca en `User[UserID].LoginName`.
// - `tailscale whois --json` = `apitype.WhoIsResponse` (client/tailscale/apitype/apitype.go), sin tags
//   json: Node (*tailcfg.Node: Name, ComputedName, Hostinfo.Hostname, Hostinfo.OS) y
//   UserProfile (*tailcfg.UserProfile: LoginName, DisplayName).

import { execFile as nodeExecFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { BlockList, isIP } from 'node:net'
import { posix } from 'node:path'
import type {
  TailscaleBackendState,
  TailscaleNode,
  TailscalePeer,
  TailscaleResult,
  TailscaleStatus
} from '@shared/types'

// ---------- Direcciones ----------

const TAILSCALE_V4 = '100.64.0.0'
const TAILSCALE_V6 = 'fd7a:115c:a1e0::'

const tailscaleRanges = new BlockList()
tailscaleRanges.addSubnet(TAILSCALE_V4, 10, 'ipv4')
tailscaleRanges.addSubnet(TAILSCALE_V6, 48, 'ipv6')

const loopbackRanges = new BlockList()
loopbackRanges.addSubnet('127.0.0.0', 8, 'ipv4')
loopbackRanges.addAddress('::1', 'ipv6')

/**
 * Deja la IP en su forma canónica para comparar: quita espacios, corchetes y zona (`%eth0`) y
 * convierte las IPv4 mapeadas (`::ffff:100.64.0.1` o `::ffff:6440:1`) a IPv4.
 * Devuelve null si no es una IP válida.
 */
export function normalizeIp(ip: unknown): { address: string; family: 4 | 6 } | null {
  if (typeof ip !== 'string') return null
  let s = ip.trim()
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1)
  const zone = s.indexOf('%')
  if (zone >= 0) s = s.slice(0, zone)
  const family = isIP(s)
  if (family === 4) return { address: s, family: 4 }
  if (family !== 6) return null
  const hex = /^(?:0{0,4}:){2,5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(s)
  if (hex) {
    const hi = parseInt(hex[1], 16)
    const lo = parseInt(hex[2], 16)
    return { address: `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, family: 4 }
  }
  const lower = s.toLowerCase()
  if (lower.startsWith('::ffff:')) {
    const rest = lower.slice(7)
    if (isIP(rest) === 4) return { address: rest, family: 4 }
  }
  return { address: s, family: 6 }
}

/** 100.64.0.0/10 y fd7a:115c:a1e0::/48. */
export function isTailscaleAddress(ip: unknown): boolean {
  const n = normalizeIp(ip)
  return n !== null && tailscaleRanges.check(n.address, n.family === 4 ? 'ipv4' : 'ipv6')
}

/** 127.0.0.0/8 y ::1. */
export function isLoopback(ip: unknown): boolean {
  const n = normalizeIp(ip)
  return n !== null && loopbackRanges.check(n.address, n.family === 4 ? 'ipv4' : 'ipv6')
}

/** Direcciones en las que el anfitrión puede escuchar o de las que acepta orígenes: Tailscale o loopback. */
export function isAllowedBindAddress(ip: unknown): boolean {
  return isTailscaleAddress(ip) || isLoopback(ip)
}

// ---------- Tipos ----------

// Los de `status` van en el contrato (`tailscale:status`): viven en `@shared/types`.
export type { TailscaleNode, TailscalePeer, TailscaleResult, TailscaleStatus }
export type BackendState = TailscaleBackendState

export interface TailscaleWhois {
  nodeName: string
  computedName: string
  hostName: string
  os: string
  userLogin: string
  userDisplayName: string
}

// ---------- Parser tolerante ----------

type Rec = Record<string, unknown>

function rec(v: unknown): Rec | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : null
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''
}
function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}
function stripDot(s: string): string {
  return s.endsWith('.') ? s.slice(0, -1) : s
}

function parseNode(v: unknown): TailscaleNode | null {
  const r = rec(v)
  if (!r) return null
  return {
    hostName: str(r.HostName),
    dnsName: stripDot(str(r.DNSName)),
    tailscaleIPs: strList(r.TailscaleIPs),
    os: str(r.OS),
    online: r.Online === true
  }
}

/** Convierte la salida de `tailscale status --json`. Nunca lanza: devuelve null solo si no es un objeto. */
export function parseStatus(json: unknown): TailscaleStatus | null {
  const r = rec(json)
  if (!r) return null
  const users = rec(r.User) ?? {}
  const loginOf = (userId: unknown): string => {
    const key = str(userId)
    return key ? str(rec(users[key])?.LoginName) : ''
  }
  const peers: TailscalePeer[] = []
  for (const value of Object.values(rec(r.Peer) ?? {})) {
    const node = parseNode(value)
    if (!node) continue
    const pr = rec(value) as Rec
    peers.push({ ...node, id: str(pr.ID), userLogin: loginOf(pr.UserID) })
  }
  const tailnet = rec(r.CurrentTailnet)
  return {
    backendState: str(r.BackendState) || 'NoState',
    self: parseNode(r.Self),
    peers,
    magicDnsSuffix: stripDot(str(r.MagicDNSSuffix) || str(tailnet?.MagicDNSSuffix)),
    tailnetName: str(tailnet?.Name)
  }
}

/** Convierte la salida de `tailscale whois --json`. Nunca lanza. */
export function parseWhois(json: unknown): TailscaleWhois | null {
  const r = rec(json)
  if (!r) return null
  const node = rec(r.Node)
  const profile = rec(r.UserProfile)
  if (!node && !profile) return null
  const info = rec(node?.Hostinfo)
  return {
    nodeName: stripDot(str(node?.Name)),
    computedName: str(node?.ComputedName),
    hostName: str(info?.Hostname),
    os: str(info?.OS),
    userLogin: str(profile?.LoginName),
    userDisplayName: str(profile?.DisplayName)
  }
}

/** Las IPs de Tailscale propias donde se puede escuchar: las de `Self`, filtradas con `isAllowedBindAddress`. */
export function listenAddresses(status: TailscaleStatus): string[] {
  return (status.self?.tailscaleIPs ?? []).filter((ip) => isAllowedBindAddress(ip))
}

// ---------- Localizar la CLI ----------

export function knownCliPaths(platform: NodeJS.Platform): string[] {
  switch (platform) {
    case 'win32':
      return ['C:\\Program Files\\Tailscale\\tailscale.exe']
    case 'darwin':
      return ['/Applications/Tailscale.app/Contents/MacOS/Tailscale']
    default:
      return ['/usr/bin/tailscale', '/usr/local/bin/tailscale']
  }
}

export interface FindCliOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  exists?: (path: string) => boolean
}

/** Primero el PATH del entorno dado y luego las rutas conocidas del sistema. Null si no está. */
export function findTailscaleCli(opts: FindCliOptions = {}): string | null {
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  const exists = opts.exists ?? existsSync
  const win = platform === 'win32'
  // En Windows la variable puede llamarse `Path`.
  const pathVar = env.PATH ?? env.Path ?? env.path ?? (win ? Object.entries(env).find(([k]) => k.toLowerCase() === 'path')?.[1] : undefined) ?? ''
  const names = win ? ['tailscale.exe', 'tailscale.cmd', 'tailscale.bat'] : ['tailscale']
  const sep = win ? ';' : ':'
  for (const dir of pathVar.split(sep)) {
    const d = dir.trim().replace(/^"|"$/g, '')
    if (!d) continue
    for (const name of names) {
      const candidate = win ? `${d.replace(/[\\/]+$/, '')}\\${name}` : posix.join(d, name)
      if (exists(candidate)) return candidate
    }
  }
  for (const known of knownCliPaths(platform)) if (exists(known)) return known
  return null
}

// ---------- Cliente ----------

export type ExecFileFn = (
  file: string,
  args: string[],
  options: { timeout: number; windowsHide: boolean; maxBuffer: number; env?: NodeJS.ProcessEnv }
) => Promise<{ stdout: string; stderr: string }>

const defaultExecFile: ExecFileFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    nodeExecFile(file, args, { ...options, shell: false, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        const e = err as Error & { stdout?: string; stderr?: string }
        e.stdout = stdout
        e.stderr = stderr
        reject(e)
      } else resolve({ stdout, stderr })
    })
  })

/**
 * Solo pruebas: ruta fija de la CLI de Tailscale. La lee `host/main.ts` y la quita del entorno (los agentes no la
 * heredan). `execFile` sin shell no puede lanzar el `tailscale.cmd` falso en Windows: con un script (`.mjs`, `.cjs`,
 * `.js`), se ejecuta con el propio ejecutable del anfitrión en modo Node.
 */
export const TAILSCALE_CLI_ENV = 'ORQUESTA_TAILSCALE_CLI'

export interface TailscaleOptions {
  execFile?: ExecFileFn
  exists?: (path: string) => boolean
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** Tiempo máximo de cada llamada a la CLI. Por defecto 5 s. */
  timeoutMs?: number
  /** Solo pruebas (`ORQUESTA_TAILSCALE_CLI`): esta CLI en vez de buscarla. */
  cliPath?: string
  /**
   * Con qué se ejecuta una CLI que es un script. Por defecto, `process.execPath` (Node, o Electron con
   * `ELECTRON_RUN_AS_NODE=1`, que se pone siempre para el script).
   */
  nodePath?: string
}

/** ¿Es la CLI un script de Node (solo la de pruebas)? */
export function isNodeScript(cli: string): boolean {
  return /\.(mjs|cjs|js)$/i.test(cli)
}

export interface TailscaleClient {
  findCli(): string | null
  /** Estado listo para la interfaz. Nunca lanza. */
  status(): Promise<TailscaleResult>
  /** Quién es el dispositivo de esa IP de Tailscale. Null si la CLI falla o no hay coincidencia. */
  whois(ip: string): Promise<TailscaleWhois | null>
}

const MAX_BUFFER = 8 * 1024 * 1024

function failureMessage(e: unknown): string {
  const err = e as { killed?: boolean; signal?: string; stderr?: unknown; message?: unknown }
  if (err?.killed || err?.signal === 'SIGTERM') return 'Tailscale no respondió a tiempo.'
  const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : ''
  const detail = (stderr || (typeof err?.message === 'string' ? err.message : '')).split(/\r?\n/)[0]
  return detail ? `No se pudo consultar Tailscale: ${detail}` : 'No se pudo consultar Tailscale.'
}

export function createTailscale(opts: TailscaleOptions = {}): TailscaleClient {
  const execFile = opts.execFile ?? defaultExecFile
  const timeout = opts.timeoutMs ?? 5000
  const findCli = (): string | null =>
    opts.cliPath ?? findTailscaleCli({ env: opts.env, platform: opts.platform, exists: opts.exists })

  const run = async (cli: string, args: string[]): Promise<unknown> => {
    const script = isNodeScript(cli)
    const { stdout } = await execFile(script ? (opts.nodePath ?? process.execPath) : cli, script ? [cli, ...args] : args, {
      timeout,
      windowsHide: true,
      maxBuffer: MAX_BUFFER,
      env: script ? { ...(opts.env ?? process.env), ELECTRON_RUN_AS_NODE: '1' } : opts.env
    })
    const text = stdout.trim()
    const start = text.indexOf('{')
    return JSON.parse(start > 0 ? text.slice(start) : text)
  }

  return {
    findCli,
    async status() {
      const cli = findCli()
      if (!cli) return { kind: 'not-installed' }
      let json: unknown
      try {
        json = await run(cli, ['status', '--json'])
      } catch (e) {
        if ((e as { code?: unknown })?.code === 'ENOENT') return { kind: 'not-installed' }
        if (e instanceof SyntaxError) return { kind: 'error', message: 'Tailscale devolvió una respuesta que no se entiende.' }
        return { kind: 'error', message: failureMessage(e) }
      }
      const status = parseStatus(json)
      if (!status) return { kind: 'error', message: 'Tailscale devolvió una respuesta que no se entiende.' }
      switch (status.backendState) {
        case 'Running':
          return { kind: 'running', status }
        case 'NeedsLogin':
          return { kind: 'needs-login', machineAuth: false }
        case 'NeedsMachineAuth':
          return { kind: 'needs-login', machineAuth: true }
        case 'Stopped':
          return { kind: 'stopped' }
        case 'Starting':
          return { kind: 'error', message: 'Tailscale se está iniciando. Vuelve a comprobarlo en unos segundos.' }
        default:
          return { kind: 'error', message: `Tailscale está en un estado inesperado (${status.backendState}).` }
      }
    },
    async whois(ip) {
      const cli = findCli()
      if (!cli || !normalizeIp(ip)) return null
      try {
        return parseWhois(await run(cli, ['whois', '--json', ip]))
      } catch {
        return null
      }
    }
  }
}
