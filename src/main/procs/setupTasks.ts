// Tareas de la bienvenida (instalar Claude Code, iniciar sesión) en una terminal visible.
// Los comandos están fijos aquí: del renderer solo llega el nombre de la tarea.

import { randomUUID } from 'node:crypto'
import type { SetupTask, SetupTaskInfo } from '@shared/types'
import { buildPtyEnv } from '../agents/agentManager'
import { buildSpawnCommand } from '../agents/buildArgs'
import type { Env } from '../env/shellEnv'
import type { ProcRunner, ProcSpawn } from './procRunner'

export const INSTALL_PS1 = 'irm https://claude.ai/install.ps1 | iex'
export const INSTALL_SH = 'curl -fsSL https://claude.ai/install.sh | bash'

export const NO_CLAUDE_FOR_LOGIN =
  'No se encontró el ejecutable de claude. Instálalo primero y vuelve a comprobarlo.'

/** Ejecutable y argumentos de una tarea. Lanza (en español) si no se puede ejecutar. */
export function setupCommand(
  task: SetupTask,
  platform: NodeJS.Platform,
  claudePath: string | null,
  comspec?: string
): Pick<ProcSpawn, 'file' | 'args'> {
  if (task === 'install-claude') {
    if (platform === 'win32') {
      return { file: 'powershell.exe', args: `-NoProfile -ExecutionPolicy Bypass -Command "${INSTALL_PS1}"` }
    }
    return { file: '/bin/bash', args: ['-lc', INSTALL_SH] }
  }
  if (!claudePath) throw new Error(NO_CLAUDE_FOR_LOGIN)
  return buildSpawnCommand(claudePath, ['auth', 'login'], platform, comspec)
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

export class SetupManager {
  private readonly tasks = new Map<SetupTask, SetupTaskInfo>()
  private readonly starting = new Map<SetupTask, Promise<SetupTaskInfo>>()
  private readonly newId: () => string

  constructor(private readonly deps: SetupManagerDeps) {
    this.newId = deps.newId ?? randomUUID
  }

  /** Lanza la tarea; si ya hay una del mismo tipo en marcha, devuelve esa. */
  run(task: SetupTask, cols: number, rows: number): Promise<SetupTaskInfo> {
    const current = this.tasks.get(task)
    if (current?.status === 'running') return Promise.resolve({ ...current })
    const pending = this.starting.get(task)
    if (pending) return pending
    const promise = this.start(task, cols, rows).finally(() => this.starting.delete(task))
    this.starting.set(task, promise)
    return promise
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

  private async start(task: SetupTask, cols: number, rows: number): Promise<SetupTaskInfo> {
    const env = await this.deps.getEnv()
    const claudePath = task === 'login' ? await this.deps.getClaudePath() : null
    const command = setupCommand(task, this.deps.platform, claudePath, env['ComSpec'] ?? env['COMSPEC'])

    const previous = this.tasks.get(task)
    if (previous) this.deps.procs.forget(previous.id)

    const info: SetupTaskInfo = { id: this.newId(), task, status: 'running', exitCode: null }
    try {
      this.deps.procs.start(
        info.id,
        { ...command, cwd: this.deps.homeDir, env: buildPtyEnv(env), cols, rows },
        {
          onExit: (exitCode) => {
            info.status = 'exited'
            info.exitCode = exitCode
            this.deps.emitUpdate({ ...info })
          }
        }
      )
    } catch (error) {
      throw new Error(`No se pudo lanzar la tarea: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error
      })
    }
    this.tasks.set(task, info)
    this.deps.emitUpdate({ ...info })
    return { ...info }
  }
}
