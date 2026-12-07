// El anfitrión de esta máquina desde el visor: lo arranca si hace falta, se conecta, comprueba que es de la misma
// compilación y vigila la conexión.
//
// - Arranque (`start`, antes de crear la ventana): `ensureHost` → conexión local → `welcome`.
// - Versión: si `welcome.buildId` falta o no es el del visor (`BUILD_ID`), o si el protocolo no es compatible (`fail`
//   con `incompatible`), hay que reiniciar el anfitrión (`planHostRestart`):
//   - sin trabajo vivo (`host:status`): `host:stop` y otra vez `ensureHost`, sin preguntar;
//   - con trabajo vivo (o sin saberlo): se pregunta. «Reiniciarlo ahora» para con `forUpdate` (los agentes vivos se
//     reanudan solos al volver) y «Más tarde» sigue con el que hay (no se vuelve a preguntar por esa compilación);
//   - con el protocolo incompatible no se le puede hablar: «Reiniciarlo ahora» termina su árbol de procesos (pid de
//     `host.lock`) o se sale de la app. No hay «Más tarde».
//   Un solo reinicio por sesión del visor: si el nuevo sigue sin coincidir (p. ej. en desarrollo, con un `host.js`
//   de otra compilación que la ventana), se sigue con él y queda en el log.
// - Conexión caída (el anfitrión murió o se reinició): `MachineConnection` ya reintenta; aquí, además, `ensureHost`
//   con un ritmo prudente (por si hay que lanzarlo otra vez) y `reconnectNow`. Mientras, `onLinkChange(false)` (la
//   franja de la ventana). Al volver: la misma comprobación de versión, `onLinkChange(true)` y `onReconnected` (la
//   ventana recarga el renderer).
// - Las paradas a propósito («Parar este equipo», actualizar, reiniciar por versión) dejan de vigilar antes de
//   parar, para no volver a lanzar el anfitrión que se acaba de parar.
//
// No usa Electron: los diálogos y la ventana llegan por dependencias.

import { HOST_LOCAL_INVOKE } from '@shared/ipc'
import type { HostLiveWork, HostStatus, HostStopOptions } from '@shared/types'
import type { HostLock } from '../host/hostLock'
import type { EnsuredHost } from './hostLauncher'
import type { MachineConnection, MachineStatus, WelcomeInfo } from './machineConnection'

export interface LocalMachineTimings {
  /** Desde `start()` (o un reinicio) hasta `welcome`. */
  readyTimeoutMs: number
  /** Lo que se espera a que salga el anfitrión tras `host:stop` (su parada tiene un tope de 30 s). */
  stopWaitMs: number
  /** Lo que se espera a que salga tras terminar su árbol de procesos. */
  killWaitMs: number
  pollMs: number
  /** Esperas antes de cada intento de relanzarlo con la conexión caída (la última se repite). */
  relaunchDelaysMs: readonly number[]
}

export const DEFAULT_LOCAL_MACHINE_TIMINGS: LocalMachineTimings = {
  readyTimeoutMs: 20_000,
  stopWaitMs: 45_000,
  killWaitMs: 5_000,
  pollMs: 100,
  relaunchDelaysMs: [1000, 3000, 10_000, 30_000]
}

export const HOST_NOT_ANSWERING_MESSAGE = 'El anfitrión de este equipo no responde.'
export const HOST_STILL_INCOMPATIBLE_MESSAGE = 'El anfitrión de este equipo sigue hablando otra versión del protocolo.'

export type RestartChoice = 'restart' | 'later' | 'quit'

/** Lo que se le cuenta a quien decide si reiniciar un anfitrión de otra versión. */
export interface RestartPrompt {
  /** Agentes y servidores en marcha; null si no se sabe (protocolo incompatible o `host:status` falló). */
  liveWork: HostLiveWork | null
  /** El protocolo no es compatible: no se le puede hablar y no hay «Más tarde». */
  incompatible: boolean
}

export type RestartPlan = { kind: 'silent' } | { kind: 'ask'; allowLater: boolean }

/** El usuario prefirió salir antes que reiniciar un anfitrión con el que no se puede hablar. */
export class HostRestartDeclinedError extends Error {
  override readonly name = 'HostRestartDeclinedError'

  constructor() {
    super('No se reinició el anfitrión de este equipo.')
  }
}

export function liveWorkCount(work: HostLiveWork): number {
  return work.agents + work.servers
}

/** ¿El anfitrión es de otra compilación? (un anfitrión anterior a `buildId` no lo manda: también). */
export function hostIsOutdated(welcome: Pick<WelcomeInfo, 'buildId'> | null, buildId: string): boolean {
  return !welcome?.buildId || welcome.buildId !== buildId
}

/** Cómo reiniciar un anfitrión de otra versión: sin preguntar solo si habla el protocolo y no tiene trabajo vivo. */
export function planHostRestart(input: RestartPrompt): RestartPlan {
  if (input.incompatible) return { kind: 'ask', allowLater: false }
  if (input.liveWork && liveWorkCount(input.liveWork) === 0) return { kind: 'silent' }
  return { kind: 'ask', allowLater: true }
}

/** Espera a que el proceso salga. true si salió a tiempo. */
export async function waitForPidExit(
  pid: number,
  timeoutMs: number,
  deps: { pidAlive(pid: number): boolean; sleep(ms: number): Promise<void>; now(): number; pollMs?: number }
): Promise<boolean> {
  const deadline = deps.now() + timeoutMs
  for (;;) {
    if (!deps.pidAlive(pid)) return true
    if (deps.now() >= deadline) return false
    await deps.sleep(deps.pollMs ?? 100)
  }
}

export type LocalMachineConnection = Pick<
  MachineConnection,
  'start' | 'ready' | 'invoke' | 'reconnectNow' | 'onStatus' | 'close' | 'status' | 'welcome'
>

export interface LocalMachineDeps {
  connection: LocalMachineConnection
  /** Compilación del visor (`BUILD_ID`). */
  buildId: string
  /** `ensureHost` con la carpeta de datos, el ejecutable y `host.js` de esta instalación. */
  ensureHost(): Promise<EnsuredHost>
  readLock(): Promise<HostLock | null>
  pidAlive(pid: number): boolean
  /** Termina el proceso y sus hijos (`taskkill /T /F` en Windows). */
  killTree(pid: number): Promise<void>
  /** Diálogo «El anfitrión de este equipo es de otra versión». */
  askRestart(prompt: RestartPrompt): Promise<RestartChoice>
  /** Se perdió (false) o volvió (true) la conexión mientras se vigila. */
  onLinkChange(online: boolean): void
  /** Volvió la conexión tras perderla (y la versión ya está comprobada): la ventana recarga el renderer. */
  onReconnected(): void
  /** Con la ventana abierta, se eligió salir antes que reiniciar un anfitrión incompatible. */
  onQuitRequested(): void
  sleep?(ms: number): Promise<void>
  now?(): number
  timings?: Partial<LocalMachineTimings>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class LocalMachine {
  private readonly timings: LocalMachineTimings
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private readonly disposeStatus: () => void
  /** Se vigila la conexión (relanzar, franja, recargar). No durante el arranque ni las paradas a propósito. */
  private supervising = false
  private closed = false
  /** Se perdió la conexión mientras se vigilaba y aún no ha vuelto. */
  private lost = false
  private restartedOnce = false
  /** «Más tarde» para esta compilación del anfitrión (vacío: un anfitrión sin `buildId`). */
  private declinedBuildId: string | null = null
  private relaunchTimer: NodeJS.Timeout | null = null
  private relaunching = false
  private relaunchAttempt = 0
  private checking = false

  constructor(private readonly deps: LocalMachineDeps) {
    this.timings = { ...DEFAULT_LOCAL_MACHINE_TIMINGS, ...deps.timings }
    this.sleep = deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    this.now = deps.now ?? (() => Date.now())
    this.disposeStatus = deps.connection.onStatus((status) => this.onStatus(status))
  }

  /**
   * Arranca el anfitrión si hace falta, conecta y comprueba la versión. Lanza `HostLaunchError` (con la ruta del
   * log) si no arranca, un `Error` si no responde y `HostRestartDeclinedError` si se elige salir.
   */
  async start(): Promise<WelcomeInfo> {
    await this.deps.ensureHost()
    this.deps.connection.start()
    await this.connectChecked()
    this.supervising = true
    const welcome = this.deps.connection.welcome
    if (!welcome) throw new Error(HOST_NOT_ANSWERING_MESSAGE)
    return welcome
  }

  /** ¿Hay conexión ahora? */
  get online(): boolean {
    return this.deps.connection.status === 'online'
  }

  /** `host:status`; null si no se pudo (sin conexión, o un anfitrión que no lo tiene). */
  async hostStatus(): Promise<HostStatus | null> {
    const result = await this.deps.connection.invoke(HOST_LOCAL_INVOKE.hostStatus, [])
    return result.ok ? result.value : null
  }

  /**
   * Para el anfitrión a propósito («Parar este equipo» o actualizar): deja de vigilar (no se vuelve a lanzar) y
   * manda `host:stop`. Con `waitForExit`, espera a que salga su proceso; si no sale (o la parada no se pudo pedir),
   * termina su árbol de procesos. Sin `waitForExit`, si `host:stop` falla, vuelve a vigilar y lanza el error.
   * Devuelve el pid del anfitrión (null si no se supo).
   */
  async stopHost(options: HostStopOptions & { waitForExit?: boolean } = {}): Promise<number | null> {
    this.suspend()
    const pid = (await this.hostStatus())?.pid ?? (await this.deps.readLock())?.pid ?? null
    const stopped = await this.deps.connection.invoke(HOST_LOCAL_INVOKE.hostStop, options.forUpdate ? [{ forUpdate: true }] : [])
    if (!options.waitForExit) {
      if (!stopped.ok) {
        this.resumeSupervising()
        throw new Error(stopped.error)
      }
      return pid
    }
    if (!stopped.ok) console.warn('[machine] No se pudo pedir la parada del anfitrión:', stopped.error)
    if (pid !== null) await this.ensureExited(pid, stopped.ok ? this.timings.stopWaitMs : 0)
    return pid
  }

  /** Deja de vigilar la conexión (antes de parar el anfitrión a propósito o de salir). */
  suspend(): void {
    this.supervising = false
    this.cancelRelaunch()
  }

  /** Cierra la conexión para siempre (al salir). */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.suspend()
    this.disposeStatus()
    await this.deps.connection.close()
  }

  // ── Versión ─────────────────────────────────────────────────────────────────────────────────────────────

  /** Espera al `welcome` y, si el anfitrión es de otra versión, lo reinicia (o lo deja, según se elija). */
  private async connectChecked(): Promise<void> {
    if ((await this.waitReady()) === 'incompatible') {
      await this.handleOutdated(true)
      return
    }
    if (hostIsOutdated(this.deps.connection.welcome, this.deps.buildId)) await this.handleOutdated(false)
  }

  private async waitReady(): Promise<'online' | 'incompatible'> {
    const { connection } = this.deps
    let timer: NodeJS.Timeout | null = null
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(HOST_NOT_ANSWERING_MESSAGE)), this.timings.readyTimeoutMs)
    })
    try {
      await Promise.race([connection.ready(), timeout])
      return 'online'
    } catch (error) {
      if (connection.status === 'incompatible') return 'incompatible'
      throw error
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private async handleOutdated(incompatible: boolean): Promise<void> {
    const { connection } = this.deps
    const hostBuild = connection.welcome?.buildId ?? ''
    if (this.restartedOnce) {
      if (incompatible) throw new Error(HOST_STILL_INCOMPATIBLE_MESSAGE)
      console.warn(`[machine] El anfitrión sigue siendo de otra compilación (${hostBuild || 'sin compilación'}): se sigue con él.`)
      return
    }
    if (!incompatible && this.declinedBuildId === hostBuild) return

    const status = incompatible ? null : await this.hostStatus()
    const prompt: RestartPrompt = { liveWork: status?.liveWork ?? null, incompatible }
    const plan = planHostRestart(prompt)
    let forUpdate = false
    if (plan.kind === 'ask') {
      const choice = await this.deps.askRestart(prompt)
      if (choice !== 'restart') {
        if (!plan.allowLater || choice === 'quit') throw new HostRestartDeclinedError()
        this.declinedBuildId = hostBuild
        console.info('[machine] Anfitrión de otra compilación con trabajo en marcha: se sigue con él (más tarde).')
        return
      }
      // Con trabajo vivo (o sin saberlo), que los agentes se reanuden solos con el anfitrión nuevo.
      forUpdate = !incompatible
    }
    this.restartedOnce = true
    console.info(
      `[machine] Reiniciando el anfitrión (${incompatible ? 'protocolo incompatible' : `compilación ${hostBuild || 'desconocida'}`}).`
    )
    await this.restartHost({ incompatible, forUpdate, pid: status?.pid ?? null })
    await this.connectChecked()
  }

  /** Para (o termina, si no se le puede hablar) el anfitrión, lanza otro y reconecta. */
  private async restartHost(options: { incompatible: boolean; forUpdate: boolean; pid: number | null }): Promise<void> {
    const { connection } = this.deps
    const wasSupervising = this.supervising
    this.suspend()
    try {
      const pid = options.pid ?? (await this.deps.readLock())?.pid ?? null
      let stopped = false
      if (!options.incompatible) {
        const result = await connection.invoke(HOST_LOCAL_INVOKE.hostStop, options.forUpdate ? [{ forUpdate: true }] : [])
        stopped = result.ok
        if (!result.ok) console.warn('[machine] No se pudo pedir la parada del anfitrión:', result.error)
      }
      if (pid !== null) await this.ensureExited(pid, stopped ? this.timings.stopWaitMs : 0)
      await this.deps.ensureHost()
      connection.reconnectNow()
    } finally {
      this.supervising = wasSupervising
    }
  }

  /** Espera a que salga (hasta `waitMs`); si sigue vivo, termina su árbol de procesos. */
  private async ensureExited(pid: number, waitMs: number): Promise<void> {
    const waitDeps = { pidAlive: this.deps.pidAlive, sleep: this.sleep, now: this.now, pollMs: this.timings.pollMs }
    if (await waitForPidExit(pid, waitMs, waitDeps)) return
    console.warn(`[machine] El anfitrión (pid ${pid}) no salió: se termina su árbol de procesos.`)
    await this.deps.killTree(pid).catch((error: unknown) => console.warn('[machine] No se pudo terminar:', messageOf(error)))
    await waitForPidExit(pid, this.timings.killWaitMs, waitDeps)
  }

  // ── Vigilancia ──────────────────────────────────────────────────────────────────────────────────────────

  private resumeSupervising(): void {
    if (!this.closed) this.supervising = true
  }

  private onStatus(status: MachineStatus): void {
    if (this.closed || !this.supervising) return
    if (status === 'online') {
      this.relaunchAttempt = 0
      this.cancelRelaunch()
      if (this.lost) void this.afterReconnect(false)
      return
    }
    if (status === 'connecting' || status === 'closed' || status === 'idle') return
    // offline, auth-failed o incompatible
    if (!this.lost) {
      this.lost = true
      this.deps.onLinkChange(false)
    }
    if (status === 'incompatible') {
      void this.afterReconnect(true)
      return
    }
    this.scheduleRelaunch()
  }

  /** Volvió la conexión (o el anfitrión nuevo no habla el protocolo): versión, franja y recarga. */
  private async afterReconnect(incompatible: boolean): Promise<void> {
    if (this.checking) return
    this.checking = true
    try {
      if (incompatible) await this.handleOutdated(true)
      else if (hostIsOutdated(this.deps.connection.welcome, this.deps.buildId)) await this.handleOutdated(false)
      if (this.closed || this.deps.connection.status !== 'online') return
      this.lost = false
      this.deps.onLinkChange(true)
      this.deps.onReconnected()
    } catch (error) {
      if (error instanceof HostRestartDeclinedError) {
        this.deps.onQuitRequested()
        return
      }
      console.error('[machine] No se pudo volver a conectar con el anfitrión:', messageOf(error))
      this.scheduleRelaunch()
    } finally {
      this.checking = false
    }
  }

  private scheduleRelaunch(): void {
    if (this.relaunchTimer || this.relaunching || this.closed || !this.supervising) return
    const delays = this.timings.relaunchDelaysMs
    const delay = delays[Math.min(this.relaunchAttempt, delays.length - 1)] ?? 30_000
    this.relaunchAttempt++
    this.relaunchTimer = setTimeout(() => {
      this.relaunchTimer = null
      void this.relaunch()
    }, delay)
  }

  /** Lanza el anfitrión si no está (o espera al que se está parando) y reconecta ya. */
  private async relaunch(): Promise<void> {
    if (this.closed || !this.supervising || this.deps.connection.status === 'online') return
    this.relaunching = true
    let failed = false
    try {
      await this.deps.ensureHost()
      if (!this.closed && this.supervising) this.deps.connection.reconnectNow()
    } catch (error) {
      failed = true
      console.warn('[machine] No se pudo relanzar el anfitrión:', messageOf(error))
    } finally {
      this.relaunching = false
    }
    // Si conecta, `online` lo para; si no, la próxima caída vuelve a programarlo. Si ni se pudo lanzar, aquí.
    if (failed) this.scheduleRelaunch()
  }

  private cancelRelaunch(): void {
    if (this.relaunchTimer) clearTimeout(this.relaunchTimer)
    this.relaunchTimer = null
  }
}
