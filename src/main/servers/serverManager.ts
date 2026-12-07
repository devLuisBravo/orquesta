// Servidores de desarrollo de los proyectos (Fase 3): configuración en `orquesta.json`, arranque en un
// PTY con la shell del usuario, estado por puerto (TCP) y parada del árbol de procesos sin huérfanos.

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { connect } from 'node:net'
import { resolve } from 'node:path'
import type {
  DevServerConfig,
  DevServerConfigInput,
  DevServerInfo,
  DevServerOpenTarget,
  DevServerRuntime,
  DevServerStartResult,
  DevServerSuggestion
} from '@shared/types'
import { buildPtyEnv } from '../agents/agentManager'
import type { ProcInfo, ProcessTreeOps } from '../agents/processTree'
import { reapSurvivors, snapshotTree } from '../agents/processTree'
import type { Env } from '../env/shellEnv'
import type { ProcRunner, ProcSpawn } from '../procs/procRunner'
import { samePath } from '../spaces/scanRepos'
import { isInside } from '../stats/transcriptUsage'
import { detectServers } from './detect'

export interface ServerManagerOptions {
  /** Sondeo del puerto mientras arranca. */
  pollMs: number
  probeTimeoutMs: number
  /** Espera a la salida tras `tree-kill`. */
  stopTimeoutMs: number
  /** Espera extra tras `pty.kill()`; si no llega el exit, se da por parado. */
  killGraceMs: number
}

export const DEFAULT_SERVER_OPTIONS: ServerManagerOptions = {
  pollMs: 1000,
  probeTimeoutMs: 500,
  stopTimeoutMs: 5000,
  killGraceMs: 2000
}

/** Tope total al cerrar la app con servidores en marcha. */
export const STOP_ALL_TIMEOUT_MS = 8000
const OUTPUT_TAIL_CHARS = 8192

export interface ServerManagerDeps {
  procs: ProcRunner
  platform: NodeJS.Platform
  getServers(): DevServerConfig[]
  setServers(servers: DevServerConfig[]): void
  /** Ruta canónica si es un repo de algún space; si no, null. */
  findRepo(projectPath: string): Promise<string | null>
  getEnv(): Promise<Env>
  emitUpdate(info: DevServerInfo): void
  emitRemoved(serverId: string): void
  /** Foto del árbol y kill de huérfanos (Windows: CIM; macOS/Linux: `ps`). */
  processOps: ProcessTreeOps | null
  /** `tree-kill` (en Windows, `taskkill /T /F`). */
  treeKill(pid: number): Promise<void>
  probePort?(port: number, timeoutMs: number): Promise<boolean>
  newId?: () => string
  now?: () => Date
  options?: Partial<ServerManagerOptions>
}

interface ServerEntry {
  runtime: DevServerRuntime
  stoppedByUs: boolean
  pollTimer: NodeJS.Timeout | null
  /** Últimos caracteres de la salida en bruto (para el puerto y la última línea). */
  raw: string
  starting: Promise<DevServerStartResult> | null
  stopping: Promise<DevServerInfo> | null
  /** Sube en cada arranque y parada: un sondeo de un arranque anterior ve que ya no es el suyo y se retira. */
  gen: number
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
const LOCAL_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d{2,5})\b/

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '')
}

/** Puerto de la primera URL local de la salida (sin códigos ANSI); null si no hay. */
export function portFromOutput(text: string): number | null {
  const m = LOCAL_URL_RE.exec(stripAnsi(text))
  if (!m) return null
  const port = Number(m[1])
  return port >= 1 && port <= 65535 ? port : null
}

/** Última línea no vacía de la salida, sin ANSI y recortada. */
export function lastOutputLine(text: string): string | null {
  const lines = stripAnsi(text)
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
  const last = lines[lines.length - 1]
  if (!last) return null
  return last.length > 300 ? `${last.slice(0, 299)}…` : last
}

/** Comando del usuario con su shell: `cmd.exe /d /s /c "<comando>"` en Windows y `$SHELL -lc` en el resto. */
export function shellCommand(command: string, platform: NodeJS.Platform, env: Env): Pick<ProcSpawn, 'file' | 'args'> {
  if (platform === 'win32') {
    // Con /s, cmd quita solo la primera y la última comilla y ejecuta el resto tal cual (comillas y && incluidos).
    return { file: env['ComSpec'] ?? env['COMSPEC'] ?? 'cmd.exe', args: `/d /s /c "${command}"` }
  }
  return { file: env['SHELL'] || '/bin/sh', args: ['-lc', command] }
}

/** ¿Responde algo en el puerto (127.0.0.1 o ::1)? */
export function probePort(port: number, timeoutMs: number): Promise<boolean> {
  const one = (host: string): Promise<boolean> =>
    new Promise((resolveProbe) => {
      const socket = connect({ host, port })
      let settled = false
      const done = (ok: boolean): void => {
        if (settled) return
        settled = true
        socket.destroy()
        resolveProbe(ok)
      }
      socket.setTimeout(timeoutMs, () => done(false))
      socket.once('connect', () => done(true))
      socket.once('error', () => done(false))
    })
  return Promise.all([one('127.0.0.1'), one('::1')]).then((r) => r.some(Boolean))
}

const stoppedRuntime = (): DevServerRuntime => ({
  status: 'stopped',
  pid: null,
  port: null,
  url: null,
  exitCode: null,
  errorMessage: null,
  startedAt: null
})

const localUrl = (port: number): string => `http://localhost:${port}`

export class ServerManager {
  private readonly entries = new Map<string, ServerEntry>()
  private readonly opts: ServerManagerOptions
  private readonly newId: () => string
  private readonly now: () => Date
  private readonly probe: (port: number, timeoutMs: number) => Promise<boolean>

  constructor(private readonly deps: ServerManagerDeps) {
    this.opts = { ...DEFAULT_SERVER_OPTIONS, ...deps.options }
    this.newId = deps.newId ?? randomUUID
    this.now = deps.now ?? (() => new Date())
    this.probe = deps.probePort ?? probePort
  }

  list(): DevServerInfo[] {
    return this.deps.getServers().map((c) => this.info(c))
  }

  get(id: string): DevServerInfo {
    return this.info(this.requireConfig(id))
  }

  /** Servidores arrancando, arriba o parando. */
  liveCount(): number {
    let n = 0
    for (const [id, e] of this.entries) {
      if (this.deps.procs.isRunning(id) || e.starting) n++
    }
    return n
  }

  async detect(projectPath: string): Promise<DevServerSuggestion[]> {
    return detectServers(await this.requireRepo(projectPath))
  }

  /** Alta (sin id) o edición. Si está en marcha, los cambios se aplican al reiniciarlo. */
  async save(input: DevServerConfigInput): Promise<DevServerInfo> {
    const repo = await this.requireRepo(input.projectPath)
    await this.resolveCwd(repo, input.cwd)
    const servers = this.deps.getServers()
    const fields = {
      projectPath: repo,
      name: input.name,
      command: input.command,
      cwd: input.cwd,
      port: input.port,
      env: { ...input.env }
    }
    let config: DevServerConfig
    if (input.id) {
      const i = servers.findIndex((s) => s.id === input.id)
      if (i === -1) throw new Error('Ese servidor no existe.')
      config = { id: input.id, ...fields }
      servers[i] = config
    } else {
      config = { id: this.newId(), ...fields }
      servers.push(config)
    }
    this.deps.setServers(servers)
    const info = this.info(config)
    this.deps.emitUpdate(info)
    return info
  }

  /** Lo para si está en marcha y lo borra de la configuración. */
  async delete(id: string): Promise<void> {
    this.requireConfig(id)
    await this.stop(id)
    this.deps.setServers(this.deps.getServers().filter((s) => s.id !== id))
    const e = this.entries.get(id)
    if (e?.pollTimer) clearTimeout(e.pollTimer)
    this.entries.delete(id)
    this.deps.procs.forget(id)
    this.deps.emitRemoved(id)
  }

  start(id: string, force: boolean, cols: number, rows: number): Promise<DevServerStartResult> {
    const config = this.requireConfig(id)
    const e = this.entry(id)
    if (e.starting) return e.starting
    if (this.deps.procs.isRunning(id)) return Promise.resolve({ started: true, info: this.info(config) })
    e.starting = this.doStart(config, e, force, cols, rows).finally(() => {
      e.starting = null
    })
    return e.starting
  }

  /** Para el árbol de procesos. Resuelve cuando ha terminado. */
  stop(id: string): Promise<DevServerInfo> {
    const config = this.requireConfig(id)
    const e = this.entries.get(id)
    if (!e) return Promise.resolve(this.info(config))
    if (e.stopping) return e.stopping
    // Parar o borrar mientras se prepara el arranque: se espera a que el PTY exista y luego se para.
    if (e.starting) return e.starting.catch(() => undefined).then(() => this.stop(id))
    if (!this.deps.procs.isRunning(id)) return Promise.resolve(this.info(config))
    e.stopping = this.doStop(id, e).finally(() => {
      e.stopping = null
    })
    return e.stopping
  }

  async restart(id: string, cols: number, rows: number): Promise<DevServerInfo> {
    await this.stop(id)
    const result = await this.start(id, true, cols, rows)
    return result.started ? result.info : this.get(id)
  }

  /**
   * Qué abrir para verlo: `http://localhost:<puerto>`, construida aquí. No abre nada: lo hace el visor, que
   * en otra máquina cambiará `localhost` por el nombre de esta.
   */
  openTarget(id: string): DevServerOpenTarget {
    const config = this.requireConfig(id)
    const port = this.entries.get(id)?.runtime.port ?? config.port
    if (!port) throw new Error('Este servidor aún no tiene puerto.')
    return { port, url: localUrl(port) }
  }

  /** Al cerrar la app: para todos en paralelo, con un tope total. */
  async stopAll(timeoutMs: number = STOP_ALL_TIMEOUT_MS): Promise<void> {
    const ids = [...this.entries.entries()]
      .filter(([id, e]) => this.deps.procs.isRunning(id) || e.starting !== null)
      .map(([id]) => id)
    if (ids.length === 0) return
    let timer: NodeJS.Timeout | null = null
    const timeout = new Promise<void>((r) => {
      timer = setTimeout(r, timeoutMs)
    })
    await Promise.race([Promise.allSettled(ids.map((id) => this.stop(id))).then(() => undefined), timeout])
    if (timer) clearTimeout(timer)
  }

  private async doStart(
    config: DevServerConfig,
    e: ServerEntry,
    force: boolean,
    cols: number,
    rows: number
  ): Promise<DevServerStartResult> {
    if (e.stopping) await e.stopping
    const repo = await this.requireRepo(config.projectPath)
    const cwd = await this.resolveCwd(repo, config.cwd)
    if (config.port !== null && !force && (await this.probe(config.port, this.opts.probeTimeoutMs))) {
      return { started: false, reason: 'port-busy', port: config.port }
    }

    const baseEnv = buildPtyEnv(await this.deps.getEnv())
    const env: Env = { ...baseEnv, ...config.env }
    // La shell sale del entorno del usuario, no de las variables del servidor (un ComSpec o SHELL ahí no la cambia).
    const command = shellCommand(config.command, this.deps.platform, baseEnv)
    e.gen++
    if (e.pollTimer) clearTimeout(e.pollTimer)
    e.pollTimer = null
    e.stoppedByUs = false
    e.raw = ''
    e.runtime = {
      status: 'starting',
      pid: null,
      port: config.port,
      url: config.port !== null ? localUrl(config.port) : null,
      exitCode: null,
      errorMessage: null,
      startedAt: this.now().toISOString()
    }
    try {
      const pty = this.deps.procs.start(
        config.id,
        { ...command, cwd, env, cols, rows },
        {
          onData: (data) => this.onOutput(config.id, e, data),
          onExit: (exitCode) => this.onExit(config.id, e, exitCode)
        }
      )
      e.runtime.pid = pty.pid
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const message = `No se pudo lanzar el servidor: ${reason}`
      e.runtime = { ...stoppedRuntime(), status: 'error', errorMessage: message }
      this.emit(config.id)
      throw new Error(message, { cause: error })
    }
    this.emit(config.id)
    if (e.runtime.port !== null) this.startPolling(config.id, e)
    return { started: true, info: this.get(config.id) }
  }

  private async doStop(id: string, e: ServerEntry): Promise<DevServerInfo> {
    e.stoppedByUs = true
    e.gen++
    if (e.pollTimer) clearTimeout(e.pollTimer)
    e.pollTimer = null
    e.runtime.status = 'stopping'
    this.emit(id)

    const pid = this.deps.procs.pid(id)
    const ops = this.deps.processOps
    const label = `servidor «${this.configOf(id)?.name ?? id}» (PID ${pid ?? '?'})`
    let snapshot: ProcInfo[] = []
    if (ops && pid) {
      try {
        snapshot = await snapshotTree(ops, pid)
      } catch (error) {
        console.warn(`[orphans] ${label}: no se pudo tomar la foto de procesos:`, error)
      }
    }
    if (pid) {
      try {
        await this.deps.treeKill(pid)
      } catch (error) {
        console.warn(`[servers] ${label}: tree-kill falló:`, error)
      }
    }
    const exited = await this.deps.procs.waitExit(id, this.opts.stopTimeoutMs)
    if (ops && snapshot.length > 0) {
      try {
        await reapSurvivors(ops, snapshot, label)
      } catch (error) {
        console.warn(`[orphans] ${label}: no se pudo comprobar los huérfanos:`, error)
      }
    }
    if (!exited && this.deps.procs.isRunning(id)) {
      this.deps.procs.kill(id)
      if (!(await this.deps.procs.waitExit(id, this.opts.killGraceMs))) this.deps.procs.abandon(id)
    }
    return this.get(id)
  }

  private onOutput(id: string, e: ServerEntry, data: string): void {
    e.raw = (e.raw + data).slice(-OUTPUT_TAIL_CHARS)
    if (e.runtime.port !== null || e.runtime.status !== 'starting') return
    const port = portFromOutput(e.raw)
    if (port === null) return
    e.runtime.port = port
    e.runtime.url = localUrl(port)
    this.emit(id)
    this.startPolling(id, e)
  }

  private onExit(id: string, e: ServerEntry, exitCode: number | null): void {
    if (e.pollTimer) clearTimeout(e.pollTimer)
    e.pollTimer = null
    e.runtime.pid = null
    e.runtime.exitCode = exitCode
    if (e.stoppedByUs || exitCode === 0) {
      e.runtime.status = 'stopped'
      e.runtime.errorMessage = null
    } else {
      const line = lastOutputLine(e.raw)
      e.runtime.status = 'error'
      e.runtime.errorMessage = `El servidor terminó con código ${exitCode ?? 'desconocido'}${line ? `: ${line}` : '.'}`
    }
    this.emit(id)
  }

  private startPolling(id: string, e: ServerEntry): void {
    if (e.pollTimer) return
    const gen = e.gen
    const tick = async (): Promise<void> => {
      if (e.gen !== gen) return
      e.pollTimer = null
      const port = e.runtime.port
      if (port === null || e.runtime.status !== 'starting' || !this.deps.procs.isRunning(id)) return
      const up = await this.probe(port, this.opts.probeTimeoutMs).catch(() => false)
      if (e.gen !== gen || e.runtime.status !== 'starting' || !this.deps.procs.isRunning(id)) return
      if (up) {
        e.runtime.status = 'up'
        this.emit(id)
        return
      }
      e.pollTimer = setTimeout(() => void tick(), this.opts.pollMs)
    }
    e.pollTimer = setTimeout(() => void tick(), this.opts.pollMs)
  }

  private async requireRepo(projectPath: string): Promise<string> {
    const repo = await this.deps.findRepo(projectPath)
    if (!repo) throw new Error('Esa carpeta no es un repo de ninguno de tus spaces.')
    return repo
  }

  /** Carpeta real del servidor: tiene que existir y estar dentro del proyecto (con realpath). */
  private async resolveCwd(repo: string, cwd: string): Promise<string> {
    let realRepo: string
    let realCwd: string
    try {
      realRepo = await fs.realpath(repo)
      realCwd = await fs.realpath(resolve(repo, cwd || '.'))
    } catch (error) {
      throw new Error(`La subcarpeta «${cwd}» no existe en el proyecto.`, { cause: error })
    }
    if (!samePath(realRepo, realCwd, this.deps.platform) && !isInside(realRepo, realCwd, this.deps.platform)) {
      throw new Error('La subcarpeta del servidor tiene que estar dentro del proyecto.')
    }
    if (!(await fs.stat(realCwd)).isDirectory()) throw new Error(`«${cwd}» no es una carpeta.`)
    return realCwd
  }

  private configOf(id: string): DevServerConfig | undefined {
    return this.deps.getServers().find((s) => s.id === id)
  }

  private requireConfig(id: string): DevServerConfig {
    const config = this.configOf(id)
    if (!config) throw new Error('Ese servidor no existe.')
    return config
  }

  private entry(id: string): ServerEntry {
    let e = this.entries.get(id)
    if (!e) {
      e = { runtime: stoppedRuntime(), stoppedByUs: false, pollTimer: null, raw: '', starting: null, stopping: null, gen: 0 }
      this.entries.set(id, e)
    }
    return e
  }

  private emit(id: string): void {
    const config = this.configOf(id)
    if (config) this.deps.emitUpdate(this.info(config))
  }

  private info(config: DevServerConfig): DevServerInfo {
    const e = this.entries.get(config.id)
    return {
      config: structuredClone(config),
      runtime: e ? { ...e.runtime } : stoppedRuntime()
    }
  }
}
