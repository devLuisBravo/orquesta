// Envoltorio inyectable de node-pty: agentManager depende de esta interfaz y los tests usan un PTY falso.

import * as nodePty from 'node-pty'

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

export const nodePtyFactory: PtyFactory = (options) => {
  const pty = nodePty.spawn(options.file, options.args, {
    name: 'xterm-256color',
    cwd: options.cwd,
    env: options.env,
    cols: options.cols,
    rows: options.rows
  })
  return {
    get pid() {
      return pty.pid
    },
    onData: (listener) => pty.onData(listener),
    onExit: (listener) => pty.onExit(listener),
    write: (data) => pty.write(data),
    resize: (cols, rows) => pty.resize(cols, rows),
    kill: () => pty.kill()
  }
}
