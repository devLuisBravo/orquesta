// GitHub con la CLI oficial `gh` de esta máquina: localizarla, el estado de la sesión de github.com y los comandos
// (puros, no se ejecutan aquí) para instalarla con winget e iniciar sesión por navegador en una terminal auxiliar
// (`procs/`), más el analizador de lo que imprime ese inicio de sesión (código de un solo uso y página).
// Este módulo no importa Electron y todo lo externo (ejecutar, existe, entorno, plataforma) se inyecta para poder
// probarlo.
//
// Credenciales: Orquesta nunca las lee, copia ni guarda. Aquí nunca se llama a `gh auth token`, ni se usa
// `--show-token`, ni se lee `hosts.yml` ni el almacén de credenciales: solo `gh --version`, `gh auth status` (con
// `--json` el token ni aparece; en texto sale enmascarado y se ignora) y, si `auth status` no responde a tiempo,
// `gh config get user` (el login guardado, sin red). Su salida no se registra en ningún log y los mensajes que se
// sacan de ella pasan por `redactTokens`. Cerrar sesión no se ofrece desde Orquesta.
//
// Comprobado en gh 2.106.1 (Windows) y en `pkg/cmd/auth/status/status.go`:
// - `gh auth status --hostname github.com --active --json hosts` → `{"hosts":{"github.com":[{state, error?, active,
//   host, login, tokenSource, scopes?, gitProtocol}]}}`, siempre con código 0; sin sesión, `{"hosts":{}}` (y el aviso
//   en stderr). `state`: `success`, `error`, `timeout` o `refresh_expired`. Sin red: `error` con el fallo de conexión
//   en `error` (y el login); con la sesión rechazada: `error` con `HTTP 401: Bad credentials`.
// - Sin `--json` (versiones antiguas, sale `unknown flag: --json`): texto, en stdout si todo va bien y en stderr con
//   código 1 si algo falla: `✓ Logged in to github.com account NOMBRE (keyring)` (desde 2.40, varias cuentas) o
//   `✓ Logged in to github.com as NOMBRE (…)` (antes), `X Failed to log in to github.com account NOMBRE (…)`,
//   `X Timeout trying to log in to …`, `- Active account: true`, `- Error: …`; sin sesión,
//   `You are not logged into any GitHub hosts…`. `gh` no está traducido: el texto es siempre en inglés, pero el
//   analizador se agarra a la forma (host, cuenta, iconos) y no a frases enteras.
// - `gh auth status` renueva solo los tokens que caducan (lo hace `gh`, como en cualquier otra orden; Orquesta no los
//   ve). No se pasa `--no-refresh`: las versiones antiguas no lo conocen y con él un token caducado saldría como
//   rechazado.
// - `gh auth login --hostname github.com --git-protocol https --web` en una terminal: puede preguntar antes
//   «Authenticate Git with your GitHub credentials? (Y/n)» (si `gh` aún no es el ayudante de credenciales de git), y
//   luego `! First copy your one-time code: ABCD-1234` y `Press Enter to open https://github.com/login/device in your
//   browser... ` (espera a Enter y abre el navegador de esta máquina). Sin terminal: `Open this URL to continue in your
//   web browser: https://github.com/login/device` y no espera. Al terminar, `✓ Logged in as NOMBRE`.

import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync, lstatSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { GITHUB_DEVICE_CODE_PATTERN, GITHUB_HOST, githubHttpsUrl, isGithubLogin } from '@shared/github'
import type { GithubDeviceLogin, GithubSessionSource, GithubStatus } from '@shared/github'

export type { GithubDeviceLogin, GithubStatus }

/**
 * Solo pruebas: ruta fija de la CLI de GitHub. La lee `host/main.ts` y la quita del entorno (los agentes no la
 * heredan). Si el archivo no existe, `gh` cuenta como no instalada (así los e2e prueban «Instalar»). Con un script
 * (`.mjs`, `.cjs`, `.js`), se ejecuta con el propio ejecutable del anfitrión en modo Node.
 */
export const GH_CLI_ENV = 'ORQUESTA_GH_CLI'
/** Solo pruebas: winget falso (`e2e/fixtures/fake-gh/fake-winget.mjs`), con la misma semántica. */
export const WINGET_CLI_ENV = 'ORQUESTA_WINGET_CLI'

/** Paquete de GitHub CLI en winget. */
export const GH_WINGET_ID = 'GitHub.cli'

/**
 * `winget install` de GitHub CLI (flags comprobados con winget 1.30): por id exacto y del origen `winget` (no de la
 * Microsoft Store); los contratos se aceptan porque instalar ya lo ha pedido el usuario con el botón y, si no,
 * winget se quedaría preguntando. El instalador (MSI) es para toda la máquina: Windows pide permiso (UAC).
 */
export const WINGET_INSTALL_ARGS: readonly string[] = [
  'install',
  '--id',
  GH_WINGET_ID,
  '-e',
  '--source',
  'winget',
  '--accept-package-agreements',
  '--accept-source-agreements'
]

/** `gh auth login` por navegador para github.com, con git por https (flags comprobados con gh 2.106.1). */
export const GH_LOGIN_ARGS: readonly string[] = [
  'auth',
  'login',
  '--hostname',
  GITHUB_HOST,
  '--git-protocol',
  'https',
  '--web'
]

/** `gh auth status` de github.com, solo la cuenta activa, en JSON (nunca con `--show-token`). */
const AUTH_JSON_ARGS = ['auth', 'status', '--hostname', GITHUB_HOST, '--active', '--json', 'hosts']
/** Lo mismo en texto, para las versiones que no conocen `--json` (ni, quizá, `--active`). */
const AUTH_TEXT_ARGS = ['auth', 'status', '--hostname', GITHUB_HOST]

/** `gh --version`. */
export const VERSION_TIMEOUT_MS = 5_000
/** `gh auth status` mira la sesión en la API de GitHub (red). */
export const AUTH_TIMEOUT_MS = 15_000
/** Lo máximo que se guarda de cada salida. */
const MAX_OUTPUT = 256 * 1024
/** Largo máximo del detalle de un mensaje sacado de la salida de `gh`. */
const DETAIL_MAX = 300

// ---------- Entorno ----------

type EnvIn = Record<string, string | undefined>

/** Valor de una variable: primero con ese nombre exacto y, en Windows, sin distinguir mayúsculas. */
function envValue(env: EnvIn, name: string, win: boolean): string | undefined {
  const exact = env[name]
  if (exact !== undefined) return exact
  if (!win) return undefined
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) if (key.toLowerCase() === lower) return value
  return undefined
}

/** Copia sin valores undefined ni las variables de `drop` (sin distinguir mayúsculas). */
function copyEnv(base: EnvIn, drop: ReadonlySet<string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    if (typeof value !== 'string' || drop.has(key.toUpperCase())) continue
    env[key] = value
  }
  return env
}

/** Pone una variable quitando antes las que se llamen igual con otras mayúsculas (en Windows serían la misma). */
function setVar(env: Record<string, string>, name: string, value: string): void {
  const upper = name.toUpperCase()
  for (const key of Object.keys(env)) if (key.toUpperCase() === upper) delete env[key]
  env[name] = value
}

/**
 * Depuración (con `GH_DEBUG=api`, `gh` vuelca el tráfico HTTP, y en el inicio de sesión la respuesta trae el token):
 * nunca se hereda.
 */
const DEBUG_VARS = ['GH_DEBUG', 'DEBUG']

/** Lo que cambia la forma de la salida de una consulta (colores forzados, pager, otro host por defecto). */
const QUERY_DROP = new Set([...DEBUG_VARS, 'GH_FORCE_TTY', 'CLICOLOR_FORCE', 'GH_PAGER', 'PAGER', 'GH_HOST'])
const TERMINAL_DROP = new Set([...DEBUG_VARS, 'GH_PROMPT_DISABLED', 'GH_HOST'])

/**
 * Entorno de las consultas en segundo plano (`--version`, `auth status`, `config get`): el de la máquina (con
 * `GH_TOKEN` si lo hay: es lo que verán los agentes) sin depuración ni salidas forzadas, sin preguntas, sin colores,
 * sin avisos de versión nueva y sin la telemetría de `gh` (Orquesta no manda telemetría y estas órdenes no las pide
 * el usuario).
 */
export function ghQueryEnv(base: EnvIn): Record<string, string> {
  const env = copyEnv(base, QUERY_DROP)
  setVar(env, 'GH_PROMPT_DISABLED', '1')
  setVar(env, 'GH_NO_UPDATE_NOTIFIER', '1')
  setVar(env, 'GH_NO_EXTENSION_UPDATE_NOTIFIER', '1')
  setVar(env, 'GH_SPINNER_DISABLED', '1')
  setVar(env, 'NO_COLOR', '1')
  setVar(env, 'CLICOLOR', '0')
  setVar(env, 'GH_TELEMETRY', '0')
  return env
}

/**
 * Base del entorno de la terminal de «Iniciar sesión» (luego pasa por `buildPtyEnv` como las demás tareas): con
 * preguntas (la de git se contesta en la terminal), sin depuración y sin avisos ni telemetría de `gh`.
 */
export function ghTerminalEnv(base: EnvIn): Record<string, string> {
  const env = copyEnv(base, TERMINAL_DROP)
  setVar(env, 'GH_NO_UPDATE_NOTIFIER', '1')
  setVar(env, 'GH_NO_EXTENSION_UPDATE_NOTIFIER', '1')
  setVar(env, 'GH_TELEMETRY', '0')
  return env
}

/**
 * Una ruta como palabra para el lanzador de `GH_BROWSER`: `gh` lo parte como una shell (`shlex`: entre comillas
 * dobles, `\\` y `\"` son `\` y `"`).
 */
export function shlexQuote(word: string): string {
  return `"${word.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * Variables de la terminal de «Iniciar sesión» para que `gh`, al pulsar Enter, no abra un navegador en esta máquina:
 * la página la abre el visor en el suyo (`github:open-device`), que puede ser otro equipo (en esta, saldría una
 * pestaña repetida; en otra, un navegador que no ve nadie). `GH_BROWSER` es una orden que no hace nada: el propio
 * ejecutable del anfitrión en modo Node con `-e 0` (con Electron, con `ELECTRON_RUN_AS_NODE=1`, como el anfitrión).
 *
 * Comprobado con gh 2.106.1 sin iniciar sesión (`gh search repos … --web` con una configuración vacía y un token de
 * mentira): `GH_BROWSER` manda (`gh help environment`), gh parte la orden como una shell y le añade la URL como un
 * argumento más, sin pasar por ninguna shell; la orden sale con 0 sin escribir nada. Si fallara, `gh auth login` solo
 * lo avisa y sigue esperando la autorización (`internal/authflow/flow.go`). Nada de `cmd.exe /c rem`: cmd interpreta
 * los `&` de la URL (y con `/?` en ella, `rem` no la ignora).
 */
export function ghNoBrowserEnv(execPath: string, electron: boolean): Record<string, string> {
  const env: Record<string, string> = { GH_BROWSER: `${shlexQuote(execPath)} -e 0` }
  if (electron) env['ELECTRON_RUN_AS_NODE'] = '1'
  return env
}

// ---------- Localizar la CLI ----------

/** Dónde suele quedar `gh` aunque el PATH de este proceso aún no lo incluya (recién instalada). */
export function knownGhPaths(platform: NodeJS.Platform, env: EnvIn = {}): string[] {
  if (platform === 'win32') {
    const get = (name: string): string | undefined => envValue(env, name, true)?.trim() || undefined
    const userProfile = get('USERPROFILE')
    const localAppData = get('LOCALAPPDATA') ?? (userProfile ? win32.join(userProfile, 'AppData', 'Local') : undefined)
    const scoop = get('SCOOP') ?? (userProfile ? win32.join(userProfile, 'scoop') : undefined)
    const paths = [
      // MSI (winget, descarga de cli.github.com): para toda la máquina.
      win32.join(get('ProgramFiles') ?? 'C:\\Program Files', 'GitHub CLI', 'gh.exe'),
      'C:\\Program Files\\GitHub CLI\\gh.exe',
      win32.join(get('ProgramFiles(x86)') ?? 'C:\\Program Files (x86)', 'GitHub CLI', 'gh.exe'),
      // MSI solo para el usuario.
      localAppData ? win32.join(localAppData, 'Programs', 'GitHub CLI', 'gh.exe') : null,
      // winget con paquetes portables (enlaces).
      localAppData ? win32.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'gh.exe') : null,
      scoop ? win32.join(scoop, 'shims', 'gh.exe') : null,
      win32.join(get('ChocolateyInstall') ?? 'C:\\ProgramData\\chocolatey', 'bin', 'gh.exe')
    ]
    return [...new Set(paths.filter((p): p is string => p !== null))]
  }
  if (platform === 'darwin') return ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/opt/local/bin/gh']
  return ['/usr/bin/gh', '/usr/local/bin/gh', '/home/linuxbrew/.linuxbrew/bin/gh', '/snap/bin/gh']
}

export interface FindGhOptions {
  env?: EnvIn
  platform?: NodeJS.Platform
  exists?: (path: string) => boolean
}

/** Las entradas del PATH (en Windows la variable puede llamarse `Path`), sin comillas ni vacías. */
function pathDirs(env: EnvIn, win: boolean): string[] {
  const value = env.PATH ?? env.Path ?? env.path ?? (win ? envValue(env, 'PATH', true) : undefined) ?? ''
  return value
    .split(win ? ';' : ':')
    .map((dir) => dir.trim().replace(/^"|"$/g, ''))
    .filter((dir) => dir !== '')
}

function searchPath(env: EnvIn, win: boolean, name: string, exists: (path: string) => boolean): string | null {
  for (const dir of pathDirs(env, win)) {
    const candidate = win ? `${dir.replace(/[\\/]+$/, '')}\\${name}` : posix.join(dir, name)
    if (exists(candidate)) return candidate
  }
  return null
}

/**
 * Primero el PATH del entorno dado y luego las rutas conocidas. Null si no está. En Windows solo `gh.exe`: sin shell
 * no se puede lanzar un `.cmd`, y todas las formas de instalarla dejan un `.exe`.
 */
export function findGhCli(opts: FindGhOptions = {}): string | null {
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  const exists = opts.exists ?? existsSync
  const win = platform === 'win32'
  const found = searchPath(env, win, win ? 'gh.exe' : 'gh', exists)
  if (found) return found
  for (const known of knownGhPaths(platform, env)) if (exists(known)) return known
  return null
}

/**
 * ¿Existe, aunque sea un alias de ejecución de aplicaciones? `winget.exe` (en `WindowsApps`) es un punto de
 * reanálisis que `existsSync`/`stat` no pueden abrir (EACCES): `lstat` sí lo ve.
 */
export function existsOrAlias(path: string): boolean {
  if (existsSync(path)) return true
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

/** `winget.exe` (solo Windows): en el PATH o en `%LOCALAPPDATA%\Microsoft\WindowsApps`. Null si no hay winget. */
export function findWinget(opts: FindGhOptions = {}): string | null {
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  if (platform !== 'win32') return null
  const exists = opts.exists ?? existsOrAlias
  const found = searchPath(env, true, 'winget.exe', exists)
  if (found) return found
  const userProfile = envValue(env, 'USERPROFILE', true)?.trim()
  const localAppData =
    envValue(env, 'LOCALAPPDATA', true)?.trim() || (userProfile ? win32.join(userProfile, 'AppData', 'Local') : '')
  if (!localAppData) return null
  const alias = win32.join(localAppData, 'Microsoft', 'WindowsApps', 'winget.exe')
  return exists(alias) ? alias : null
}

/**
 * Solo para las CLIs de pruebas en una terminal: el `node` del PATH (`node.exe` en Windows). Electron en modo Node es
 * una aplicación de ventana en Windows y en una pseudoconsola (ConPTY) no saca nada por la terminal. Null si no hay.
 */
export function findNodeForTests(opts: FindGhOptions = {}): string | null {
  const env = opts.env ?? process.env
  const win = (opts.platform ?? process.platform) === 'win32'
  return searchPath(env, win, win ? 'node.exe' : 'node', opts.exists ?? existsSync)
}

/** ¿Es la CLI un script de Node (solo las de pruebas)? */
export function isNodeScript(cli: string): boolean {
  return /\.(mjs|cjs|js)$/i.test(cli)
}

// ---------- Comandos (puros) ----------

/** Lo que hay que lanzar: ejecutable, argumentos y variables que añadir al entorno (solo con un script de pruebas). */
export interface GhCommand {
  file: string
  args: string[]
  extraEnv: Record<string, string>
}

/** Un ejecutable tal cual; un script de pruebas, con Node (o Electron con `ELECTRON_RUN_AS_NODE=1`). */
export function commandFor(cli: string, args: readonly string[], nodePath: string = process.execPath): GhCommand {
  return isNodeScript(cli)
    ? { file: nodePath, args: [cli, ...args], extraEnv: { ELECTRON_RUN_AS_NODE: '1' } }
    : { file: cli, args: [...args], extraEnv: {} }
}

/** «Iniciar sesión» en GitHub (`gh auth login … --web`) con esa CLI, para una terminal auxiliar. */
export function ghLoginCommand(cli: string, nodePath?: string): GhCommand {
  return commandFor(cli, GH_LOGIN_ARGS, nodePath)
}

/**
 * «Instalar GitHub CLI» con winget (solo Windows). Null si no es Windows o no hay winget: la interfaz enlaza entonces
 * con `GITHUB_CLI_URL`. Después de instalar hay que volver a leer el Path del registro (`refreshWindowsPath`) para
 * que los agentes nuevos encuentren `gh`.
 */
export function ghInstallCommand(opts: {
  platform: NodeJS.Platform
  winget: string | null
  nodePath?: string
}): GhCommand | null {
  if (opts.platform !== 'win32' || !opts.winget) return null
  return commandFor(opts.winget, WINGET_INSTALL_ARGS, opts.nodePath)
}

// ---------- Analizadores (puros) ----------

/** Tokens de GitHub que pudieran colarse en un mensaje (`ghp_…`, `gho_…`, `github_pat_…`, 40 hex), tapados. */
export function redactTokens(text: string): string {
  return text
    .replace(/\b(?:gh[opusr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})/g, '[token oculto]')
    .replace(/\b[0-9a-f]{40}\b/gi, '[token oculto]')
}

/** Primera línea con texto, sin tokens y acotada: lo único de la salida de `gh` que llega a la interfaz. */
export function detailOf(text: string): string {
  const line = plainTerminalText(text)
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l !== '')
  if (!line) return ''
  const safe = redactTokens(line)
  return safe.length > DETAIL_MAX ? `${safe.slice(0, DETAIL_MAX - 1)}…` : safe
}

// OSC (título de la ventana, enlaces): hasta BEL o ST.
// eslint-disable-next-line no-control-regex
const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g
// eslint-disable-next-line no-control-regex
const CSI_SEQUENCE = /\x1b\[[0-?]*[ -/]*([@-~])/g
// Juegos de caracteres y otros ESC de dos bytes.
// eslint-disable-next-line no-control-regex
const OTHER_ESCAPES = /\x1b[()*+][0-9A-Za-z]|\x1b[78=>DEHMNOZc\\]/g
// Resto de controles (menos tabulador y salto).
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f]/g

/**
 * El texto de una salida de terminal. Las secuencias de color, borrado y modos desaparecen; las que mueven el cursor
 * (la consola de Windows las usa en vez de espacios y saltos) se cambian por un espacio, para no pegar palabras.
 * `\r\n` y `\r` pasan a `\n`. (`agents/buildArgs.ts` tiene otro `stripAnsi` que las quita todas.)
 */
export function plainTerminalText(text: string): string {
  return text
    .replace(OSC_SEQUENCE, '')
    .replace(CSI_SEQUENCE, (_whole, final: string) => ('mKJhlsu'.includes(final) ? '' : ' '))
    .replace(OTHER_ESCAPES, '')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARS, '')
}

/** `gh --version` → `2.106.1` (de `gh version 2.106.1 (2026-12-04)`). Null si no se reconoce. */
export function parseGhVersion(text: string): string | null {
  const clean = plainTerminalText(text)
  const match =
    /\bgh version v?([0-9A-Za-z][0-9A-Za-z.+~-]*)/i.exec(clean) ?? /\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/.exec(clean)
  return match ? match[1]!.slice(0, 100) : null
}

/** Una cuenta de `gh auth status` para github.com. */
export interface GhAuthEntry {
  state: 'success' | 'error' | 'timeout' | 'refresh-expired' | 'unknown'
  login: string | null
  /** ¿Es la activa? (las versiones de una sola cuenta no lo dicen: true). */
  active: boolean
  source: GithubSessionSource | null
  /** El fallo de la comprobación, ya sin tokens; null si no lo hay. */
  error: string | null
}

/** Lo que dice `gh auth status` de github.com: ninguna cuenta o la activa. */
export type GhAuthParse = { kind: 'none' } | { kind: 'entry'; entry: GhAuthEntry }

type Rec = Record<string, unknown>
const rec = (v: unknown): Rec | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : null)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** `tokenSource` → de dónde sale la sesión (sin rutas: solo el tipo). */
export function sessionSource(raw: string): GithubSessionSource | null {
  const s = raw.trim()
  if (s === '') return null
  if (/^keyring$/i.test(s)) return 'keyring'
  if (/^(?:GH|GITHUB)_(?:ENTERPRISE_)?TOKEN$/i.test(s)) return 'env'
  if (/oauth_token|hosts\.ya?ml/i.test(s)) return 'file'
  return null
}

function loginOrNull(value: string): string | null {
  const login = value.trim()
  return isGithubLogin(login) ? login : null
}

function entryState(raw: string): GhAuthEntry['state'] {
  switch (raw) {
    case 'success':
      return 'success'
    case 'error':
      return 'error'
    case 'timeout':
      return 'timeout'
    case 'refresh_expired':
      return 'refresh-expired'
    default:
      return 'unknown'
  }
}

/** La activa; si ninguna lo dice, la primera. */
function pickActive(entries: GhAuthEntry[]): GhAuthParse {
  if (entries.length === 0) return { kind: 'none' }
  return { kind: 'entry', entry: entries.find((e) => e.active) ?? entries[0]! }
}

/**
 * Convierte la salida de `gh auth status --json hosts`. Null si no tiene esa forma (otra versión o un fallo). Nunca
 * lanza. Solo mira github.com y nunca copia el token (con `--json` tampoco viene).
 */
export function parseAuthStatusJson(json: unknown): GhAuthParse | null {
  const hosts = rec(rec(json)?.hosts)
  if (!hosts) return null
  const list = hosts[GITHUB_HOST]
  if (list === undefined || list === null) return { kind: 'none' }
  if (!Array.isArray(list)) return null
  const entries: GhAuthEntry[] = []
  for (const item of list) {
    const r = rec(item)
    if (!r) continue
    const host = str(r.host)
    if (host !== '' && host !== GITHUB_HOST) continue
    const error = str(r.error).trim()
    entries.push({
      state: entryState(str(r.state)),
      login: loginOrNull(str(r.login)),
      active: r.active === true,
      source: sessionSource(str(r.tokenSource)),
      error: error === '' ? null : redactTokens(error)
    })
  }
  return pickActive(entries)
}

const HOST_RE = String.raw`([A-Za-z0-9.-]+\.[A-Za-z]{2,}|localhost)`
const LOGIN_RE = String.raw`(\S+)`
const SOURCE_RE = String.raw`(?:\s+\(([^)]*)\))?`

/** Líneas de cuenta del texto de `gh auth status`, de las versiones actuales a las antiguas. */
const TEXT_ENTRY_PATTERNS: Array<{ re: RegExp; state: GhAuthEntry['state']; login: boolean }> = [
  { re: new RegExp(String.raw`Logged in to ${HOST_RE} (?:account|as) ${LOGIN_RE}${SOURCE_RE}`), state: 'success', login: true },
  { re: new RegExp(String.raw`Failed to log in to ${HOST_RE} account ${LOGIN_RE}${SOURCE_RE}`), state: 'error', login: true },
  { re: new RegExp(String.raw`Failed to log in to ${HOST_RE} using token${SOURCE_RE}`), state: 'error', login: false },
  { re: new RegExp(String.raw`Timeout trying to log in to ${HOST_RE} account ${LOGIN_RE}${SOURCE_RE}`), state: 'timeout', login: true },
  { re: new RegExp(String.raw`Timeout trying to log in to ${HOST_RE} using token${SOURCE_RE}`), state: 'timeout', login: false },
  { re: new RegExp(String.raw`Token for ${HOST_RE} account ${LOGIN_RE}${SOURCE_RE} has expired`), state: 'refresh-expired', login: true },
  { re: new RegExp(String.raw`Refresh token for ${HOST_RE} account ${LOGIN_RE} was rejected`), state: 'refresh-expired', login: true },
  { re: new RegExp(String.raw`Refresh token for ${HOST_RE} was rejected`), state: 'refresh-expired', login: false },
  // Antes de 2.40: `X github.com: authentication failed` (token rechazado, sin login) y
  // `X github.com: api call failed: <error>` (no se pudo leer el login).
  { re: new RegExp(String.raw`^\s*\S*\s*${HOST_RE}: authentication failed`), state: 'error', login: false },
  { re: new RegExp(String.raw`^\s*\S*\s*${HOST_RE}: api call failed: (.*)$`), state: 'unknown', login: false }
]

/** Sin ninguna cuenta (todas las versiones). */
const NOT_LOGGED_IN = /not logged in|not logged into|not found among authenticated/i

/**
 * Convierte el texto de `gh auth status --hostname github.com` (stdout y stderr juntos). Null si no se reconoce nada
 * (ni cuentas ni el aviso de que no hay ninguna). Nunca lanza y nunca copia el token (sale enmascarado y se ignora).
 */
export function parseAuthStatusText(text: string): GhAuthParse | null {
  const entries: GhAuthEntry[] = []
  let current: GhAuthEntry | null = null
  let sawNone = false
  let sawOtherHost = false
  for (const line of plainTerminalText(text).split('\n')) {
    if (NOT_LOGGED_IN.test(line)) sawNone = true
    let matched = false
    for (const { re, state, login } of TEXT_ENTRY_PATTERNS) {
      const m = re.exec(line)
      if (!m) continue
      matched = true
      const host = m[1]!
      if (host !== GITHUB_HOST) {
        sawOtherHost = true
        current = null
        break
      }
      const legacyApiError = state === 'unknown'
      current = {
        state: legacyApiError ? 'error' : state,
        login: login ? loginOrNull(m[2]!) : null,
        active: true,
        source: sessionSource((login ? m[3] : legacyApiError ? '' : m[2]) ?? ''),
        error: legacyApiError ? redactTokens(m[2]!.trim()) || null : null
      }
      entries.push(current)
      break
    }
    if (matched || !current) continue
    const active = /^\s*-\s*Active account:\s*(true|false)\b/i.exec(line)
    if (active) current.active = active[1]!.toLowerCase() === 'true'
    const error = /^\s*-\s*Error:\s*(.+)$/i.exec(line)
    if (error) current.error = redactTokens(error[1]!.trim())
  }
  // Varias cuentas: la activa es la que lo dice; las de una sola cuenta no tienen esa línea (quedan como activas).
  const parsed = pickActive(entries.some((e) => e.active) ? entries : entries.map((e) => ({ ...e, active: true })))
  if (parsed.kind === 'entry') return parsed
  // Solo cuentas de otros hosts (GitHub Enterprise): en github.com no hay ninguna.
  return sawNone || sawOtherHost ? { kind: 'none' } : null
}

/** ¿Rechazó GitHub la sesión (y no es que no se pudiera preguntar)? */
export function isRejectedSession(error: string | null): boolean {
  // Sin detalle (versiones antiguas), `gh` la da por inválida.
  if (error === null) return true
  return /\bHTTP 401\b|bad credentials|token (?:is )?(?:invalid|expired|revoked)/i.test(error)
}

const NOT_INSTALLED_MESSAGE = 'No se encontró GitHub CLI (gh) en esta máquina.'
const NOT_LOGGED_IN_MESSAGE = 'GitHub CLI no tiene ninguna sesión de github.com.'

/** El estado para la interfaz a partir de lo que dijo `gh auth status`. */
export function statusFromAuth(parsed: GhAuthParse, version: string | null): GithubStatus {
  const base: GithubStatus = { installed: true, loggedIn: false, host: GITHUB_HOST }
  if (version) base.version = version
  if (parsed.kind === 'none') return { ...base, problem: 'not-logged-in', message: NOT_LOGGED_IN_MESSAGE }
  const { entry } = parsed
  const who: GithubStatus = { ...base }
  if (entry.login) who.login = entry.login
  if (entry.source) who.source = entry.source
  const account = entry.login
    ? `la sesión de @${entry.login}`
    : entry.source === 'env'
      ? 'el token de la variable de entorno'
      : 'la sesión'
  const detail = entry.error ? detailOf(entry.error) : ''
  const unverified = (why: string): GithubStatus => ({
    ...who,
    loggedIn: true,
    problem: 'unverified',
    message: `No se pudo comprobar ${account} con GitHub (${why}).${detail ? ` ${detail}` : ''}`.slice(0, 500)
  })
  switch (entry.state) {
    case 'success':
      return { ...who, loggedIn: true }
    case 'refresh-expired':
      return {
        ...who,
        problem: 'session-invalid',
        message: `${capitalize(account)} de GitHub caducó: vuelve a iniciar sesión.`
      }
    case 'timeout':
      return unverified('GitHub no respondió a tiempo')
    case 'error':
      if (isRejectedSession(entry.error)) {
        return {
          ...who,
          problem: 'session-invalid',
          message:
            entry.source === 'env'
              ? 'GitHub rechaza el token de la variable de entorno (GH_TOKEN o GITHUB_TOKEN).'
              : `GitHub rechaza ${account} (caducada o revocada): vuelve a iniciar sesión.`
        }
      }
      return unverified('¿sin conexión?')
    default:
      return unverified('respuesta inesperada')
  }
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// ---------- Inicio de sesión por navegador (puro) ----------

/** Código de un solo uso suelto (con un separador detrás: si está al final del texto, aún puede faltar un trozo). */
const DEVICE_CODE = /(?<![A-Za-z0-9-])([A-Z0-9]{4}-[A-Z0-9]{4})(?=[^A-Za-z0-9-])/g
/** URL https con un separador detrás (igual: al final del texto puede venir partida). */
const HTTPS_URL = /https:\/\/[^\s"'<>]+(?=[\s"'<>])/g

/** Las URLs válidas de una línea: solo https de github.com y de la página del dispositivo (no la de versión nueva). */
function deviceUrls(line: string): string[] {
  const urls: string[] = []
  for (const m of line.matchAll(HTTPS_URL)) {
    const url = githubHttpsUrl(m[0].replace(/[.,;:)\]]+$/, ''))
    if (url && /device/i.test(new URL(url).pathname)) urls.push(url)
  }
  return urls
}

/**
 * Código de un solo uso y página de lo que lleva impreso `gh auth login --web` (en una terminal, con colores y
 * secuencias de cursor, o sin ella). Cada campo es null hasta que aparece entero (al final de la salida, sin nada
 * detrás, aún puede faltar un trozo). Solo acepta páginas https de github.com. Prefiere el código de una línea que
 * hable de un código.
 */
export function parseDeviceLogin(output: string): GithubDeviceLogin {
  const lines = plainTerminalText(output).split('\n')
  let code: string | null = null
  let fallbackCode: string | null = null
  let url: string | null = null
  lines.forEach((line, i) => {
    // La última línea aún no ha terminado: sin salto detrás.
    const end = i < lines.length - 1 ? '\n' : ''
    // Lo de dentro de las URLs no cuenta como código.
    for (const m of `${line.replace(/https?:\/\/\S+/g, ' ')}${end}`.matchAll(DEVICE_CODE)) {
      const candidate = m[1]!
      if (!GITHUB_DEVICE_CODE_PATTERN.test(candidate)) continue
      if (!code && /code|c[oó]digo/i.test(line)) code = candidate
      fallbackCode ??= candidate
    }
    url ??= deviceUrls(`${line}${end}`)[0] ?? null
  })
  return { code: code ?? fallbackCode, url }
}

/** Lo que se guarda de la salida de un inicio de sesión para buscar el código y la página. */
const DEVICE_OUTPUT_MAX = 64 * 1024

/**
 * Para seguir la salida de la terminal de «Iniciar sesión» (`ProcHandlers.onData`): `push` devuelve lo encontrado
 * cuando cambia (y null si no hay nada nuevo). Lo primero que aparece se queda.
 */
export function createDeviceLoginWatcher(): {
  push(chunk: string): GithubDeviceLogin | null
  current(): GithubDeviceLogin
} {
  let output = ''
  let found: GithubDeviceLogin = { code: null, url: null }
  return {
    push(chunk) {
      if (found.code && found.url) return null
      if (output.length < DEVICE_OUTPUT_MAX) output += chunk.slice(0, DEVICE_OUTPUT_MAX - output.length)
      const next = parseDeviceLogin(output)
      const merged = { code: found.code ?? next.code, url: found.url ?? next.url }
      if (merged.code === found.code && merged.url === found.url) return null
      found = merged
      return { ...found }
    },
    current: () => ({ ...found })
  }
}

// ---------- Cliente ----------

export interface RunResult {
  /** Código de salida (null si terminó por una señal). */
  code: number | null
  stdout: string
  stderr: string
}

/**
 * Ejecuta sin shell, sin entrada y sin ventana. Se resuelve con cualquier código de salida (`auth status` sale con 1
 * cuando algo falla, con la explicación en la salida) y se rechaza si no arranca (`code: 'ENOENT'`, …) o si pasa del
 * tiempo (`timedOut: true`, y el proceso se mata).
 */
export type RunFn = (
  file: string,
  args: string[],
  options: { timeout: number; env: Record<string, string> }
) => Promise<RunResult>

export const defaultRun: RunFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    let child: ReturnType<typeof nodeSpawn>
    try {
      child = nodeSpawn(file, args, { env: options.env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      reject(error)
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const settle = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const timer = setTimeout(
      () =>
        settle(() => {
          child.kill()
          reject(Object.assign(new Error(`${file} no respondió a tiempo`), { timedOut: true }))
        }),
      options.timeout
    )
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk
    })
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < MAX_OUTPUT) stderr += chunk
    })
    child.once('error', (error) => settle(() => reject(error)))
    child.once('close', (code) => settle(() => resolve({ code, stdout, stderr })))
  })

export interface GithubOptions {
  run?: RunFn
  exists?: (path: string) => boolean
  /**
   * Entorno de la máquina (el de los agentes), cada vez: así, tras releer el Path del registro después de instalar,
   * se encuentra `gh`. Por defecto, `process.env`.
   */
  getEnv?: () => EnvIn | Promise<EnvIn>
  platform?: NodeJS.Platform
  /** `gh --version` y `gh config get`. Por defecto 5 s. */
  timeoutMs?: number
  /** `gh auth status` (va a la API de GitHub). Por defecto 15 s. */
  authTimeoutMs?: number
  /** Solo pruebas (`ORQUESTA_GH_CLI`): esta CLI en vez de buscarla; si el archivo no existe, no está instalada. */
  cliPath?: string
  /** Solo pruebas (`ORQUESTA_WINGET_CLI`): este winget en vez de buscarlo (igual: si no existe, no hay winget). */
  wingetPath?: string
  /** Con qué se ejecuta una CLI que es un script. Por defecto, `process.execPath`. */
  nodePath?: string
}

export interface GithubClient {
  /** La CLI de esta máquina; null si no está. */
  findCli(): Promise<string | null>
  /** Estado para la interfaz. Nunca lanza. Si ya hay una comprobación en marcha, espera a esa. */
  status(): Promise<GithubStatus>
  /** «Iniciar sesión» para la terminal auxiliar (con `ghTerminalEnv`); null si `gh` no está. */
  loginCommand(): Promise<GhCommand | null>
  /** «Instalar GitHub CLI» para la terminal auxiliar; null si no es Windows o no hay winget. */
  installCommand(): Promise<GhCommand | null>
}

function isTimeout(error: unknown): boolean {
  const e = error as { timedOut?: unknown; killed?: unknown; signal?: unknown } | null
  return e?.timedOut === true || e?.killed === true || e?.signal === 'SIGTERM'
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function errorDetail(error: unknown): string {
  return detailOf(String((error as Error | null)?.message ?? error))
}

function notInstalled(): GithubStatus {
  return { installed: false, loggedIn: false, host: GITHUB_HOST, problem: 'not-installed', message: NOT_INSTALLED_MESSAGE }
}

/** Instalada, aún sin sesión. */
function installed(version: string | null): GithubStatus {
  const status: GithubStatus = { installed: true, loggedIn: false, host: GITHUB_HOST }
  if (version) status.version = version
  return status
}

function failed(version: string | null, message: string): GithubStatus {
  return { ...installed(version), problem: 'error', message }
}

/** El primer objeto JSON de una salida (puede venir algo antes). */
function parseJsonOutput(stdout: string): unknown {
  const text = stdout.trim()
  const start = text.indexOf('{')
  if (start < 0) return undefined
  try {
    return JSON.parse(text.slice(start)) as unknown
  } catch {
    return undefined
  }
}

export function createGithub(opts: GithubOptions = {}): GithubClient {
  const run = opts.run ?? defaultRun
  const exists = opts.exists ?? existsSync
  const platform = opts.platform ?? process.platform
  const timeout = opts.timeoutMs ?? VERSION_TIMEOUT_MS
  const authTimeout = opts.authTimeoutMs ?? AUTH_TIMEOUT_MS
  const getEnv = async (): Promise<EnvIn> => (opts.getEnv ? await opts.getEnv() : process.env)

  const locate = (env: EnvIn): string | null => {
    if (opts.cliPath !== undefined) return exists(opts.cliPath) ? opts.cliPath : null
    return findGhCli({ env, platform, exists })
  }

  const exec = (cli: string, args: string[], env: EnvIn, ms: number): Promise<RunResult> => {
    const cmd = commandFor(cli, args, opts.nodePath)
    return run(cmd.file, cmd.args, { timeout: ms, env: { ...ghQueryEnv(env), ...cmd.extraEnv } })
  }

  /** El login guardado, sin red (`gh config get user`): solo cuando `auth status` no responde. */
  async function storedLogin(cli: string, env: EnvIn): Promise<string | null> {
    try {
      const r = await exec(cli, ['config', 'get', 'user', '--host', GITHUB_HOST], env, timeout)
      return r.code === 0 ? loginOrNull(r.stdout.split(/\r?\n/)[0] ?? '') : null
    } catch {
      return null
    }
  }

  async function check(): Promise<GithubStatus> {
    const env = await getEnv()
    const cli = locate(env)
    if (!cli) return notInstalled()

    let versionRun: RunResult
    try {
      versionRun = await exec(cli, ['--version'], env, timeout)
    } catch (error) {
      if (isMissing(error)) return notInstalled()
      if (isTimeout(error)) return failed(null, 'GitHub CLI no respondió a tiempo.')
      return failed(null, `No se pudo ejecutar GitHub CLI: ${errorDetail(error)}`)
    }
    const version = parseGhVersion(versionRun.stdout) ?? parseGhVersion(versionRun.stderr)
    if (versionRun.code !== 0 && !version) {
      const detail = detailOf(versionRun.stderr) || detailOf(versionRun.stdout)
      return failed(null, detail ? `GitHub CLI falló: ${detail}` : 'GitHub CLI falló.')
    }

    try {
      const json = await exec(cli, AUTH_JSON_ARGS, env, authTimeout)
      const fromJson = parseAuthStatusJson(parseJsonOutput(json.stdout))
      if (fromJson) return statusFromAuth(fromJson, version)
      // Versión sin `--json` (o sin `--active`): el texto de siempre.
      const text = await exec(cli, AUTH_TEXT_ARGS, env, authTimeout)
      const fromText = parseAuthStatusText(`${text.stdout}\n${text.stderr}`)
      if (fromText) return statusFromAuth(fromText, version)
      const detail = detailOf(text.stderr) || detailOf(text.stdout)
      return failed(
        version,
        detail
          ? `GitHub CLI devolvió algo que no se entiende: ${detail}`
          : 'GitHub CLI devolvió una respuesta que no se entiende.'
      )
    } catch (error) {
      if (isMissing(error)) return notInstalled()
      if (!isTimeout(error)) return failed(version, `No se pudo consultar GitHub CLI: ${errorDetail(error)}`)
      // Red colgada: al menos, la cuenta guardada.
      const login = await storedLogin(cli, env)
      if (!login) return failed(version, 'GitHub CLI no respondió a tiempo.')
      return {
        ...installed(version),
        loggedIn: true,
        login,
        problem: 'unverified',
        message: `No se pudo comprobar la sesión de @${login} con GitHub (no respondió a tiempo).`
      }
    }
  }

  let inFlight: Promise<GithubStatus> | null = null

  return {
    async findCli() {
      return locate(await getEnv())
    },
    status() {
      inFlight ??= check()
        .catch((error: unknown) => failed(null, `No se pudo consultar GitHub CLI: ${errorDetail(error)}`))
        .finally(() => {
          inFlight = null
        })
      return inFlight
    },
    async loginCommand() {
      const cli = locate(await getEnv())
      return cli ? ghLoginCommand(cli, opts.nodePath) : null
    },
    async installCommand() {
      // El de pruebas vale en cualquier sistema (los tests de Linux también lo usan).
      if (opts.wingetPath !== undefined) {
        const winget = exists(opts.wingetPath) ? opts.wingetPath : null
        return ghInstallCommand({ platform: 'win32', winget, nodePath: opts.nodePath })
      }
      return ghInstallCommand({ platform, winget: findWinget({ env: await getEnv(), platform }), nodePath: opts.nodePath })
    }
  }
}
