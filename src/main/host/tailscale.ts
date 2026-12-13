// Tailscale: detección de la CLI, estado, whois y direcciones permitidas.
// Tailscale es el único camino entre máquinas. Este módulo no importa Electron y todo lo
// externo (execFile, exists, entorno, plataforma) se inyecta para poder probarlo.
//
// Campos del JSON comprobados en el código fuente oficial:
// - `tailscale status --json` = `ipnstate.Status` (ipn/ipnstate/ipnstate.go): Version, BackendState,
//   TailscaleIPs, Self (*PeerStatus), Peer (mapa clave de nodo → PeerStatus), User (mapa UserID →
//   tailcfg.UserProfile), MagicDNSSuffix, CurrentTailnet (Name, MagicDNSSuffix). PeerStatus: ID,
//   HostName, DNSName (con punto final), OS, UserID, TailscaleIPs, Online. PeerStatus no trae el login:
//   se busca en `User[UserID].LoginName`.
// - `tailscale whois --json` = `apitype.WhoIsResponse` (client/tailscale/apitype/apitype.go), sin tags
//   json: Node (*tailcfg.Node: Name, ComputedName, Hostinfo.Hostname, Hostinfo.OS) y
//   UserProfile (*tailcfg.UserProfile: LoginName, DisplayName).

import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { BlockList, isIP } from 'node:net'
import { posix } from 'node:path'
import type { TailscaleAvailability } from '@shared/availability'
import type {
  TailscaleBackendState,
  TailscaleLoginResult,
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

/**
 * La versión de `tailscale status --json` (`Version`, la larga del servicio: `1.80.2-t1234abcd-g5678`) en corto:
 * `1.80.2`. Null si no viene o no se reconoce.
 */
export function parseStatusVersion(json: unknown): string | null {
  const version = /^\d+(?:\.\d+)+/.exec(str(rec(json)?.Version).trim())
  return version ? version[0] : null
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

/** Lo que usa «Iniciar sesión» de un proceso hijo (`tailscale up`). */
export interface LoginChild {
  stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  stderr: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  once(event: 'exit', listener: (code: number | null) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
  kill(): boolean
}

export type SpawnFn = (
  file: string,
  args: string[],
  options: { windowsHide: boolean; env?: NodeJS.ProcessEnv; stdio: ['ignore', 'pipe', 'pipe'] }
) => LoginChild

const defaultSpawn: SpawnFn = (file, args, options) => nodeSpawn(file, args, { ...options, shell: false })

/** Lo que se espera a que `tailscale up` dé la página de inicio de sesión (o termine) antes de responder. */
export const LOGIN_URL_WAIT_MS = 15_000
/** Un `tailscale up` esperando a que se inicie sesión se corta pasado esto. */
export const LOGIN_MAX_MS = 10 * 60_000

export interface TailscaleOptions {
  execFile?: ExecFileFn
  /** Para «Iniciar sesión» (`tailscale up`, que se queda esperando). */
  spawn?: SpawnFn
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
  /** Lo que se espera la página de inicio de sesión. Por defecto 15 s. */
  loginUrlWaitMs?: number
  /** Tope de un `tailscale up` en marcha. Por defecto 10 min. */
  loginMaxMs?: number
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
  /**
   * «Iniciar sesión»: `tailscale up` sin opciones (sin sesión, da la página para iniciarla; parado, lo pone en
   * marcha). Si ya hay uno en marcha, espera a ese. Nunca lanza.
   */
  login(): Promise<TailscaleLoginResult>
  /**
   * Lo que importa para que vuelva sola tras reiniciar (`@shared/availability`): modo desatendido (`ForceDaemon` de
   * `tailscale debug prefs`, que ya viene sin claves) y caducidad de la clave del nodo (`Self.KeyExpiry` de `status`;
   * sin el campo y en marcha, no caduca). null si la CLI no está. Nunca lanza. Opcional: los clientes falsos de los
   * tests no lo tienen.
   */
  availability?(): Promise<TailscaleAvailability | null>
}

/** `ForceDaemon` de la salida de `tailscale debug prefs`; null si no está. Solo se mira ese campo. */
export function parseForceDaemon(prefsText: string): boolean | null {
  const match = /"ForceDaemon"\s*:\s*(true|false)/.exec(prefsText)
  return match ? match[1] === 'true' : null
}

/** Caducidad de la clave del nodo en `tailscale status --json`. */
export function parseKeyExpiry(json: unknown): Pick<TailscaleAvailability, 'keyExpiry' | 'keyExpiryDisabled'> {
  const r = rec(json)
  const self = rec(r?.Self)
  if (!r || !self) return { keyExpiry: null, keyExpiryDisabled: null }
  const raw = str(self.KeyExpiry)
  if (raw) {
    const at = Date.parse(raw)
    return Number.isFinite(at) ? { keyExpiry: at, keyExpiryDisabled: false } : { keyExpiry: null, keyExpiryDisabled: null }
  }
  // Sin el campo: no caduca (se desactivó en la consola). Solo se sabe con la sesión en marcha.
  return { keyExpiry: null, keyExpiryDisabled: str(r.BackendState) === 'Running' ? true : null }
}

/** La página de inicio de sesión (o de aprobación) que imprime `tailscale up`. */
const LOGIN_URL = /https:\/\/[^\s"'<>]+/

/** La primera URL https de la salida de `tailscale up`, sin la puntuación final. */
export function findLoginUrl(text: string): string | null {
  const match = LOGIN_URL.exec(text)
  return match ? match[0].replace(/[.,;:)\]]+$/, '') : null
}

/** Motivo de un `tailscale up` que salió con error: su primera línea con texto (sin la URL). */
export function loginFailureMessage(output: string): string {
  const line = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '' && !LOGIN_URL.test(l))
  return line ? `No se pudo iniciar Tailscale: ${line.slice(0, 300)}` : 'No se pudo iniciar Tailscale.'
}

/** Un `tailscale up` en marcha: lo que va dando y cómo acabó. */
interface LoginRun {
  url: string | null
  final: TailscaleLoginResult | null
  readonly changed: Set<() => void>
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

  const runText = async (cli: string, args: string[]): Promise<string> => {
    const script = isNodeScript(cli)
    const { stdout } = await execFile(script ? (opts.nodePath ?? process.execPath) : cli, script ? [cli, ...args] : args, {
      timeout,
      windowsHide: true,
      maxBuffer: MAX_BUFFER,
      env: script ? { ...(opts.env ?? process.env), ELECTRON_RUN_AS_NODE: '1' } : opts.env
    })
    return stdout
  }

  const run = async (cli: string, args: string[]): Promise<unknown> => {
    const text = (await runText(cli, args)).trim()
    const start = text.indexOf('{')
    return JSON.parse(start > 0 ? text.slice(start) : text)
  }

  const spawn = opts.spawn ?? defaultSpawn
  const loginUrlWaitMs = opts.loginUrlWaitMs ?? LOGIN_URL_WAIT_MS
  const loginMaxMs = opts.loginMaxMs ?? LOGIN_MAX_MS
  let current: LoginRun | null = null

  function startLogin(cli: string): LoginRun {
    const run: LoginRun = { url: null, final: null, changed: new Set() }
    const notify = (): void => {
      for (const listener of [...run.changed]) listener()
    }
    let output = ''
    const finish = (result: TailscaleLoginResult): void => {
      if (run.final) return
      clearTimeout(timer)
      run.final = result
      if (current === run) current = null
      notify()
    }
    let child: LoginChild
    const script = isNodeScript(cli)
    try {
      child = spawn(script ? (opts.nodePath ?? process.execPath) : cli, script ? [cli, 'up'] : ['up'], {
        windowsHide: true,
        env: script ? { ...(opts.env ?? process.env), ELECTRON_RUN_AS_NODE: '1' } : opts.env,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      run.final = { kind: 'error', message: loginFailureMessage(error instanceof Error ? error.message : '') }
      return run
    }
    // Si nadie inicia sesión, no se queda esperando para siempre.
    const timer = setTimeout(() => {
      finish({ kind: 'error', message: 'Tailscale no terminó de iniciar sesión a tiempo.' })
      child.kill()
    }, loginMaxMs)
    timer.unref?.()
    const onData = (chunk: Buffer | string): void => {
      // Lo justo para encontrar la URL y el motivo de un fallo.
      if (output.length < 64 * 1024) output += chunk.toString()
      if (run.url) return
      // Solo en líneas completas: la URL puede llegar partida en dos trozos.
      run.url = findLoginUrl(output.slice(0, output.lastIndexOf('\n') + 1))
      if (run.url) notify()
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('error', (error) =>
      finish(
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? { kind: 'not-installed' }
          : { kind: 'error', message: loginFailureMessage(error.message) }
      )
    )
    child.once('exit', (code) =>
      finish(code === 0 ? { kind: 'started' } : { kind: 'error', message: loginFailureMessage(output) })
    )
    return run
  }

  /** Lo que haya dado `run` en cuanto dé la URL o termine; si no, `waiting` pasado `loginUrlWaitMs`. */
  function settle(run: LoginRun): Promise<TailscaleLoginResult> {
    return new Promise((resolve) => {
      const check = (): boolean => {
        if (run.url) resolve({ kind: 'url', url: run.url })
        else if (run.final) resolve(run.final)
        else return false
        return true
      }
      if (check()) return
      const timer = setTimeout(() => {
        run.changed.delete(listener)
        resolve({ kind: 'waiting' })
      }, loginUrlWaitMs)
      timer.unref?.()
      const listener = (): void => {
        if (!check()) return
        clearTimeout(timer)
        run.changed.delete(listener)
      }
      run.changed.add(listener)
    })
  }

  return {
    findCli,
    async login() {
      const cli = findCli()
      if (!cli) return { kind: 'not-installed' }
      if (!current || current.final) current = startLogin(cli)
      return settle(current)
    },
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
      // La versión, para Ajustes → General → Versiones (solo si se pudo leer).
      const parsed = parseStatusVersion(json)
      const version = parsed ? { version: parsed } : {}
      switch (status.backendState) {
        case 'Running':
          return { kind: 'running', status, ...version }
        case 'NeedsLogin':
          return { kind: 'needs-login', machineAuth: false, ...version }
        case 'NeedsMachineAuth':
          return { kind: 'needs-login', machineAuth: true, ...version }
        case 'Stopped':
          return { kind: 'stopped', ...version }
        case 'Starting':
          return {
            kind: 'error',
            message: 'Tailscale se está iniciando. Vuelve a comprobarlo en unos segundos.',
            ...version
          }
        default:
          return {
            kind: 'error',
            message: `Tailscale está en un estado inesperado (${status.backendState}).`,
            ...version
          }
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
    },
    async availability() {
      const cli = findCli()
      if (!cli) return null
      // Solo se busca `ForceDaemon`: la salida no se guarda ni se anota.
      const unattended = await runText(cli, ['debug', 'prefs']).then(parseForceDaemon, () => null)
      const expiry = await run(cli, ['status', '--json']).then(parseKeyExpiry, () => ({
        keyExpiry: null,
        keyExpiryDisabled: null
      }))
      return { unattended, ...expiry }
    }
  }
}
