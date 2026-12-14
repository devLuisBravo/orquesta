// Tareas de la bienvenida (instalar Claude Code o Grok, iniciar sesión) en una terminal visible.
// Los comandos están fijos aquí: del renderer solo llega el nombre de la tarea (y, al iniciar sesión, la cuenta,
// cuyo entorno con su `CLAUDE_CONFIG_DIR` lo pone main). Las de GitHub (`install-gh`, `gh-login`) traen su comando
// y su entorno de `host/githubService.ts` (`SetupRunOptions.command`, `env` y `extraEnv`).

import { randomUUID } from 'node:crypto'
import type { SetupTask, SetupTaskInfo } from '@shared/types'
import { buildPtyEnv } from '../agents/ptyEnv'
import { buildSpawnCommand } from '../agents/buildArgs'
import type { Env } from '../env/shellEnv'
import type { ProcRunner, ProcSpawn } from './procRunner'

export const INSTALL_PS1 = 'irm https://claude.ai/install.ps1 | iex'
export const INSTALL_SH = 'curl -fsSL https://claude.ai/install.sh | bash'
/** Instaladores oficiales de Grok (`user-guide/01-getting-started.md`): el de PowerShell deja `~/.grok/bin` en el PATH. */
export const GROK_INSTALL_PS1 = 'irm https://x.ai/cli/install.ps1 | iex'
export const GROK_INSTALL_SH = 'curl -fsSL https://x.ai/cli/install.sh | bash'

/** Un instalador oficial: en Windows con PowerShell directamente (sin cmd en medio); en los demás, con bash. */
function installerCommand(platform: NodeJS.Platform, ps1: string, sh: string): Pick<ProcSpawn, 'file' | 'args'> {
  if (platform === 'win32') {
    return { file: 'powershell.exe', args: `-NoProfile -ExecutionPolicy Bypass -Command "${ps1}"` }
  }
  return { file: '/bin/bash', args: ['-lc', sh] }
}

export const NO_CLAUDE_FOR_LOGIN =
  'No se encontró el ejecutable de claude. Instálalo primero y vuelve a comprobarlo.'

/** Una tarea sin comando fijo aquí (las de GitHub) lanzada sin el suyo. */
export const NO_COMMAND_FOR_TASK = 'Esta tarea no se puede lanzar así.'

/** Ejecutable y argumentos de una tarea. Lanza (en español) si no se puede ejecutar. */
export function setupCommand(
  task: SetupTask,
  platform: NodeJS.Platform,
  claudePath: string | null,
  comspec?: string
): Pick<ProcSpawn, 'file' | 'args'> {
  if (task === 'install-claude') return installerCommand(platform, INSTALL_PS1, INSTALL_SH)
  if (task === 'install-grok') return installerCommand(platform, GROK_INSTALL_PS1, GROK_INSTALL_SH)
  if (task !== 'login') throw new Error(NO_COMMAND_FOR_TASK)
  if (!claudePath) throw new Error(NO_CLAUDE_FOR_LOGIN)
  return buildSpawnCommand(claudePath, LOGIN_ARGS, platform, comspec)
}

/** Inicio de sesión con la suscripción de Claude (el navegador lo abre `claude`; Orquesta nunca ve credenciales). */
export const LOGIN_ARGS = ['auth', 'login', '--claudeai']

export interface SetupRunOptions {
  /** Inicio de sesión de una cuenta: una tarea por cuenta (en paralelo con las de otras cuentas). */
  accountId?: string
  /** Entorno de la tarea (el de la cuenta, con su `CLAUDE_CONFIG_DIR`); omitido = `getEnv()`. Pasa por `buildPtyEnv`. */
  env?: Env
  /**
   * Variables que se ponen después de `buildPtyEnv` (que quita las `ELECTRON_*` y `ORQUESTA_*`): p. ej. el
   * `ELECTRON_RUN_AS_NODE` con el que se ejecuta una CLI de pruebas.
   */
  extraEnv?: Record<string, string>
  /** Ejecutable y argumentos (las tareas de GitHub); omitido = el fijo de `setupCommand`. */
  command?: Pick<ProcSpawn, 'file' | 'args'>
  /** Salida en bruto de la terminal, tal como llega (p. ej. para leer el código del inicio de sesión de GitHub). */
  onData?(data: string): void
  /** Al terminar (p. ej. para volver a comprobar la sesión de la cuenta). */
  onExit?(exitCode: number | null): void
}

export interface SetupManagerDeps {
  procs: ProcRunner
  platform: NodeJS.Platform
  homeDir: string
  getEnv(): Promise<Env>
  /** `claude` encontrado (o null). */
  getClaudePath(): Promise<string | null>
  emitUpdate(info: SetupTaskInfo): void
  newId?: () => string
}

const taskKey = (task: SetupTask, accountId?: string): string => (accountId ? `${task}:${accountId}` : task)

export class SetupManager {
  /** Por tarea y cuenta (`login:<id>`); las de instalar (`install-claude`, `install-grok`) van solas. */
  private readonly tasks = new Map<string, SetupTaskInfo>()
  private readonly starting = new Map<string, Promise<SetupTaskInfo>>()
  private readonly newId: () => string

  constructor(private readonly deps: SetupManagerDeps) {
    this.newId = deps.newId ?? randomUUID
  }

  /** Lanza la tarea; si ya hay una igual (misma tarea y cuenta) en marcha, devuelve esa. */
  run(task: SetupTask, cols: number, rows: number, options: SetupRunOptions = {}): Promise<SetupTaskInfo> {
    const key = taskKey(task, options.accountId)
    const current = this.tasks.get(key)
    if (current?.status === 'running') return Promise.resolve({ ...current })
    const pending = this.starting.get(key)
    if (pending) return pending
    const promise = this.start(key, task, cols, rows, options).finally(() => this.starting.delete(key))
    this.starting.set(key, promise)
    return promise
  }

  /** La última tarea de ese tipo (y cuenta) de esta ejecución; null si no hubo. */
  get(task: SetupTask, accountId?: string): SetupTaskInfo | null {
    const info = this.tasks.get(taskKey(task, accountId))
    return info ? { ...info } : null
  }

  /** ¿Hay una tarea en marcha (o arrancando) de ese tipo y cuenta? */
  isRunning(task: SetupTask, accountId?: string): boolean {
    const key = taskKey(task, accountId)
    return this.starting.has(key) || this.tasks.get(key)?.status === 'running'
  }

  /** Termina la tarea de esa cuenta si sigue en marcha (p. ej. al quitar la cuenta) y la olvida. */
  async stop(task: SetupTask, accountId?: string, graceMs = 2000): Promise<void> {
    const key = taskKey(task, accountId)
    await this.starting.get(key)?.catch(() => undefined)
    const info = this.tasks.get(key)
    if (!info) return
    if (info.status === 'running') {
      this.deps.procs.kill(info.id)
      if (!(await this.deps.procs.waitExit(info.id, graceMs))) this.deps.procs.abandon(info.id)
    }
    this.deps.procs.forget(info.id)
    this.tasks.delete(key)
  }

  /** Al cerrar la app: termina las tareas que sigan en marcha (instalación o inicio de sesión a medias). */
  async killAll(graceMs = 2000): Promise<void> {
    const running = [...this.tasks.values()].filter((t) => t.status === 'running')
    await Promise.allSettled(
      running.map(async (t) => {
        this.deps.procs.kill(t.id)
        if (!(await this.deps.procs.waitExit(t.id, graceMs))) this.deps.procs.abandon(t.id)
      })
    )
  }

  private async start(
    key: string,
    task: SetupTask,
    cols: number,
    rows: number,
    options: SetupRunOptions
  ): Promise<SetupTaskInfo> {
    const env = options.env ?? (await this.deps.getEnv())
    let command = options.command
    if (!command) {
      const claudePath = task === 'login' ? await this.deps.getClaudePath() : null
      command = setupCommand(task, this.deps.platform, claudePath, env['ComSpec'] ?? env['COMSPEC'])
    }

    const previous = this.tasks.get(key)
    if (previous) this.deps.procs.forget(previous.id)

    const info: SetupTaskInfo = { id: this.newId(), task, status: 'running', exitCode: null }
    if (options.accountId) info.accountId = options.accountId
    try {
      this.deps.procs.start(
        info.id,
        { ...command, cwd: this.deps.homeDir, env: { ...buildPtyEnv(env), ...options.extraEnv }, cols, rows },
        {
          onData: options.onData,
          onExit: (exitCode) => {
            info.status = 'exited'
            info.exitCode = exitCode
            this.deps.emitUpdate({ ...info })
            try {
              options.onExit?.(exitCode)
            } catch (error) {
              console.error('[setup] Error tras terminar la tarea:', error)
            }
          }
        }
      )
    } catch (error) {
      throw new Error(`No se pudo lanzar la tarea: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error
      })
    }
    this.tasks.set(key, info)
    this.deps.emitUpdate({ ...info })
    return { ...info }
  }
}
