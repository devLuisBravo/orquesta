// GitHub de esta máquina para sus visores (canales `github:*` y tareas `install-gh`/`gh-login` de `setup:run`):
// - El estado (`github:status`) con una caché corta: `gh auth status` va a la red y la interfaz lo pide al abrir la
//   bienvenida, el Perfil o los ajustes. `refresh` la salta. Si una comprobación da otro estado que el que había, se
//   avisa a todos (`github:changed`).
// - Instalar (winget) e iniciar sesión (`gh auth login --web`) en una terminal visible, como las tareas de Claude Code
//   (`procs/setupTasks.ts`): la terminal la ve la interfaz y allí se contestan las preguntas de `gh`. Una sola de cada
//   a la vez; si ya hay una en marcha, se devuelve esa.
// - Mientras corre el inicio de sesión, su salida pasa por `createDeviceLoginWatcher`: el código de un solo uso y la
//   página (validados con zod, solo https de github.com) salen en `github:device`. La página la abre el visor en su
//   navegador y `gh` no abre ninguno aquí (`ghNoBrowserEnv`).
// - Al terminar cualquiera de las dos, el estado se vuelve a comprobar y se avisa siempre (`github:changed`); tras
//   instalar, antes se relee el Path para que el anfitrión y los agentes nuevos encuentren `gh`.
//
// Credenciales: de la terminal no se guarda ni se registra nada; solo el código y la página salen en el evento. Nunca
// `gh auth token`, `--show-token` ni `hosts.yml` (ver `github.ts`). El cliente de la CLI está en `github.ts`.

import { GITHUB_HOST } from '@shared/github'
import type {
  GithubDeviceEvent,
  GithubSetupTask,
  GithubStatus,
  GithubStatusOptions,
  GithubTasks
} from '@shared/github'
import { GithubDeviceLoginSchema, GithubStatusSchema } from '@shared/githubSchemas'
import type { SetupTaskInfo } from '@shared/types'
import { buildSpawnCommand } from '../agents/buildArgs'
import type { Env } from '../env/shellEnv'
import type { SetupManager } from '../procs/setupTasks'
import { createDeviceLoginWatcher, findNodeForTests, ghNoBrowserEnv, ghTerminalEnv } from './github'
import type { GhCommand, GithubClient } from './github'

/** Cuánto vale un estado ya comprobado. */
export const GITHUB_STATUS_CACHE_MS = 30_000

export const NO_GH_MESSAGE = 'No se encontró GitHub CLI (gh) en esta máquina: instálala primero.'
export const NO_WINGET_MESSAGE =
  'GitHub CLI no se puede instalar desde Orquesta en esta máquina (hace falta winget, de Windows). Descárgala de https://cli.github.com/.'
export const INSTALL_RUNNING_MESSAGE = 'Espera a que termine la instalación de GitHub CLI.'
export const LOGIN_RUNNING_MESSAGE = 'Hay un inicio de sesión de GitHub en marcha: termínalo antes de instalar.'
const BAD_STATUS_MESSAGE = 'GitHub CLI devolvió un estado que no se entiende.'

/** Variables de las CLIs falsas de los e2e (`ORQUESTA_FAKE_GH_STATE`, …): pasan a las terminales solo con `testCli`. */
const FAKE_ENV_PREFIX = 'ORQUESTA_FAKE_'

const STATUS_KEYS = ['installed', 'version', 'loggedIn', 'login', 'host', 'source', 'problem', 'message'] as const

export function sameGithubStatus(a: GithubStatus, b: GithubStatus): boolean {
  return STATUS_KEYS.every((key) => a[key] === b[key])
}

/** El estado tal cual si tiene la forma de `GithubStatusSchema`; si no, un error (nunca sale otra cosa). */
export function validGithubStatus(raw: GithubStatus): GithubStatus {
  const parsed = GithubStatusSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  return { installed: raw.installed === true, loggedIn: false, host: GITHUB_HOST, problem: 'error', message: BAD_STATUS_MESSAGE }
}

/** `base` con las variables de `extra`, quitando antes las que se llamen igual con otras mayúsculas (Windows). */
function withVars(base: Env, extra: Record<string, string>): Env {
  const upper = new Set(Object.keys(extra).map((k) => k.toUpperCase()))
  const env: Env = {}
  for (const [key, value] of Object.entries(base)) if (!upper.has(key.toUpperCase())) env[key] = value
  return Object.assign(env, extra)
}

export interface GithubServiceDeps {
  client: Pick<GithubClient, 'status' | 'loginCommand' | 'installCommand'>
  setup: Pick<SetupManager, 'run' | 'get' | 'isRunning'>
  /** Entorno de la máquina (PATH de la shell y, tras releerlo, el del registro). */
  getEnv(): Promise<Env>
  /** Relee el Path (en Windows, el del registro) para el anfitrión y los agentes nuevos. Nunca lanza. */
  refreshPath(): Promise<void>
  emitChanged(status: GithubStatus): void
  emitDevice(event: GithubDeviceEvent): void
  platform: NodeJS.Platform
  /** Ejecutable del anfitrión (el `GH_BROWSER` que no hace nada) y si es Electron (entonces, en modo Node). */
  execPath: string
  electron: boolean
  /**
   * Solo pruebas (`ORQUESTA_GH_CLI`/`ORQUESTA_WINGET_CLI`): las variables `ORQUESTA_FAKE_*` pasan a las terminales y,
   * en Windows con Electron, los scripts falsos se ejecutan en ellas con el `node` del PATH (`findNode`).
   */
  testCli?: boolean
  /** El `node` del PATH para los scripts de pruebas en una terminal; por defecto, `findNodeForTests`. */
  findNode?: (env: Env) => string | null
  cacheMs?: number
  now?: () => number
}

export class GithubService {
  private cached: { status: GithubStatus; at: number } | null = null
  private checking: Promise<GithubStatus> | null = null
  /** Las tareas que se están lanzando (aún sin terminal). */
  private readonly pending = new Map<GithubSetupTask, Promise<SetupTaskInfo>>()
  /** Código y página del `gh-login` en marcha. */
  private device: GithubDeviceEvent | null = null
  private readonly cacheMs: number
  private readonly now: () => number

  constructor(private readonly deps: GithubServiceDeps) {
    this.cacheMs = deps.cacheMs ?? GITHUB_STATUS_CACHE_MS
    this.now = deps.now ?? Date.now
  }

  /** `github:status`. Nunca lanza. */
  status(options: GithubStatusOptions = {}): Promise<GithubStatus> {
    const cached = this.cached
    if (!options.refresh && cached && this.now() - cached.at < this.cacheMs) return Promise.resolve({ ...cached.status })
    return this.check()
  }

  /** `github:tasks`: las dos tareas de esta ejecución y el código del inicio de sesión en marcha. */
  tasks(): GithubTasks {
    return {
      install: this.deps.setup.get('install-gh'),
      login: this.deps.setup.get('gh-login'),
      device: this.device ? { ...this.device } : null
    }
  }

  /**
   * Lanza `install-gh` o `gh-login` en una terminal visible; si ya hay una igual en marcha, devuelve esa. Lanza (en
   * español) si no se puede: sin `gh` para iniciar sesión, sin winget para instalar o con la otra tarea en marcha.
   */
  run(task: GithubSetupTask, cols: number, rows: number): Promise<SetupTaskInfo> {
    const current = this.deps.setup.get(task)
    if (current?.status === 'running') return Promise.resolve(current)
    const pending = this.pending.get(task)
    if (pending) return pending
    const other: GithubSetupTask = task === 'install-gh' ? 'gh-login' : 'install-gh'
    if (this.pending.has(other) || this.deps.setup.isRunning(other)) {
      return Promise.reject(new Error(task === 'gh-login' ? INSTALL_RUNNING_MESSAGE : LOGIN_RUNNING_MESSAGE))
    }
    const promise = this.start(task, cols, rows).finally(() => this.pending.delete(task))
    this.pending.set(task, promise)
    return promise
  }

  private async start(task: GithubSetupTask, cols: number, rows: number): Promise<SetupTaskInfo> {
    const login = task === 'gh-login'
    const base = await this.deps.getEnv()
    const found = login ? await this.deps.client.loginCommand() : await this.deps.client.installCommand()
    if (!found) throw new Error(login ? NO_GH_MESSAGE : NO_WINGET_MESSAGE)
    const gh = this.forTerminal(found, base)
    const watcher = login ? createDeviceLoginWatcher() : null
    if (login) this.device = null
    const noBrowser = login ? ghNoBrowserEnv(this.deps.execPath, this.deps.electron) : {}
    return this.deps.setup.run(task, cols, rows, {
      command: buildSpawnCommand(gh.file, gh.args, this.deps.platform),
      env: withVars(ghTerminalEnv(base), noBrowser),
      // Después de `buildPtyEnv`, que quita las `ELECTRON_*` y `ORQUESTA_*`.
      extraEnv: { ...this.fakeEnv(base), ...gh.extraEnv, ...noBrowser },
      onData: watcher ? (chunk) => this.onLoginOutput(watcher, chunk) : undefined,
      onExit: () => void this.afterTask(task)
    })
  }

  /**
   * Solo pruebas: un script falso que ejecutaría Electron en modo Node, en Windows, con el `node` del PATH (como el
   * `claude` falso de los e2e). Electron es una aplicación de ventana y en una pseudoconsola (ConPTY) no saca nada
   * por la terminal. Las CLIs de verdad (`gh.exe`, `winget.exe`) son de consola y van tal cual.
   */
  private forTerminal(gh: GhCommand, base: Env): GhCommand {
    const { testCli, electron, platform, execPath } = this.deps
    if (!testCli || !electron || platform !== 'win32' || gh.file !== execPath) return gh
    const node = (this.deps.findNode ?? ((env) => findNodeForTests({ env, platform })))(base)
    return node ? { ...gh, file: node } : gh
  }

  /** Las variables de las CLIs falsas (solo pruebas). */
  private fakeEnv(base: Env): Record<string, string> {
    if (!this.deps.testCli) return {}
    return Object.fromEntries(Object.entries(base).filter(([key]) => key.toUpperCase().startsWith(FAKE_ENV_PREFIX)))
  }

  /** Salida del inicio de sesión: el código y la página, en cuanto cambian (nada más sale de aquí). */
  private onLoginOutput(watcher: ReturnType<typeof createDeviceLoginWatcher>, chunk: string): void {
    const found = watcher.push(chunk)
    if (!found) return
    const parsed = GithubDeviceLoginSchema.safeParse(found)
    // La tarea ya está apuntada: la salida llega después de lanzarla.
    const taskId = this.deps.setup.get('gh-login')?.id
    if (!parsed.success || !taskId) return
    this.device = { taskId, code: parsed.data.code, url: parsed.data.url }
    this.deps.emitDevice({ ...this.device })
  }

  private async afterTask(task: GithubSetupTask): Promise<void> {
    if (task === 'gh-login') this.device = null
    try {
      if (task === 'install-gh') await this.deps.refreshPath()
      // Una comprobación que empezó antes de terminar la tarea no vale: se espera y se hace otra.
      await this.checking?.catch(() => undefined)
      const before = this.cached?.status ?? null
      const status = await this.check()
      // Siempre se avisa (si `remember` no lo hizo ya por ser otro estado).
      if (!before || sameGithubStatus(before, status)) this.deps.emitChanged({ ...status })
    } catch (error) {
      console.error('[github] No se pudo comprobar el estado tras la tarea:', error)
    }
  }

  /** Comprueba ahora (una sola comprobación a la vez: las llamadas de mientras esperan a esa). */
  private check(): Promise<GithubStatus> {
    this.checking ??= this.deps.client
      .status()
      .catch(
        (): GithubStatus => ({ installed: false, loggedIn: false, host: GITHUB_HOST, problem: 'error', message: BAD_STATUS_MESSAGE })
      )
      .then((raw) => this.remember(validGithubStatus(raw)))
      .finally(() => {
        this.checking = null
      })
    return this.checking.then((status) => ({ ...status }))
  }

  private remember(status: GithubStatus): GithubStatus {
    const previous = this.cached?.status ?? null
    this.cached = { status, at: this.now() }
    if (previous && !sameGithubStatus(previous, status)) this.deps.emitChanged({ ...status })
    return status
  }
}
