// Envoltorio inyectable de node-pty: agentManager depende de esta interfaz y los tests usan un PTY falso.

import * as nodePty from 'node-pty'
import { windowsProcessOps } from '../agents/processTree'
import { conptyHandlesOf, releaseWhenUnused, sharedProcessList } from './conptyRelease'

export interface Disposable {
  dispose(): void
}

export interface PtyExitEvent {
  exitCode: number
  signal?: number
}

export interface PtyProcess {
  readonly pid: number
  onData(listener: (data: string) => void): Disposable
  onExit(listener: (event: PtyExitEvent) => void): Disposable
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
}

export interface PtySpawnOptions {
  file: string
  /** En Windows, una línea de comandos ya entrecomillada (string) para que node-pty no la toque. */
  args: string[] | string
  cwd: string
  env: Record<string, string>
  cols: number
  rows: number
}

export type PtyFactory = (options: PtySpawnOptions) => PtyProcess

/** Lista de procesos de las comprobaciones de la consola: una para todas las que coinciden. */
const listForConsoles = sharedProcessList(() => windowsProcessOps.list())

/**
 * node-pty real. En Windows, cuando el proceso sale solo, cierra también su consola (ConPTY) en cuanto no quede ningún
 * proceso suyo vivo en ella (`conptyRelease.ts`); si la cerró `kill()`, no hace falta.
 */
export const nodePtyFactory: PtyFactory = (options) => {
  const spawnedAt = Date.now()
  const pty = nodePty.spawn(options.file, options.args, {
    name: 'xterm-256color',
    cwd: options.cwd,
    env: options.env,
    cols: options.cols,
    rows: options.rows
  })
  const conpty = process.platform === 'win32' ? conptyHandlesOf(pty) : null
  let killed = false
  if (conpty) {
    const rootPid = pty.pid
    pty.onExit(() => {
      if (killed) return
      void releaseWhenUnused(conpty, rootPid, spawnedAt, {
        listProcesses: listForConsoles,
        schedule: (run, ms) => setTimeout(run, ms).unref(),
        log: (message) => console.info(message)
      })
    })
  }
  return {
    get pid() {
      return pty.pid
    },
    onData: (listener) => pty.onData(listener),
    onExit: (listener) => pty.onExit(listener),
    write: (data) => pty.write(data),
    resize: (cols, rows) => pty.resize(cols, rows),
    kill: () => {
      // Ya salió (aunque node-pty aún no haya emitido `exit`): su `kill()` no cerraría la consola y mataría el PID,
      // que Windows ya puede haber dado a otro proceso. La consola la cierra el `exit` de arriba.
      if (conpty?.exited()) return
      killed = true
      pty.kill()
    }
  }
}
