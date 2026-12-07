// El anfitrión como proceso propio, sin ventana (`host/main.ts` lo conecta con `process`): argumentos, orden de
// arranque y parada ordenada. Aquí no se escuchan señales ni se sale del proceso: crear el anfitrión, escuchar y
// salir llegan por dependencias, para poder probarlo.
//
// Arranque: `createHost` → servidor local (pipe; escribe `host.lock`) → `host.start()` (carga `orquesta.json`).
// - Si el pipe ya es de otro anfitrión con la misma carpeta (`EADDRINUSE`), se sale con 0 sin `start()`: serían dos
//   escritores de `orquesta.json`.
// - Los `inv` que lleguen antes de que `start()` termine esperan a que termine (también el `welcome`, que pide
//   `hostInfo`): nada se atiende con el anfitrión sin cargar.
// - Las peticiones de permiso solo se retienen con algún visor conectado; al irse el último, vuelven a la terminal.
//
// Parada (una sola, idempotente): cerrar el servidor local (borra el lock) → `host.shutdown()` (agentes «de la
// última vez», servidores y tareas cerrados, `orquesta.json` guardado) → salir con el código más alto pedido.

import { posix, win32 } from 'node:path'
import type { Host, HostOptions, HostRuntime } from './createHost'
import type { HostDispatch } from './dispatch'
import type { LocalHostServer, LocalHostServerOptions } from './hostServer'

// ── Argumentos ──────────────────────────────────────────────────────────────────────────────────────────────

export const HOST_USAGE = 'Uso: host.js run --user-data-dir <carpeta absoluta>'

export type HostArgs = { ok: true; command: 'run'; userDataDir: string } | { ok: false; error: string }

const USER_DATA_FLAG = '--user-data-dir'

/** Argumentos tras el script (`process.argv.slice(2)`): `run` y `--user-data-dir <dir>` o `--user-data-dir=<dir>`. */
export function parseHostArgs(argv: readonly string[], platform: NodeJS.Platform = process.platform): HostArgs {
  let command: string | null = null
  let userDataDir: string | null = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    let value: string | undefined
    if (arg === USER_DATA_FLAG) {
      value = argv[++i]
      if (value === undefined) return { ok: false, error: `Falta la carpeta después de ${USER_DATA_FLAG}.` }
    } else if (arg.startsWith(`${USER_DATA_FLAG}=`)) {
      value = arg.slice(USER_DATA_FLAG.length + 1)
    } else if (arg.startsWith('-')) {
      return { ok: false, error: `Opción desconocida: ${arg}` }
    } else if (command === null) {
      command = arg
      continue
    } else {
      return { ok: false, error: `Argumento de más: ${arg}` }
    }
    if (userDataDir !== null) return { ok: false, error: `${USER_DATA_FLAG} está repetido.` }
    userDataDir = value
  }
  if (command === null) return { ok: false, error: 'Falta la orden (run).' }
  if (command !== 'run') return { ok: false, error: `Orden desconocida: ${command}` }
  if (!userDataDir) return { ok: false, error: `Falta ${USER_DATA_FLAG}.` }
  const path = platform === 'win32' ? win32 : posix
  if (!path.isAbsolute(userDataDir)) {
    return { ok: false, error: `La carpeta de datos tiene que ser una ruta absoluta: ${userDataDir}` }
  }
  return { ok: true, command: 'run', userDataDir: path.resolve(userDataDir) }
}

// ── Proceso ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Tope de la parada ordenada: pasado, se sale igualmente (con código 1 si no había otro peor). */
export const STOP_TIMEOUT_MS = 30_000

export interface HostProcessOptions {
  userDataDir: string
  appVersion: string
  runtime: HostRuntime
  execPath: string
  stopTimeoutMs?: number
}

export interface HostProcessDeps {
  createHost(options: HostOptions): Host
  startLocalHostServer(options: LocalHostServerOptions): Promise<LocalHostServer>
  /** Vacía el log y termina el proceso con ese código. */
  exit(code: number): void | Promise<void>
}

export interface HostProcess {
  /**
   * Arranca (ver el orden arriba). Se resuelve al quedar atendiendo o al decidir salir (otro anfitrión, error):
   * en ese caso la parada ya está en marcha.
   */
  run(): Promise<void>
  /**
   * Parada ordenada. Idempotente: la primera llamada la empieza y las siguientes solo pueden subir el código de
   * salida (p. ej. un error no capturado a mitad de la parada sale con 1).
   */
  stop(code: number, reason: string): Promise<void>
  /** Visores conectados con el saludo aceptado. */
  readonly viewerCount: number
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined
}

export function createHostProcess(options: HostProcessOptions, deps: HostProcessDeps): HostProcess {
  const stopTimeoutMs = options.stopTimeoutMs ?? STOP_TIMEOUT_MS
  let host: Host | null = null
  let viewers = 0
  let exitCode = 0
  let listening: Promise<LocalHostServer> | null = null
  let starting: Promise<void> | null = null
  let stopping: Promise<void> | null = null
  let markStarted: () => void = () => undefined
  /** Se resuelve cuando `host.start()` termina: los `inv` esperan a esto. */
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })

  function onViewerCountChange(count: number): void {
    viewers = count
    // Sin nadie que pueda responder, lo retenido vuelve a decidirse en la terminal.
    if (count === 0) host?.releaseHeldRequests()
  }

  async function run(): Promise<void> {
    if (host || stopping) return
    const created = deps.createHost({
      userDataDir: options.userDataDir,
      appVersion: options.appVersion,
      runtime: options.runtime,
      execPath: options.execPath,
      canHoldRequests: () => viewers > 0,
      requestStop: () => void stop(0, 'host:stop')
    })
    host = created
    // Lo mismo que el anfitrión, pero sus canales con respuesta esperan a que esté cargado.
    const dispatch = (async (channel: string, args: readonly unknown[], scope: Parameters<HostDispatch>[2]) => {
      await started
      return created.dispatch(channel, args, scope)
    }) as HostDispatch

    listening = deps.startLocalHostServer({
      host: { ...created, dispatch },
      userDataDir: options.userDataDir,
      hostVersion: options.appVersion,
      onViewerCountChange
    })
    let local: LocalHostServer
    try {
      local = await listening
    } catch (error) {
      if (errorCode(error) === 'EADDRINUSE') {
        console.info('[host] Ya hay un anfitrión con esta carpeta de datos: este sale sin cargar nada.')
        void stop(0, 'otro anfitrión')
      } else {
        console.error('[host] No se pudo escuchar en el endpoint local:', error)
        void stop(1, 'sin endpoint')
      }
      return
    }
    if (stopping) return
    console.info(`[host] Escuchando en ${local.endpoint} (pid ${local.lock.pid}, versión ${options.appVersion}).`)

    starting = created.start()
    try {
      await starting
    } catch (error) {
      console.error('[host] No se pudo arrancar:', error)
      void stop(1, 'arranque')
      return
    }
    markStarted()
    if (!stopping) console.info('[host] Listo.')
  }

  function stop(code: number, reason: string): Promise<void> {
    exitCode = Math.max(exitCode, code)
    if (stopping) return stopping
    console.info(`[host] Parando (${reason})…`)
    // Si algo se atasca (un agente que no sale, un disco lento), se sale igualmente.
    const timer = setTimeout(() => {
      console.error(`[host] La parada tarda más de ${stopTimeoutMs} ms: se sale ya.`)
      void deps.exit(Math.max(exitCode, 1))
    }, stopTimeoutMs)
    stopping = (async () => {
      // 1. Nadie más entra y se borra el lock: un visor que llegue ahora lanzará otro anfitrión.
      const local = await listening?.catch(() => null)
      try {
        await local?.close()
      } catch (error) {
        console.error('[host] Error al cerrar el servidor local:', error)
      }
      // 2. Solo si llegó a cargar `orquesta.json` (si no, no hay nada suyo que cerrar ni guardar).
      if (starting && host) {
        await starting.catch(() => undefined)
        try {
          await host.shutdown()
        } catch (error) {
          console.error('[host] Error al cerrar el anfitrión:', error)
        }
      }
      clearTimeout(timer)
      console.info(`[host] Parado (código ${exitCode}).`)
      await deps.exit(exitCode)
    })()
    return stopping
  }

  return {
    run,
    stop,
    get viewerCount() {
      return viewers
    }
  }
}
