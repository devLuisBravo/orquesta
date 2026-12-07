// El visor se asegura de que el anfitrión de su carpeta de datos está en marcha y, si no, lo lanza aparte:
//
//   spawn(execPath, [hostScript, 'run', '--user-data-dir', userData], { ELECTRON_RUN_AS_NODE=1, detached, sin consola })
//
// y espera a que `host.lock` diga que escucha (`checkHostLock` → `live`). Desde `out/main/index.js`, `execPath` es
// `process.execPath` y `hostScript` es `join(__dirname, 'host.js')`.
//
// Dos visores a la vez: los dos lanzan, el segundo anfitrión choca con el pipe (`EADDRINUSE`) y sale con 0 sin
// cargar nada, y los dos ven el lock del primero. Por eso una salida con 0 no es un error: se sigue esperando.
//
// Un anfitrión que se está parando (lock `stopping` con su pid vivo) ya no escucha pero aún guarda `orquesta.json`:
// se espera a que salga o borre el lock (tope `stopWaitMs`, 35 s, por encima de los 30 s de su parada) y solo
// entonces se lanza otro. Si mientras tanto aparece uno escuchando (lo lanzó otro visor), vale ese.
//
// En Windows se lanza con `Start-Process` de PowerShell (`spawnWithoutHandles`): `spawn` de Node hace heredar al
// hijo todos los handles heredables del visor, y si a la ventana la lanzó otro proceso con su salida en pipes
// (Playwright, una terminal que la captura, CI), el anfitrión los tendría abiertos mientras viva y ese proceso no
// vería terminar nunca a la ventana.
//
// No usa Electron (todo llega por dependencias, para probarlo sin procesos reales).

import { spawn as nodeSpawn } from 'node:child_process'
import type { SpawnOptions } from 'node:child_process'
import { win32 } from 'node:path'
import { checkHostLock as realCheckHostLock } from '../host/hostLock'
import type { HostLock, HostLockState } from '../host/hostLock'
import { hostLogPaths } from '../host/hostLog'

export const HOST_START_TIMEOUT_MS = 15_000
export const HOST_POLL_INTERVAL_MS = 100
/** Lo que se espera a que salga un anfitrión que se está parando (su parada tiene un tope de 30 s). */
export const HOST_STOP_WAIT_MS = 35_000

/** Lo que el lanzador usa del proceso hijo. */
export interface LaunchedChild {
  readonly pid?: number
  unref(): void
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
}

export interface HostLauncherDeps {
  checkHostLock(userDataDir: string): Promise<HostLockState>
  spawn(command: string, args: readonly string[], options: SpawnOptions): LaunchedChild
  now(): number
  sleep(ms: number): Promise<void>
  /** Entorno base del anfitrión (se le añade `ELECTRON_RUN_AS_NODE=1`). */
  env: NodeJS.ProcessEnv
}

export interface EnsureHostOptions {
  /** Carpeta de datos (absoluta) del anfitrión. */
  userDataDir: string
  /** Ejecutable con el que correr el anfitrión (Electron en modo Node). */
  execPath: string
  /** `out/main/host.js`. */
  hostScript: string
  /** Cuánto esperar a que escuche. */
  timeoutMs?: number
  /** Cuánto esperar, antes de lanzar otro, a que salga uno que se está parando. */
  stopWaitMs?: number
  pollIntervalMs?: number
  deps?: Partial<HostLauncherDeps>
}

export interface EnsuredHost {
  lock: HostLock
  /** true si hubo que lanzarlo (aunque al final escuche el de otro visor que lo lanzó a la vez). */
  launched: boolean
}

/** El anfitrión no llegó a escuchar. `logPath` es donde mirar por qué. */
export class HostLaunchError extends Error {
  override readonly name = 'HostLaunchError'

  constructor(
    message: string,
    readonly logPath: string,
    readonly exitCode: number | null = null,
    readonly signal: NodeJS.Signals | null = null
  ) {
    super(message)
  }
}

/** Un argumento en la línea de órdenes de Windows (las reglas de `CommandLineToArgvW` y del CRT). */
export function quoteWindowsArg(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg
  // Las barras antes de una comilla (o del final) se doblan; la comilla se escapa.
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

/** Script de PowerShell que lanza `command args` sin heredar handles y sin ventana. */
export function startProcessScript(command: string, args: readonly string[]): string {
  const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`
  const commandLine = args.map(quoteWindowsArg).join(' ')
  return [
    "$ErrorActionPreference = 'Stop'",
    // Si Orquesta se abrió desde PowerShell 7, su PSModulePath llega hasta aquí y Windows PowerShell podría cargar
    // el Microsoft.PowerShell.Management de PS7 (como pasó con Expand-Archive en update.ps1): se carga el propio,
    // con una ruta literal (sin Join-Path, que es de ese mismo módulo).
    `try { Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Management\\Microsoft.PowerShell.Management.psd1" -Force } catch {}`,
    `Start-Process -FilePath ${literal(command)}${commandLine ? ` -ArgumentList ${literal(commandLine)}` : ''} -WindowStyle Hidden`
  ].join('\n')
}

export interface SpawnWithoutHandlesDeps {
  spawn(command: string, args: readonly string[], options: SpawnOptions): LaunchedChild
  /** `%SystemRoot%` (para la ruta de `powershell.exe`). */
  systemRoot: string
}

/**
 * Lanza `command args` (Windows) con `Start-Process`, que usa ShellExecute y no hereda handles. El entorno es el de
 * `options.env` (el de PowerShell pasa al proceso que lanza); `detached` y `stdio` no aplican. Cuesta lo que tarda
 * PowerShell en arrancar (~0,5 s), solo cuando hay que lanzar el anfitrión. El proceso devuelto es PowerShell: sale
 * con 0 en cuanto el anfitrión está lanzado (para `ensureHost`, como un anfitrión que se encontró otro escuchando:
 * sigue esperando al lock; si el anfitrión cae al arrancar, lo dice el tope de espera con la ruta de su log) y con
 * otro código si no lo pudo lanzar.
 */
export function spawnWithoutHandles(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
  deps: SpawnWithoutHandlesDeps = {
    spawn: (c, a, o) => nodeSpawn(c, [...a], o),
    systemRoot: process.env['SystemRoot'] ?? 'C:\\Windows'
  }
): LaunchedChild {
  const script = startProcessScript(command, args)
  const powershell = win32.join(deps.systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return deps.spawn(
    powershell,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { env: options.env, windowsHide: true, stdio: 'ignore' }
  )
}

const defaultDeps: HostLauncherDeps = {
  checkHostLock: (userDataDir) => realCheckHostLock(userDataDir),
  spawn: (command, args, options) =>
    process.platform === 'win32' ? spawnWithoutHandles(command, args, options) : nodeSpawn(command, [...args], options),
  now: () => Date.now(),
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  env: process.env
}

type ChildEnd = { kind: 'exit'; code: number | null; signal: NodeJS.Signals | null } | { kind: 'error'; error: Error }

/** Devuelve el anfitrión que escucha en esa carpeta de datos; si no hay, lo lanza y espera a que escuche. */
export async function ensureHost(options: EnsureHostOptions): Promise<EnsuredHost> {
  const deps: HostLauncherDeps = { ...defaultDeps, ...options.deps }
  const timeoutMs = options.timeoutMs ?? HOST_START_TIMEOUT_MS
  const pollIntervalMs = options.pollIntervalMs ?? HOST_POLL_INTERVAL_MS
  const logPath = hostLogPaths(options.userDataDir).file

  let current = await deps.checkHostLock(options.userDataDir)
  if (current.state === 'stopping') {
    current = await waitWhileStopping(options.userDataDir, deps, options.stopWaitMs ?? HOST_STOP_WAIT_MS, pollIntervalMs)
  }
  if (current.state === 'live') return { lock: current.lock, launched: false }

  const deadline = deps.now() + timeoutMs
  let ended: ChildEnd | null = null
  let child: LaunchedChild
  try {
    child = deps.spawn(options.execPath, [options.hostScript, 'run', '--user-data-dir', options.userDataDir], {
      env: { ...deps.env, ELECTRON_RUN_AS_NODE: '1' },
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    })
  } catch (error) {
    throw new HostLaunchError(`No se pudo lanzar el anfitrión: ${messageOf(error)}`, logPath)
  }
  child.once('exit', (code, signal) => {
    ended ??= { kind: 'exit', code, signal }
  })
  child.once('error', (error) => {
    ended ??= { kind: 'error', error }
  })
  // Que el visor pueda cerrarse sin esperar al anfitrión: sigue vivo por su cuenta.
  child.unref()

  for (;;) {
    const state = await deps.checkHostLock(options.userDataDir)
    if (state.state === 'live') return { lock: state.lock, launched: true }
    const end = ended as ChildEnd | null
    if (end?.kind === 'error') {
      throw new HostLaunchError(`No se pudo lanzar el anfitrión: ${end.error.message}`, logPath)
    }
    // Con 0, otro anfitrión ya tenía la carpeta (lo lanzó otro visor a la vez): se espera a su lock.
    if (end?.kind === 'exit' && end.code !== 0) {
      const how = end.code === null ? `por la señal ${end.signal ?? '?'}` : `con código ${end.code}`
      throw new HostLaunchError(`El anfitrión terminó ${how} sin llegar a escuchar. Mira ${logPath}.`, logPath, end.code, end.signal)
    }
    if (deps.now() >= deadline) {
      throw new HostLaunchError(
        `El anfitrión no respondió en ${Math.round(timeoutMs / 1000)} s. Mira ${logPath}.`,
        logPath,
        end?.kind === 'exit' ? end.code : null
      )
    }
    await deps.sleep(pollIntervalMs)
  }
}

/**
 * Espera a que el anfitrión que se está parando salga o borre el lock, o a que pase el tope. Devuelve el último
 * estado visto (con el tope, aún `stopping`: se lanza otro igualmente).
 */
async function waitWhileStopping(
  userDataDir: string,
  deps: HostLauncherDeps,
  stopWaitMs: number,
  pollIntervalMs: number
): Promise<HostLockState> {
  const deadline = deps.now() + stopWaitMs
  for (;;) {
    await deps.sleep(pollIntervalMs)
    const state = await deps.checkHostLock(userDataDir)
    if (state.state !== 'stopping' || deps.now() >= deadline) return state
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
