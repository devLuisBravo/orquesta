// El PowerShell de larga vida que mide en Windows lo que Node no sabe (`healthProbe.ps1`): temperatura, red, GPU y
// unidades fijas. Uno por anfitrión, arrancado al pedir la primera muestra y soltado con `release()` (sin visores) o al
// cerrar. Cada muestra es una línea: `s` por stdin y una línea JSON por stdout. Arrancar PowerShell cuesta ~2 s de CPU,
// por eso no se lanza uno por muestra.
//
// Nunca lanza ni ensucia el log: un fallo da una muestra null. Tras `MAX_FAILURES` seguidos (no arranca, no contesta a
// tiempo o se cae) descansa `RETRY_AFTER_MS`; sin PowerShell, ya no lo intenta más. Cada cosa se anota una sola vez.
//
// El script se escribe en `<userData>/health-probe.ps1` (con BOM: PowerShell 5.1 lee sin él en la página de códigos
// del sistema) y se ejecuta con `-ExecutionPolicy Bypass`, solo para ese proceso.

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { writeFileAtomic } from '../../store/appStore'
import probeSource from './healthProbe.ps1?raw'
import { parseProbeLine } from './parse'
import type { ProbeSample } from './parse'

export const PROBE_SCRIPT_FILE = 'health-probe.ps1'
/** La primera muestra de un PowerShell recién lanzado (arranque y primera lectura de los contadores). */
export const PROBE_START_TIMEOUT_MS = 20_000
export const PROBE_SAMPLE_TIMEOUT_MS = 8_000
export const PROBE_MAX_FAILURES = 3
export const PROBE_RETRY_AFTER_MS = 10 * 60_000

/** Lanza el PowerShell con el script (los tests lo sustituyen). */
export type SpawnProbe = (scriptPath: string) => ChildProcess

/** `powershell.exe` de Windows por su ruta (no el primero del PATH). */
export function powershellPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env['SystemRoot'] ?? env['SYSTEMROOT'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

const spawnPowershell: SpawnProbe = (scriptPath) =>
  spawn(powershellPath(), ['-NoProfile', '-NonInteractive', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore']
  })

export interface WindowsProbeOptions {
  userDataDir: string
  spawn?: SpawnProbe
  writeScript?: (path: string, content: string) => Promise<void>
  now?: () => number
  startTimeoutMs?: number
  sampleTimeoutMs?: number
}

interface Waiting {
  resolve(line: string | null): void
  timer: NodeJS.Timeout
}

export class WindowsProbe {
  private child: ChildProcess | null = null
  /** El PowerShell actual ya contestó una vez (las siguientes tienen el límite corto). */
  private warm = false
  private waiting: Waiting | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private failures = 0
  private pausedUntil = 0
  private script: Promise<string> | null = null
  private readonly logged = new Set<string>()
  private readonly now: () => number

  constructor(private readonly options: WindowsProbeOptions) {
    this.now = options.now ?? Date.now
  }

  /** Una muestra (de una en una); null si no se pudo. Nunca lanza. */
  sample(): Promise<ProbeSample | null> {
    const run = this.queue.then(() => this.sampleNow())
    this.queue = run.catch(() => undefined)
    return run.catch(() => null)
  }

  /** Cierra el PowerShell (si lo hay); la siguiente muestra lanza otro. */
  release(): void {
    const child = this.child
    this.child = null
    this.warm = false
    this.settle(null)
    if (!child) return
    try {
      child.stdin?.end()
      child.kill()
    } catch {
      // Ya no está.
    }
  }

  private async sampleNow(): Promise<ProbeSample | null> {
    if (this.now() < this.pausedUntil) return null
    const child = await this.ensureChild()
    if (!child) return null
    const line = await this.request(child)
    if (line === null) {
      this.fail('Las métricas de este equipo no responden', true)
      return null
    }
    this.failures = 0
    return parseProbeLine(line)
  }

  private async ensureChild(): Promise<ChildProcess | null> {
    if (this.child) return this.child
    let scriptPath: string
    try {
      this.script ??= this.writeScript()
      scriptPath = await this.script
    } catch (error) {
      this.script = null
      this.fail(`No se pudo escribir el script de las métricas: ${error instanceof Error ? error.message : String(error)}`, false)
      return null
    }
    let child: ChildProcess
    try {
      child = (this.options.spawn ?? spawnPowershell)(scriptPath)
    } catch (error) {
      this.giveUp(error)
      return null
    }
    this.child = child
    this.warm = false
    child.stdin?.on('error', () => undefined)
    child.on('error', (error) => {
      if (this.child === child) this.child = null
      this.settle(null)
      this.giveUp(error)
    })
    child.on('exit', () => {
      if (this.child === child) this.child = null
      this.settle(null)
    })
    if (child.stdout) {
      const lines = createInterface({ input: child.stdout })
      lines.on('line', (line) => {
        if (this.child === child) this.settle(line)
      })
    }
    return child
  }

  private async writeScript(): Promise<string> {
    const path = join(this.options.userDataDir, PROBE_SCRIPT_FILE)
    // Con BOM: PowerShell 5.1 lee un .ps1 sin él en la página de códigos del sistema (los comentarios llevan acentos).
    await (this.options.writeScript ?? writeFileAtomic)(path, `\uFEFF${probeSource.replace(/^\uFEFF/, '')}`)
    return path
  }

  private request(child: ChildProcess): Promise<string | null> {
    return new Promise((resolve) => {
      const limit = this.warm
        ? (this.options.sampleTimeoutMs ?? PROBE_SAMPLE_TIMEOUT_MS)
        : (this.options.startTimeoutMs ?? PROBE_START_TIMEOUT_MS)
      const timer = setTimeout(() => {
        this.settle(null)
        // Colgado: fuera, y la siguiente lanza otro.
        if (this.child === child) this.release()
      }, limit)
      timer.unref()
      this.waiting = {
        timer,
        resolve: (line) => {
          if (line !== null) this.warm = true
          resolve(line)
        }
      }
      try {
        child.stdin?.write('s\n')
      } catch {
        this.settle(null)
      }
    })
  }

  private settle(line: string | null): void {
    const waiting = this.waiting
    if (!waiting) return
    this.waiting = null
    clearTimeout(waiting.timer)
    waiting.resolve(line)
  }

  /** Un fallo más; con `MAX_FAILURES` seguidos, descanso. */
  private fail(message: string, countIt: boolean): void {
    if (countIt) this.failures++
    if (!countIt || this.failures >= PROBE_MAX_FAILURES) {
      this.failures = 0
      this.pausedUntil = Math.max(this.pausedUntil, this.now() + PROBE_RETRY_AFTER_MS)
      this.release()
      this.logOnce(message, `[health] ${message}: se vuelve a intentar en ${PROBE_RETRY_AFTER_MS / 60_000} min.`)
    }
  }

  /** No se pudo lanzar PowerShell: sin `powershell.exe`, ya no se intenta más; si no, como un fallo. */
  private giveUp(error: unknown): void {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') {
      this.pausedUntil = Number.POSITIVE_INFINITY
      this.release()
      this.logOnce('enoent', '[health] Sin PowerShell: este equipo no dará temperatura, red ni GPU.')
      return
    }
    this.fail('No se pudo lanzar PowerShell para las métricas', true)
  }

  private logOnce(key: string, message: string): void {
    if (this.logged.has(key)) return
    this.logged.add(key)
    console.warn(message)
  }
}
