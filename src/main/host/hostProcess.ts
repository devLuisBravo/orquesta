// El anfitrión como proceso propio, sin ventana (`host/main.ts` lo conecta con `process`): argumentos, orden de
// arranque, parada ordenada y apagado por inactividad. Aquí no se escuchan señales ni se sale del proceso: crear
// el anfitrión, escuchar y salir llegan por dependencias, para poder probarlo.
//
// Arranque: `createHost` → servidor local (pipe; escribe `host.lock`) → red (registro de seguridad, dispositivos,
// códigos y Tailscale: `network.ts`) → arranque con el sistema de `host.json` (`autostart/hostFlag.ts`) →
// `host.start()` (carga `orquesta.json` y reanuda los agentes que seguían vivos al parar para actualizar) → escucha
// por Tailscale, si `host.json` la tiene activada.
// - Si el pipe ya es de otro anfitrión con la misma carpeta (`EADDRINUSE`), se sale con 0 sin `start()` ni abrir la
//   red: serían dos escritores de `orquesta.json` y de `devices.json`.
// - Si la red no se puede abrir, el anfitrión sigue sin ella (sus canales responden que no está disponible).
// - Los `inv` que lleguen antes de que `start()` termine esperan a que termine (también el `welcome`, que pide
//   `hostInfo`): nada se atiende con el anfitrión sin cargar.
// - Las peticiones de permiso solo se retienen con algún visor conectado; al irse el último, vuelven a la terminal.
//
// Parada (una sola, idempotente):
// 1. Sin escucha por Tailscale; lock marcado «parando», sin escuchar y sin conexiones: un visor que llegue ahora
//    espera (`ensureHost`).
// 2. `host.shutdown()`: agentes «de la última vez» (o apuntados para reanudarlos, si se para para actualizar),
//    servidores y tareas cerrados, `orquesta.json` guardado. Después, `devices.json` y el registro de seguridad.
// 3. Fuera el lock (si sigue siendo suyo): ahora sí puede arrancar otro anfitrión.
// 4. Salir con el código más alto pedido.
//
// Apagado por inactividad (decisión 3): sin visores durante `idleShutdownMs` (10 min), sin agentes ni servidores
// en marcha, sin arranque con el sistema (`autostart` de `host.json`) y sin la escucha por Tailscale activada (otros
// equipos esperan poder entrar), parada ordenada con 0. Con trabajo vivo, se vuelve a mirar pasado otro tanto. Un
// visor que conecta lo cancela.

import { posix, win32 } from 'node:path'
import type { HostStopOptions } from '@shared/types'
import { BUILD_ID } from '../buildInfo'
import type { AutostartFlag } from './autostart/hostFlag'
import type { Host, HostOptions, HostRuntime } from './createHost'
import type { HostDispatch } from './dispatch'
import { MACHINE_ICON_UNAVAILABLE_MESSAGE, MACHINE_RENAME_UNAVAILABLE_MESSAGE } from './handlers'
import type { LocalHostServer, LocalHostServerOptions } from './hostServer'
import type { HostNetwork, HostNetworkOptions } from './network'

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

// ── Inactividad ─────────────────────────────────────────────────────────────────────────────────────────────

/** Sin visores, cuánto se espera antes de mirar si el anfitrión se apaga solo. */
export const IDLE_SHUTDOWN_MS = 10 * 60_000
/** Variable de entorno que lo cambia (los e2e la ponen corta). `host/main.ts` la lee y la quita. */
export const IDLE_SHUTDOWN_ENV = 'ORQUESTA_HOST_IDLE_MS'

/** Milisegundos de `ORQUESTA_HOST_IDLE_MS`: un entero positivo; cualquier otra cosa, el valor por defecto. */
export function idleShutdownMsFromEnv(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const ms = Number(value)
  return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined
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
  /** Sin visores, tras cuánto se mira si apagarse (y cada cuánto se vuelve a mirar). Omitido, 10 min. */
  idleShutdownMs?: number
  /** Compilación (lock, `welcome` y `host:status`). Omitida = la de este build. */
  buildId?: string
  /** Solo pruebas (`ORQUESTA_TAILSCALE_CLI`): la CLI de Tailscale. */
  tailscaleCli?: string
  /** Solo pruebas (`ORQUESTA_GH_CLI`): la CLI de GitHub. */
  githubCli?: string
  /** Solo pruebas (`ORQUESTA_WINGET_CLI`): el winget con el que se instala GitHub CLI. */
  wingetCli?: string
  /** Solo pruebas (`ORQUESTA_FAKE_AVAILABILITY`): la disponibilidad falsa de ese archivo, sin tocar el sistema. */
  availabilityFake?: string
}

export interface HostProcessDeps {
  createHost(options: HostOptions): Host
  startLocalHostServer(options: LocalHostServerOptions): Promise<LocalHostServer>
  /**
   * Abre la red (registro de seguridad, dispositivos, códigos, Tailscale y escucha TCP sobre el servidor local).
   * Omitida: sin red (los tests de este archivo y los canales responden que no está disponible).
   */
  openNetwork?(options: HostNetworkOptions): Promise<HostNetwork>
  /** Vacía el log y termina el proceso con ese código. */
  exit(code: number): void | Promise<void>
  /**
   * Lee el arranque con el sistema de `host.json` (canales `autostart:get`/`autostart:set`). Omitido: sin él
   * (los canales responden que no está disponible).
   */
  openAutostart?(userDataDir: string): Promise<Pick<AutostartFlag, 'enabled' | 'get' | 'set'>>
  /**
   * ¿Arranca este anfitrión con el sistema? Entonces no se apaga solo por quedarse sin visores. Omitido, lo que diga
   * `openAutostart` (y sin él, false).
   */
  isAutostartEnabled?(): boolean
}

export interface HostProcess {
  /**
   * Arranca (ver el orden arriba). Se resuelve al quedar atendiendo o al decidir salir (otro anfitrión, error):
   * en ese caso la parada ya está en marcha.
   */
  run(): Promise<void>
  /**
   * Parada ordenada. Idempotente: la primera llamada la empieza y las siguientes solo pueden subir el código de
   * salida (p. ej. un error no capturado a mitad de la parada sale con 1) o pedir `forUpdate` mientras no se haya
   * llegado a `host.shutdown()`.
   */
  stop(code: number, reason: string, options?: HostStopOptions): Promise<void>
  /** Visores conectados con el saludo aceptado. */
  readonly viewerCount: number
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined
}

/** «10 min», «1,5 s»: para el log. */
function describeMs(ms: number): string {
  if (ms >= 60_000) return `${(ms / 60_000).toLocaleString('es-ES', { maximumFractionDigits: 1 })} min`
  return `${(ms / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1 })} s`
}

export function createHostProcess(options: HostProcessOptions, deps: HostProcessDeps): HostProcess {
  const stopTimeoutMs = options.stopTimeoutMs ?? STOP_TIMEOUT_MS
  const idleMs = options.idleShutdownMs ?? IDLE_SHUTDOWN_MS
  const buildId = options.buildId ?? BUILD_ID
  /** El arranque con el sistema, una vez leído (null si no hay o no se pudo leer). */
  let autostart: Pick<AutostartFlag, 'enabled' | 'get' | 'set'> | null = null
  const isAutostartEnabled = deps.isAutostartEnabled ?? (() => autostart?.enabled ?? false)
  let host: Host | null = null
  let viewers = 0
  let exitCode = 0
  let forUpdate = false
  let listening: Promise<LocalHostServer> | null = null
  /** El servidor local, ya escuchando (para cambiar el nombre y el icono de la máquina en `host.json` y `welcome`). */
  let localServer: LocalHostServer | null = null
  /** La red, una vez abierta (null si no hay o no se pudo abrir). */
  let network: HostNetwork | null = null
  let networkOpening: Promise<HostNetwork | null> | null = null
  let starting: Promise<void> | null = null
  let stopping: Promise<void> | null = null
  let idleTimer: NodeJS.Timeout | null = null
  /** Ya se anotó en este periodo sin visores que no se apaga porque hay trabajo (para no repetirlo cada vez). */
  let idleBusyLogged = false
  let markStarted: () => void = () => undefined
  /** Se resuelve cuando `host.start()` termina: los `inv` esperan a esto. */
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })

  function onViewerCountChange(count: number): void {
    viewers = count
    if (count > 0) {
      clearIdleTimer()
      idleBusyLogged = false
      return
    }
    // Sin nadie que pueda responder, lo retenido vuelve a decidirse en la terminal.
    host?.releaseHeldRequests()
    armIdleTimer()
  }

  function armIdleTimer(): void {
    if (idleTimer || stopping || viewers > 0) return
    idleTimer = setTimeout(checkIdle, idleMs)
    idleTimer.unref()
  }

  function clearIdleTimer(): void {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
  }

  function checkIdle(): void {
    idleTimer = null
    if (stopping || viewers > 0) return
    // Con arranque con el sistema no se apaga; se sigue mirando por si se desactiva.
    if (isAutostartEnabled()) {
      armIdleTimer()
      return
    }
    // Con la escucha por Tailscale activada, otros equipos tienen que poder entrar: tampoco.
    if (network?.listenEnabled) {
      if (!idleBusyLogged) console.info('[host] Sin visores, pero con la escucha por Tailscale activada: sigue.')
      idleBusyLogged = true
      armIdleTimer()
      return
    }
    if (host?.hasLiveWork()) {
      if (!idleBusyLogged) console.info('[host] Sin visores, pero con agentes o servidores en marcha: sigue.')
      idleBusyLogged = true
      armIdleTimer()
      return
    }
    console.info(`[host] Sin visores ni trabajo en ${describeMs(idleMs)}: se apaga solo.`)
    void stop(0, 'inactividad')
  }

  async function run(): Promise<void> {
    if (host || stopping) return
    const startedAt = new Date().toISOString()
    const created = deps.createHost({
      userDataDir: options.userDataDir,
      appVersion: options.appVersion,
      runtime: options.runtime,
      execPath: options.execPath,
      buildId,
      processStatus: { startedAt, viewers: () => viewers },
      canHoldRequests: () => viewers > 0,
      requestStop: (stopOptions) =>
        void stop(0, stopOptions.forUpdate ? 'host:stop para actualizar' : 'host:stop', stopOptions),
      network: () => network,
      autostart: () => autostart,
      // El relé de Assist: por los visores conectados a este anfitrión (locales y por Tailscale).
      relay: () => localServer?.server ?? null,
      // La identidad de `host.json` (la lee el servidor local al escuchar): para las copias en GitHub.
      identity: () => (localServer ? { machineId: localServer.identity.machineId, name: localServer.identity.name } : null),
      renameMachine: (name) => {
        if (!localServer) return Promise.reject(new Error(MACHINE_RENAME_UNAVAILABLE_MESSAGE))
        return localServer.rename(name)
      },
      setMachineIcon: (icon) => {
        if (!localServer) return Promise.reject(new Error(MACHINE_ICON_UNAVAILABLE_MESSAGE))
        return localServer.setIcon(icon)
      },
      ...(options.githubCli !== undefined ? { githubCli: options.githubCli } : {}),
      ...(options.wingetCli !== undefined ? { wingetCli: options.wingetCli } : {}),
      ...(options.availabilityFake !== undefined ? { availabilityFake: options.availabilityFake } : {})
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
      buildId,
      startedAt,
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
    localServer = local
    if (stopping) return
    console.info(
      `[host] Escuchando en ${local.endpoint} (pid ${local.lock.pid}, versión ${options.appVersion}, compilación ${buildId}).`
    )

    // Con el endpoint ya suyo (si no, otro anfitrión tendría `devices.json` y el registro de seguridad).
    const openNetwork = deps.openNetwork
    if (openNetwork) {
      networkOpening = openNetwork({
        userDataDir: options.userDataDir,
        emit: (channel, payload) => created.emit(channel, payload),
        server: local.server,
        setLockTcp: (tcp) => local.setTcp(tcp),
        tailscaleCli: options.tailscaleCli
      }).catch((error: unknown) => {
        console.error('[host] No se pudo preparar la conexión con otros equipos; sigue sin ella:', error)
        return null
      })
      network = await networkOpening
      if (stopping) return
    }

    // También con el endpoint ya suyo: `autostart:set` escribe en `host.json`.
    if (deps.openAutostart) {
      autostart = await deps.openAutostart(options.userDataDir).catch((error: unknown) => {
        console.error('[host] No se pudo leer el arranque con el sistema; sigue sin él:', error)
        return null
      })
      if (stopping) return
      if (autostart?.enabled) console.info('[host] Arranca con el sistema: sin visores, no se apaga solo.')
    }

    starting = created.start()
    try {
      await starting
    } catch (error) {
      console.error('[host] No se pudo arrancar:', error)
      void stop(1, 'arranque')
      return
    }
    markStarted()
    if (stopping) return
    // En el mismo turno que `markStarted`: un `listen:get` que esperaba ya ve la escucha en marcha (va en su cola).
    network?.start()
    console.info('[host] Listo.')
    // Lanzado por un visor que no llegó a conectar (o a mano): también se apaga solo.
    armIdleTimer()
  }

  function stop(code: number, reason: string, stopOptions: HostStopOptions = {}): Promise<void> {
    exitCode = Math.max(exitCode, code)
    // Mientras no se haya llegado a `host.shutdown()`, una petición para actualizar aún cuenta.
    if (stopOptions.forUpdate) forUpdate = true
    if (stopping) return stopping
    clearIdleTimer()
    console.info(`[host] Parando (${reason})…`)
    // Si algo se atasca (un agente que no sale, un disco lento), se sale igualmente.
    const timer = setTimeout(() => {
      console.error(`[host] La parada tarda más de ${stopTimeoutMs} ms: se sale ya.`)
      void deps.exit(Math.max(exitCode, 1))
    }, stopTimeoutMs)
    stopping = (async () => {
      // 1. Nadie más entra: sin escucha por Tailscale, lock «parando» y conexiones cortadas. Un visor que llegue
      //    ahora espera a que salga.
      const local = await listening?.catch(() => null)
      const net = (await networkOpening) ?? null
      try {
        await net?.stopListening()
      } catch (error) {
        console.error('[host] Error al dejar de escuchar por Tailscale:', error)
      }
      try {
        await local?.close()
      } catch (error) {
        console.error('[host] Error al cerrar el servidor local:', error)
      }
      // 2. Solo si llegó a cargar `orquesta.json` (si no, no hay nada suyo que cerrar ni guardar).
      if (starting && host) {
        await starting.catch(() => undefined)
        try {
          await host.shutdown({ forUpdate })
        } catch (error) {
          console.error('[host] Error al cerrar el anfitrión:', error)
        }
      }
      // Dispositivos (última conexión) y registro de seguridad al disco.
      try {
        await net?.close()
      } catch (error) {
        console.error('[host] Error al cerrar la red:', error)
      }
      // 3. Todo guardado: fuera el lock. Desde aquí, otro anfitrión puede cargar `orquesta.json`.
      try {
        await local?.releaseLock()
      } catch (error) {
        console.error('[host] No se pudo borrar host.lock:', error)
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
