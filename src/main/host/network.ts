// Red del anfitrión: lo que hace falta para que otros equipos se conecten por Tailscale (pasos 9 y 10 del plan de
// máquinas). Junta el registro de seguridad (`audit.ts`), los dispositivos emparejados (`devices.ts`), los códigos
// (`pairing.ts`), la CLI de Tailscale (`tailscale.ts`) y la escucha TCP del servidor del protocolo (`hostServer.ts`).
// Solo existe en el anfitrión aparte (`hostProcess.ts`); sin ella, sus canales responden que no está disponible.
//
// Escucha (`listen` de `host.json`, apagada por defecto):
// - Activada, mira `tailscale status` al arrancar, al cambiarla y cada 30 s. Con Tailscale en marcha escucha en sus
//   IPs de este equipo (`listenAddresses`: solo Tailscale o loopback; nunca `0.0.0.0` ni una IP de LAN), una
//   escucha por IP. Si cambian las IPs, vuelve a escuchar en las nuevas. Si Tailscale se para, no tiene sesión, no
//   está o no responde, deja de escuchar (y corta lo que entró por ahí) y lo anota en el log; vuelve sola cuando
//   Tailscale vuelva. Mientras está activada, el anfitrión no se apaga por quedarse sin visores.
// - El estado (`off`, `no-tailscale`, `needs-login`, `listening`, `error`) se pide con `listen:get` y avisa con
//   `listen:changed` (solo al visor local). La IP y el puerto van también a `host.lock` (`tcp`).
// - Todo lo que toca la escucha va de uno en uno (una cola): `listen:set`, el sondeo y `tailscale:status`.
//
// Emparejar (`pair` por TCP): `Pairing.attempt` (límite por origen → `fail rate`; código malo, caducado o sin
// código → `fail pair`, siempre con el mismo mensaje) → `tailscale whois <origen>` → `DeviceRegistry.pair` → el
// servidor responde `paired` con el token y cierra. El código solo sale por los canales locales
// (`pair:create`/`pair:active`); `pair:changed` dice que cambió, nunca cuál es. Nada de tokens ni códigos en el log.

import { networkInterfaces } from 'node:os'
import type { TailscaleAvailability } from '@shared/availability'
import { HOST_EVENT } from '@shared/ipc'
import type { HostEventChannel, HostEventContract } from '@shared/ipc'
import type { PairMessage } from '@shared/protocol'
import type {
  ListenConfig,
  ListenInfo,
  ListenPatch,
  ListenState,
  PairCodeInfo,
  PairedDevice,
  TailscaleIdentity,
  TailscaleLoginResult,
  TailscaleResult
} from '@shared/types'
import { AuditLog } from './audit'
import type { AuditEvent } from './audit'
import type { HostEmit } from './createHost'
import { DeviceRegistry } from './devices'
import { readListenConfig, updateListenConfig } from './hostLock'
import type { HostLock } from './hostLock'
import type { DeviceAuth, PairOutcome, RemoteAccess, TcpBinding } from './hostServer'
import { normalizeOrigin, Pairing } from './pairing'
import { createTailscale, isTailscaleAddress, listenAddresses } from './tailscale'
import type { TailscaleClient, TailscaleWhois } from './tailscale'

/**
 * Con la escucha activada, cada cuánto se da una vuelta. Si no escucha (Tailscale parado, sin sesión, sin IP…), en
 * cada vuelta se pregunta a Tailscale (`tailscale status --json`), para empezar en cuanto se pueda.
 */
export const LISTEN_POLL_MS = 30_000
/**
 * Escuchando, `tailscale status` (un proceso: 0,1 s de CPU y 1 s de reloj) solo cada 5 min, salvo que cambien las IPs
 * de Tailscale de las interfaces del equipo (`os.networkInterfaces`, sin procesos), que se mira en cada vuelta: una IP
 * que cambia o desaparece se nota igual que antes. Además se pregunta siempre que hace falta: al abrir la vista de
 * máquinas o el asistente (`tailscale:status`), al conectar con otra máquina y al iniciar sesión.
 */
export const LISTEN_STABLE_POLL_MS = 5 * 60_000

/** Las IPs de Tailscale de las interfaces de este equipo, ordenadas (para ver si cambian). */
export function tailscaleInterfaceAddresses(): string {
  const found: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) if (isTailscaleAddress(entry.address)) found.push(entry.address)
  }
  return found.sort().join(',')
}

export const NETWORK_UNAVAILABLE_MESSAGE = 'Las conexiones con otros equipos no están disponibles en este anfitrión.'
export const PAIR_WRONG_CODE_MESSAGE = 'Código incorrecto o caducado. Pide uno nuevo en el otro equipo.'
export const PAIR_RATE_MESSAGE = 'Demasiados intentos desde este equipo. Espera un rato y vuelve a probar.'
export const PAIR_SAVE_FAILED_MESSAGE =
  'El otro equipo no pudo guardar el emparejamiento. Vuelve a probar con un código nuevo.'
export const NO_TAILSCALE_IP_MESSAGE = 'Tailscale está en marcha, pero este equipo no tiene ninguna IP de Tailscale.'
export const HOST_STOPPING_MESSAGE = 'Este equipo se está parando.'

/** Lo que usan los canales del anfitrión (`handlers.ts`). */
export interface HostNetworkApi {
  /** `listen:get`: configuración y estado, tras lo que esté en curso. */
  listenInfo(): Promise<ListenInfo>
  /** `listen:set`: guarda en `host.json` y aplica; devuelve el estado tras intentarlo. */
  setListen(patch: ListenPatch): Promise<ListenInfo>
  createPairCode(): PairCodeInfo
  cancelPairCode(): boolean
  activePairCode(): PairCodeInfo | null
  listDevices(): PairedDevice[]
  /** Quita el dispositivo (sus conexiones se cortan) y devuelve la lista nueva. */
  revokeDevice(deviceId: string): Promise<PairedDevice[]>
  /** `tailscale:status` (con la escucha activada, también la pone al día). */
  tailscaleStatus(): Promise<TailscaleResult>
  /** `tailscale:login`: `tailscale up` («Iniciar sesión»); la escucha se pone al día con el siguiente sondeo. */
  tailscaleLogin(): Promise<TailscaleLoginResult>
  /** Modo desatendido y caducidad de la clave (la disponibilidad, `availability/`); null sin la CLI. Nunca lanza. */
  tailscaleAvailability(): Promise<TailscaleAvailability | null>
  /** Anota un evento en `logs/audit.log` (p. ej. el perfil de energía aplicado). */
  recordAudit(event: AuditEvent): void
}

/** La escucha TCP del servidor del protocolo (`HostServer`). */
export interface TcpListenTarget {
  setRemote(remote: RemoteAccess): void
  listenTcp(addresses: readonly string[], port: number): Promise<TcpBinding>
  closeTcp(): Promise<void>
}

export interface HostNetworkOptions {
  /** Carpeta de datos del anfitrión (absoluta). */
  userDataDir: string
  /** Eventos del anfitrión (`listen:changed`, `pair:changed`, `devices:changed`). */
  emit: HostEmit
  server: TcpListenTarget
  /** Apunta en `host.lock` dónde escucha por TCP (o null). */
  setLockTcp(tcp: HostLock['tcp']): Promise<void>
  /** Omitido: la CLI de verdad (o `tailscaleCli`). */
  tailscale?: TailscaleClient
  /** Solo pruebas (`ORQUESTA_TAILSCALE_CLI`): esta CLI en vez de buscarla. */
  tailscaleCli?: string
  /** Cada cuánto se da una vuelta con la escucha activada. Omitido, `LISTEN_POLL_MS`. */
  pollIntervalMs?: number
  /** Escuchando y sin cambios en las interfaces, cada cuánto se pregunta a Tailscale. Omitido, `LISTEN_STABLE_POLL_MS`. */
  listeningPollMs?: number
  /** Las IPs de Tailscale de las interfaces (omitido, `tailscaleInterfaceAddresses`); solo pruebas. */
  interfaceAddresses?: () => string
  /** Reloj (ms desde 1970). */
  now?: () => number
}

function sameState(a: ListenState, b: ListenState): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function describeState(state: ListenState, previous: ListenState): string {
  const stopped = previous.kind === 'listening' ? 'Se deja de escuchar por Tailscale: ' : 'No se escucha por Tailscale: '
  switch (state.kind) {
    case 'off':
      return 'Escucha por Tailscale apagada.'
    case 'listening':
      return `Escuchando por Tailscale en ${state.addresses.join(', ')}, puerto ${state.port}.`
    case 'no-tailscale':
      return `${stopped}Tailscale no está instalado.`
    case 'needs-login':
      if (state.reason === 'stopped') return `${stopped}Tailscale está parado.`
      if (state.reason === 'machine-auth') return `${stopped}Tailscale espera a que se apruebe este equipo.`
      return `${stopped}Tailscale no tiene la sesión iniciada.`
    case 'error':
      return `${stopped}${state.message}`
  }
}

/** Motivo en español de un fallo al escuchar. */
export function bindErrorMessage(error: unknown, port: number): string {
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'EADDRINUSE':
      return `El puerto ${port} ya está en uso en este equipo.`
    case 'EADDRNOTAVAIL':
      return 'La IP de Tailscale ya no está en este equipo.'
    case 'EACCES':
      return `Sin permiso para escuchar en el puerto ${port}.`
    default:
      return error instanceof Error && error.message ? `No se pudo escuchar: ${error.message}` : 'No se pudo escuchar.'
  }
}

/** El nombre de máquina que enseña Tailscale (único en la tailnet; si falta, el nombre DNS) y la cuenta. */
function identityOf(who: TailscaleWhois): TailscaleIdentity {
  return { node: who.computedName || who.nodeName || who.hostName, login: who.userLogin }
}

export class HostNetwork implements HostNetworkApi, RemoteAccess {
  private config: ListenConfig
  private state: ListenState = { kind: 'off' }
  private bound = false
  private queue: Promise<unknown> = Promise.resolve()
  private pollTimer: NodeJS.Timeout | null = null
  private pollQueued = false
  private stopped = false
  private closing: Promise<void> | null = null
  /** Lo último que se avisó con `listen:changed` (para no repetir). */
  private lastPublished: string
  private readonly pollMs: number
  private readonly listeningPollMs: number
  /** Cuándo se preguntó a Tailscale por última vez y qué IPs de Tailscale tenían entonces las interfaces. */
  private lastStatusAt = Number.NEGATIVE_INFINITY
  private lastInterfaces = ''
  private readonly unsubscribers: (() => void)[] = []

  private constructor(
    private readonly options: HostNetworkOptions,
    readonly audit: AuditLog,
    readonly devices: DeviceRegistry,
    readonly pairing: Pairing,
    readonly tailscale: TailscaleClient,
    config: ListenConfig
  ) {
    this.config = config
    this.pollMs = options.pollIntervalMs ?? LISTEN_POLL_MS
    this.listeningPollMs = options.listeningPollMs ?? LISTEN_STABLE_POLL_MS
    this.lastPublished = JSON.stringify(this.info())
    this.unsubscribers.push(
      pairing.onChange((active, reason) =>
        this.emit(HOST_EVENT.pairChanged, { active: active !== null, expiresAt: active?.expiresAt ?? null, reason })
      ),
      devices.onRevoked((device, reason) => {
        if (reason !== 'revoked') return
        console.info(`[red] Dispositivo quitado: «${device.name}» (${device.id}).`)
        this.emit(HOST_EVENT.devicesChanged, this.devices.list())
      })
    )
  }

  /** Abre el registro de seguridad y los dispositivos, lee la escucha de `host.json` y se engancha al servidor. */
  static async open(options: HostNetworkOptions): Promise<HostNetwork> {
    const audit = await AuditLog.open(options.userDataDir, { now: options.now })
    try {
      const devices = await DeviceRegistry.load(options.userDataDir, { audit, now: options.now })
      const pairing = new Pairing({ audit, now: options.now })
      const config = await readListenConfig(options.userDataDir)
      const tailscale = options.tailscale ?? createTailscale({ cliPath: options.tailscaleCli })
      const network = new HostNetwork(options, audit, devices, pairing, tailscale, config)
      options.server.setRemote(network)
      return network
    } catch (error) {
      await audit.close()
      throw error
    }
  }

  /** ¿Escucha activada en `host.json`? Mientras lo esté, el anfitrión no se apaga solo. */
  get listenEnabled(): boolean {
    return this.config.enabled && !this.stopped
  }

  /** Empieza a escuchar si `host.json` lo dice (con el anfitrión ya cargado). No espera. */
  start(): void {
    if (this.config.enabled) console.info('[red] Escucha por Tailscale activada: se comprueba Tailscale.')
    this.enqueue(() => this.apply()).catch((error: unknown) =>
      console.error('[red] No se pudo empezar a escuchar por Tailscale:', error)
    )
  }

  /** Deja de escuchar (y de mirar Tailscale) para siempre. Antes de cerrar el servidor local. */
  async stopListening(): Promise<void> {
    if (!this.stopped) {
      this.stopped = true
      this.stopPolling()
    }
    await this.queue
    if (this.bound) console.info('[red] Se deja de escuchar por Tailscale (el anfitrión se para).')
    this.bound = false
    await this.options.server.closeTcp().catch((error: unknown) => console.error('[red] Error al cerrar la escucha:', error))
    await this.options.setLockTcp(null).catch((error: unknown) => console.error('[red] No se pudo quitar la escucha de host.lock:', error))
  }

  /** Al apagar: deja de escuchar y guarda lo pendiente de los dispositivos y del registro de seguridad. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      await this.stopListening()
      for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe()
      await this.devices.close()
      await this.audit.close()
    })()
    return this.closing
  }

  // ── Canales ─────────────────────────────────────────────────────────────────────────────────────────────

  listenInfo(): Promise<ListenInfo> {
    return this.enqueue(async () => this.info())
  }

  setListen(patch: ListenPatch): Promise<ListenInfo> {
    return this.enqueue(async () => {
      if (this.stopped) throw new Error(HOST_STOPPING_MESSAGE)
      const before = this.config
      this.config = await updateListenConfig(this.options.userDataDir, patch)
      if (before.enabled !== this.config.enabled || before.port !== this.config.port) {
        console.info(
          `[red] Escucha por Tailscale ${this.config.enabled ? 'activada' : 'desactivada'} (puerto ${this.config.port || 'libre'}).`
        )
      }
      await this.apply()
      return this.info()
    })
  }

  createPairCode(): PairCodeInfo {
    const { display, expiresAt } = this.pairing.createCode()
    return { display, expiresAt }
  }

  cancelPairCode(): boolean {
    return this.pairing.cancel()
  }

  activePairCode(): PairCodeInfo | null {
    return this.pairing.active()
  }

  listDevices(): PairedDevice[] {
    return this.devices.list()
  }

  async revokeDevice(deviceId: string): Promise<PairedDevice[]> {
    await this.devices.revoke(deviceId)
    return this.devices.list()
  }

  tailscaleStatus(): Promise<TailscaleResult> {
    return this.enqueue(async () => {
      const status = await this.askTailscale()
      if (this.config.enabled && !this.stopped) await this.apply(status)
      return status
    })
  }

  async tailscaleLogin(): Promise<TailscaleLoginResult> {
    const result = await this.tailscale.login()
    if (result.kind === 'error') console.warn(`[red] ${result.message}`)
    else if (result.kind === 'started') console.info('[red] Tailscale puesto en marcha desde «Iniciar sesión».')
    // Con la escucha activada, se mira Tailscale ya (si acaba de arrancar, empieza a escuchar sin esperar al sondeo).
    if (result.kind === 'started' && this.config.enabled && !this.stopped) {
      this.enqueue(() => this.apply()).catch((error: unknown) => console.error('[red] Error al mirar Tailscale:', error))
    }
    return result
  }

  async tailscaleAvailability(): Promise<TailscaleAvailability | null> {
    try {
      return (await this.tailscale.availability?.()) ?? null
    } catch {
      return null
    }
  }

  recordAudit(event: AuditEvent): void {
    this.audit.record(event)
  }

  // ── Acceso remoto (lo usa el servidor por TCP) ──────────────────────────────────────────────────────────

  authenticateDevice(token: string): DeviceAuth | null {
    const auth = this.devices.authenticate(token)
    return auth ? { deviceId: auth.device.id, scope: auth.scope } : null
  }

  deviceSeen(deviceId: string): void {
    this.devices.touch(deviceId)
  }

  authRejected(origin: string): void {
    this.audit.record({ event: 'auth-rejected', origin: normalizeOrigin(origin) })
  }

  onDeviceRevoked(listener: (deviceId: string, reason: 'revoked' | 'replaced') => void): () => void {
    return this.devices.onRevoked((device, reason) => listener(device.id, reason))
  }

  async pair(origin: string, message: PairMessage): Promise<PairOutcome> {
    const attempt = this.pairing.attempt(origin, message.code)
    if (!attempt.ok) {
      return attempt.reason === 'rate'
        ? { ok: false, code: 'rate', message: PAIR_RATE_MESSAGE }
        : { ok: false, code: 'pair', message: PAIR_WRONG_CODE_MESSAGE }
    }
    const who = await this.tailscale.whois(origin).catch(() => null)
    try {
      const result = await this.devices.pair({
        deviceId: message.deviceId,
        name: message.deviceName,
        kind: message.kind,
        tailscale: who ? identityOf(who) : null,
        origin
      })
      console.info(
        `[red] Emparejado «${result.device.name}» (${result.device.id}) desde ${normalizeOrigin(origin)}` +
          (result.replaced ? '; su token anterior ya no vale.' : '.')
      )
      this.emit(HOST_EVENT.devicesChanged, this.devices.list())
      return { ok: true, token: result.token, deviceId: result.device.id }
    } catch (error) {
      console.error('[red] No se pudo guardar el emparejamiento:', error instanceof Error ? error.message : error)
      return { ok: false, code: 'pair', message: PAIR_SAVE_FAILED_MESSAGE }
    }
  }

  // ── Escucha ─────────────────────────────────────────────────────────────────────────────────────────────

  private info(): ListenInfo {
    return { config: { ...this.config }, state: JSON.parse(JSON.stringify(this.state)) as ListenState }
  }

  /** Pone la escucha de acuerdo con la configuración y con Tailscale (`status`, si ya se tiene). En la cola. */
  private async apply(status?: TailscaleResult): Promise<void> {
    if (this.stopped) return
    if (!this.config.enabled) {
      this.stopPolling()
      await this.unbind()
      this.setState({ kind: 'off' })
      return
    }
    this.startPolling()
    const result = status ?? (await this.askTailscale())
    if (this.stopped || !this.config.enabled) return
    switch (result.kind) {
      case 'not-installed':
        await this.unbind()
        this.setState({ kind: 'no-tailscale' })
        return
      case 'needs-login':
        await this.unbind()
        this.setState({ kind: 'needs-login', reason: result.machineAuth ? 'machine-auth' : 'login' })
        return
      case 'stopped':
        await this.unbind()
        this.setState({ kind: 'needs-login', reason: 'stopped' })
        return
      case 'error':
        await this.unbind()
        this.setState({ kind: 'error', message: result.message })
        return
      case 'running':
        await this.bind(listenAddresses(result.status))
        return
    }
  }

  private async bind(addresses: string[]): Promise<void> {
    if (addresses.length === 0) {
      await this.unbind()
      this.setState({ kind: 'error', message: NO_TAILSCALE_IP_MESSAGE })
      return
    }
    let binding: TcpBinding
    try {
      binding = await this.options.server.listenTcp(addresses, this.config.port)
    } catch (error) {
      // El servidor no deja nada escuchando si falla.
      this.bound = false
      await this.writeLockTcp(null)
      this.setState({ kind: 'error', message: bindErrorMessage(error, this.config.port) })
      return
    }
    this.bound = true
    await this.writeLockTcp(binding)
    this.setState({ kind: 'listening', addresses: binding.addresses, port: binding.port })
  }

  private async unbind(): Promise<void> {
    this.bound = false
    await this.options.server.closeTcp()
    await this.writeLockTcp(null)
  }

  private async writeLockTcp(binding: TcpBinding | null): Promise<void> {
    const tcp = binding && binding.addresses.length > 0 ? { addr: binding.addresses[0], port: binding.port } : null
    await this.options.setLockTcp(tcp).catch((error: unknown) =>
      console.error('[red] No se pudo apuntar la escucha en host.lock:', error)
    )
  }

  private setState(next: ListenState): void {
    if (sameState(this.state, next)) return
    const previous = this.state
    this.state = next
    const line = `[red] ${describeState(next, previous)}`
    if (next.kind === 'listening' || next.kind === 'off') console.info(line)
    else console.warn(line)
  }

  /** `tailscale status`, anotando cuándo y las IPs de Tailscale de las interfaces en ese momento. */
  private async askTailscale(): Promise<TailscaleResult> {
    this.lastInterfaces = this.interfaces()
    const result = await this.tailscale.status()
    this.lastStatusAt = Date.now()
    return result
  }

  private interfaces(): string {
    try {
      return (this.options.interfaceAddresses ?? tailscaleInterfaceAddresses)()
    } catch {
      return ''
    }
  }

  /** ¿Toca preguntar a Tailscale en esta vuelta? Escuchando, solo si cambiaron las interfaces o pasó el rato largo. */
  private pollDue(): boolean {
    if (this.state.kind !== 'listening') return true
    if (this.interfaces() !== this.lastInterfaces) return true
    return Date.now() - this.lastStatusAt >= this.listeningPollMs
  }

  private startPolling(): void {
    if (this.pollTimer || this.stopped) return
    this.pollTimer = setInterval(() => {
      // Si la vuelta anterior aún espera (Tailscale lento), no se apila otra.
      if (this.pollQueued || !this.pollDue()) return
      this.pollQueued = true
      this.enqueue(async () => {
        this.pollQueued = false
        await this.apply()
      }).catch((error: unknown) => console.error('[red] Error al mirar Tailscale:', error))
    }, this.pollMs)
    this.pollTimer.unref()
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  /** De uno en uno; al terminar cada uno, `listen:changed` si cambió algo. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation).finally(() => this.publishListen())
    this.queue = run.catch(() => undefined)
    return run
  }

  private publishListen(): void {
    if (this.stopped) return
    const info = this.info()
    const text = JSON.stringify(info)
    if (text === this.lastPublished) return
    this.lastPublished = text
    this.emit(HOST_EVENT.listenChanged, info)
  }

  private emit<C extends HostEventChannel>(channel: C, payload: HostEventContract[C]): void {
    try {
      this.options.emit(channel, payload)
    } catch (error) {
      console.error(`[red] Error al avisar de ${channel}:`, error)
    }
  }
}
