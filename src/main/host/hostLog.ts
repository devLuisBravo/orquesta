// Registro del anfitrión cuando corre aparte (`host/main.ts`): `<userData>/logs/host.log`. Lanzado por el visor va
// sin consola (`detached`, `stdio: 'ignore'`), así que `console.log/info/warn/error/debug` se escriben aquí, una
// línea por llamada con fecha local y nivel.
//
// - Rotación al arrancar: si el log pasa de 5 MB, pasa a `host.1.log` (solo un respaldo: el anterior se pierde).
//   Si otro anfitrión lo tiene abierto, Windows deja renombrarlo y ese sigue escribiendo en `host.1.log`.
// - Escritura sin bloquear (stream de append); `close()` vacía lo pendiente antes de `process.exit`.
// - Si el archivo falla (disco lleno, permisos), se deja de escribir en él sin tirar el anfitrión.

import { createWriteStream, promises as fs } from 'node:fs'
import type { WriteStream } from 'node:fs'
import { join } from 'node:path'
import { formatWithOptions } from 'node:util'

export const HOST_LOG_DIR = 'logs'
export const HOST_LOG_FILE = 'host.log'
export const HOST_LOG_BACKUP_FILE = 'host.1.log'
export const HOST_LOG_MAX_BYTES = 5 * 1024 * 1024
/** Tope para vaciar el log al cerrar (un stream atascado no puede impedir la salida). */
const CLOSE_TIMEOUT_MS = 2000

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface HostLogPaths {
  dir: string
  file: string
  backup: string
}

export function hostLogPaths(userDataDir: string): HostLogPaths {
  const dir = join(userDataDir, HOST_LOG_DIR)
  return { dir, file: join(dir, HOST_LOG_FILE), backup: join(dir, HOST_LOG_BACKUP_FILE) }
}

/**
 * Si `file` pasa de `maxBytes`, lo mueve a `backup` (sustituyendo el que hubiera). Devuelve si rotó. Sin archivo
 * o si no se puede, no hace nada (se sigue añadiendo al mismo).
 */
export async function rotateLog(file: string, backup: string, maxBytes: number = HOST_LOG_MAX_BYTES): Promise<boolean> {
  try {
    const { size } = await fs.stat(file)
    if (size <= maxBytes) return false
    await fs.rm(backup, { force: true })
    await fs.rename(file, backup)
    return true
  } catch {
    return false
  }
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0')

/** `2026-12-07 14:05:03.123` en hora local. */
export function formatTimestamp(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
  )
}

/** Una línea del log: fecha, nivel y lo mismo que escribiría `console` (sin colores). */
export function formatLogLine(date: Date, level: LogLevel, args: readonly unknown[]): string {
  return `${formatTimestamp(date)} ${level.toUpperCase().padEnd(5)} ${formatWithOptions({ colors: false }, ...args)}\n`
}

const CONSOLE_LEVELS = { log: 'info', info: 'info', warn: 'warn', error: 'error', debug: 'debug' } as const
type ConsoleMethod = keyof typeof CONSOLE_LEVELS

export interface HostLogOptions {
  maxBytes?: number
  now?: () => Date
}

export class HostLog {
  private closed = false
  private broken = false
  private closing: Promise<void> | null = null

  private constructor(
    readonly paths: HostLogPaths,
    private readonly stream: WriteStream,
    private readonly now: () => Date
  ) {
    stream.on('error', (error) => {
      this.broken = true
      process.stderr.write(`[host] No se puede escribir en ${paths.file}: ${error.message}\n`)
    })
  }

  /** Crea `logs/`, rota si hace falta y abre `host.log` para añadir. */
  static async open(userDataDir: string, options: HostLogOptions = {}): Promise<HostLog> {
    const paths = hostLogPaths(userDataDir)
    await fs.mkdir(paths.dir, { recursive: true })
    await rotateLog(paths.file, paths.backup, options.maxBytes)
    const stream = createWriteStream(paths.file, { flags: 'a', encoding: 'utf8' })
    return new HostLog(paths, stream, options.now ?? (() => new Date()))
  }

  write(level: LogLevel, args: readonly unknown[]): void {
    if (this.closed || this.broken) return
    this.stream.write(formatLogLine(this.now(), level, args))
  }

  /**
   * Manda `console.log/info/warn/error/debug` al log. Con `tee`, también a la consola de antes (p. ej. si se
   * arrancó a mano desde una terminal). Devuelve cómo dejar `console` como estaba.
   */
  captureConsole(options: { tee?: boolean } = {}): () => void {
    const original = new Map<ConsoleMethod, (...args: unknown[]) => void>()
    for (const method of Object.keys(CONSOLE_LEVELS) as ConsoleMethod[]) {
      const previous = console[method]
      original.set(method, previous)
      console[method] = (...args: unknown[]) => {
        this.write(CONSOLE_LEVELS[method], args)
        if (options.tee) previous.apply(console, args)
      }
    }
    return () => {
      for (const [method, previous] of original) console[method] = previous
    }
  }

  /** Vacía lo pendiente y cierra el archivo (antes de `process.exit`). Idempotente. */
  close(): Promise<void> {
    this.closing ??= new Promise<void>((resolve) => {
      this.closed = true
      if (this.stream.destroyed || this.stream.closed) return resolve()
      const timer = setTimeout(resolve, CLOSE_TIMEOUT_MS)
      this.stream.end(() => {
        clearTimeout(timer)
        resolve()
      })
    })
    return this.closing
  }
}
