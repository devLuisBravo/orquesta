// «Actualizar ahora» (Windows, con el ZIP portátil o con el Setup): descarga el ZIP de la versión nueva de GitHub,
// deja un script de PowerShell que espera a que Orquesta se cierre (la ventana y el anfitrión de esta máquina, que
// corre con el mismo `Orquesta.exe` y tiene abiertos `app.asar` y `pty.node`), lo descomprime encima de la carpeta
// de instalación y vuelve a abrir Orquesta con los mismos argumentos. Nunca se ejecuta nada descargado: solo se
// descomprime. Al volver, la ventana lanza el anfitrión nuevo, que reanuda los agentes que seguían vivos.
// Con el Setup (`%LOCALAPPDATA%\Programs\orquesta`, por usuario: no hacen falta permisos) es igual: el ZIP trae los
// mismos archivos, el desinstalador se queda y borra la carpeta entera, y el script pone la versión nueva en la
// entrada de «Aplicaciones instaladas» (`nsisInstall.ts`).
// Las rutas de la instalación son de Windows (`path.win32`, sin depender del SO que ejecuta el código);
// las de la carpeta temporal (`join`) son del sistema de archivos real donde corre la app.

import { promises as nodeFs } from 'node:fs'
import { join, win32 } from 'node:path'
import type { UpdateCheckResult, UpdateInfo, UpdateProgress } from '@shared/types'
import { NSIS_REGISTRY } from '../nsisInstall'
import { DOWNLOAD_RE, normalizeVersion } from './updateChecker'

export const EXE_NAME = 'Orquesta.exe'
export const SCRIPT_FILE = 'update.ps1'
export const ZIP_FILE = 'update.zip'
export const LOG_FILE = 'update.log'
/** Un ZIP de Orquesta pesa más de 100 MB: menos de 10 MB no es la app. */
export const MIN_ZIP_BYTES = 10 * 1024 * 1024
export const MAX_ZIP_BYTES = 1024 * 1024 * 1024
export const PROGRESS_INTERVAL_MS = 250
/** Sin recibir datos durante este tiempo, la descarga se da por fallida. */
export const STALL_TIMEOUT_MS = 60_000
export const WAIT_FOR_EXIT_S = 60
export const EXTRACT_RETRIES = 5
/** Lo que puede tardar el PowerShell que lanza el script (normalmente menos de 1 s). */
export const LAUNCHER_TIMEOUT_MS = 20_000

/** Dónde está instalada la app: la carpeta de `Orquesta.exe`. */
export interface InstallLocation {
  isPackaged: boolean
  platform: NodeJS.Platform
  execPath: string
  exists(path: string): boolean
}

/**
 * Carpeta de instalación, o null si no se puede actualizar ahí: el ejecutable tiene que ser `Orquesta.exe`,
 * existir y no estar dentro de `node_modules` (en desarrollo es el `electron.exe` de `node_modules`).
 */
export function installDirFor(loc: InstallLocation): string | null {
  if (!loc.isPackaged || loc.platform !== 'win32') return null
  if (win32.basename(loc.execPath).toLowerCase() !== EXE_NAME.toLowerCase()) return null
  if (loc.execPath.split(/[\\/]+/).some((part) => part.toLowerCase() === 'node_modules')) return null
  const dir = win32.dirname(loc.execPath)
  return loc.exists(win32.join(dir, EXE_NAME)) ? dir : null
}

/** ¿Se ofrece «Actualizar ahora»? App empaquetada en Windows y versión nueva con ZIP de GitHub Releases. */
export function canInstallUpdate(loc: InstallLocation, update: UpdateInfo | null | undefined): boolean {
  const url = update?.downloadUrl
  return !!url && DOWNLOAD_RE.test(url) && url.toLowerCase().endsWith('.zip') && installDirFor(loc) !== null
}

/**
 * Un argumento en una línea de comandos de Windows (reglas de `CommandLineToArgvW`, que usa Chromium):
 * comillas si hace falta y barras invertidas dobladas delante de una comilla y al final.
 */
export function quoteWindowsArg(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg
  let out = '"'
  let slashes = 0
  for (const ch of arg) {
    if (ch === '\\') {
      slashes++
      continue
    }
    out += ch === '"' ? `${'\\'.repeat(slashes * 2 + 1)}"` : `${'\\'.repeat(slashes)}${ch}`
    slashes = 0
  }
  return `${out}${'\\'.repeat(slashes * 2)}"`
}

/** Cadena literal de PowerShell entre comillas simples. PowerShell también trata \u2018 \u2019 \u201A \u201B como comillas simples. */
export function psQuote(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, (c) => c + c)}'`
}

export interface UpdateScriptInput {
  /** PIDs de Orquesta (la ventana y su anfitrión), que tienen que haber terminado antes de descomprimir. */
  pids: readonly number[]
  zipPath: string
  installDir: string
  /** `Orquesta.exe` que se vuelve a abrir al terminar (pase lo que pase). */
  exePath: string
  /** Argumentos con los que se vuelve a abrir (`process.argv.slice(1)`). */
  args: readonly string[]
  /** Carpeta temporal: se borra si todo va bien; si no, queda con `update.log`. */
  workDir: string
  /** Versión que se instala: la que muestra «Aplicaciones instaladas» si la carpeta es la del Setup. */
  version: string
  /** Claves del Setup en el registro (por defecto, las de `nsisInstall.ts`; los tests usan otras). */
  registry?: { installKey: string; uninstallKey: string }
}

/** Script de PowerShell 5.1 que hace la actualización. Los datos van como literales entre comillas simples. */
export function buildUpdateScript(input: UpdateScriptInput): string {
  if (input.pids.length === 0 || input.pids.some((pid) => !Number.isInteger(pid) || pid <= 0)) {
    throw new Error('PID no válido.')
  }
  // La de `updateChecker` tal cual (sin `v` ni espacios): nada más llega al registro.
  if (normalizeVersion(input.version) !== input.version) throw new Error('Versión no válida.')
  const registry = input.registry ?? NSIS_REGISTRY
  const argLine = input.args.map(quoteWindowsArg).join(' ')
  const lines = [
    '# Actualizacion de Orquesta (generado por Orquesta). Solo descomprime el ZIP y vuelve a abrir la app.',
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    // Si la app se abrió desde PowerShell 7, su PSModulePath se hereda y Windows PowerShell cargaría la versión
    // de PS7 del módulo de ZIP, que aquí falla («ExtractToDirectory» con 3 argumentos): se fija el del sistema.
    "try { Import-Module (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Archive') -Force } catch {}",
    `$OrquestaPids = @(${input.pids.join(', ')})`,
    `$ZipPath = ${psQuote(input.zipPath)}`,
    `$InstallDir = ${psQuote(input.installDir)}`,
    `$ExePath = ${psQuote(input.exePath)}`,
    `$ArgLine = ${psQuote(argLine)}`,
    `$WorkDir = ${psQuote(input.workDir)}`,
    `$Version = ${psQuote(input.version)}`,
    `$InstallKey = ${psQuote(registry.installKey)}`,
    `$UninstallKey = ${psQuote(registry.uninstallKey)}`,
    `$LogPath = Join-Path $WorkDir ${psQuote(LOG_FILE)}`,
    '$failed = $false',
    '',
    'function Write-UpdateLog([string]$Text) {',
    '  try {',
    "    Add-Content -LiteralPath $LogPath -Value ('[' + (Get-Date -Format o) + '] ' + $Text) -Encoding UTF8",
    '  } catch {}',
    '}',
    '',
    // Alguno de los PIDs sigue vivo y es Orquesta (un PID reutilizado por otro programa no cuenta).
    'function Test-OrquestaRunning {',
    '  foreach ($id in $OrquestaPids) {',
    '    $p = Get-Process -Id $id -ErrorAction SilentlyContinue',
    '    if ($p -and $p.ProcessName -eq [IO.Path]::GetFileNameWithoutExtension($ExePath)) { return $true }',
    '  }',
    '  return $false',
    '}',
    '',
    // Instalada con el Setup: «Aplicaciones instaladas» mostraría la versión que instaló. Solo si su entrada
    // existe y es de esta carpeta (una copia en ZIP en otra carpeta no toca la del Setup). Si falla, va al log.
    'function Update-InstalledVersion {',
    '  try {',
    '    if (-not (Test-Path -LiteralPath $UninstallKey) -or -not (Test-Path -LiteralPath $InstallKey)) { return }',
    '    $location = (Get-ItemProperty -LiteralPath $InstallKey).InstallLocation',
    '    if (-not $location) { return }',
    "    $here = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\\')",
    "    if ([IO.Path]::GetFullPath($location).TrimEnd('\\') -ne $here) { return }",
    "    Set-ItemProperty -LiteralPath $UninstallKey -Name 'DisplayVersion' -Value $Version",
    '    Write-UpdateLog ("Version en Aplicaciones instaladas: " + $Version)',
    '  } catch {',
    '    Write-UpdateLog ("No se pudo poner la version en Aplicaciones instaladas: " + $_.Exception.Message)',
    '  }',
    '}',
    '',
    'try {',
    `  $deadline = (Get-Date).AddSeconds(${WAIT_FOR_EXIT_S})`,
    '  while ((Test-OrquestaRunning) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 250 }',
    `  if (Test-OrquestaRunning) { throw ("Orquesta (PID " + ($OrquestaPids -join ', ') + ") no se cerro en ${WAIT_FOR_EXIT_S} s.") }`,
    '  $attempt = 0',
    '  while ($true) {',
    '    try {',
    '      Expand-Archive -LiteralPath $ZipPath -DestinationPath $InstallDir -Force',
    '      Write-UpdateLog ("Descomprimido en " + $InstallDir)',
    '      break',
    '    } catch {',
    '      $attempt++',
    `      if ($attempt -gt ${EXTRACT_RETRIES}) { throw }`,
    '      Write-UpdateLog ("Intento " + $attempt + ": " + $_.Exception.Message)',
    '      Start-Sleep -Seconds 2',
    '    }',
    '  }',
    '  Update-InstalledVersion',
    '} catch {',
    '  $failed = $true',
    '  Write-UpdateLog ("Error al actualizar: " + $_.Exception.Message)',
    '}',
    '',
    '# Se vuelve a abrir la version que haya (la nueva o, si algo fallo, la anterior).',
    'try {',
    "  if ($ArgLine -ne '') {",
    '    Start-Process -FilePath $ExePath -ArgumentList $ArgLine -WorkingDirectory $InstallDir',
    '  } else {',
    '    Start-Process -FilePath $ExePath -WorkingDirectory $InstallDir',
    '  }',
    '} catch {',
    '  $failed = $true',
    '  Write-UpdateLog ("No se pudo abrir Orquesta: " + $_.Exception.Message)',
    '}',
    '',
    'if (-not $failed) {',
    '  Set-Location -LiteralPath ([IO.Path]::GetTempPath())',
    '  Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue',
    '} else {',
    '  # Con fallo, el código de salida lo refleja (y `update.log` queda en la carpeta temporal).',
    '  exit 1',
    '}',
    ''
  ]
  return lines.join('\r\n')
}

/** Respuesta mínima de `fetch` que usa la descarga (el `body` de Node es iterable). */
export interface DownloadResponse {
  ok: boolean
  status: number
  /** URL final tras las redirecciones. */
  url?: string
  headers: { get(name: string): string | null }
  body: AsyncIterable<Uint8Array> | null
}

export type DownloadFetch = (
  url: string,
  init: { headers: Record<string, string>; redirect: 'follow'; signal: AbortSignal }
) => Promise<DownloadResponse>

/** Lo que usa la descarga del sistema de archivos. */
export interface DownloadFs {
  open(path: string, flags: 'w'): Promise<{ write(data: Uint8Array): Promise<unknown>; close(): Promise<void> }>
}

export interface DownloadOptions {
  url: string
  dest: string
  fetch: DownloadFetch
  /** Porcentaje (null si no hay `content-length`), como mucho cada `PROGRESS_INTERVAL_MS`. */
  onProgress(percent: number | null): void
  fs?: DownloadFs
  now?: () => number
  stallTimeoutMs?: number
}

/** Descarga `url` en `dest` y comprueba que parece un ZIP de la app. Devuelve los bytes. Errores en español. */
export async function downloadZip(opts: DownloadOptions): Promise<number> {
  const fs = opts.fs ?? nodeFs
  const now = opts.now ?? Date.now
  const controller = new AbortController()
  const stallMs = opts.stallTimeoutMs ?? STALL_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  const arm = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), stallMs)
  }
  arm()
  try {
    let response: DownloadResponse
    try {
      response = await opts.fetch(opts.url, {
        headers: { Accept: 'application/octet-stream', 'User-Agent': 'Orquesta-App' },
        redirect: 'follow',
        signal: controller.signal
      })
    } catch {
      throw new Error('No se pudo descargar la versión nueva. Revisa la conexión a internet.')
    }
    if (!response.ok || !response.body) throw new Error(`GitHub respondió con un error al descargar (${response.status}).`)
    if (response.url && !response.url.startsWith('https://')) throw new Error('La descarga no es https.')
    const lengthHeader = Number(response.headers.get('content-length'))
    const total = Number.isFinite(lengthHeader) && lengthHeader > 0 ? lengthHeader : null
    if (total !== null && total > MAX_ZIP_BYTES) throw new Error('La descarga es demasiado grande.')

    let received = 0
    let head = new Uint8Array(0)
    let lastEmit = Number.NEGATIVE_INFINITY
    const progress = (): void => {
      const t = now()
      if (t - lastEmit < PROGRESS_INTERVAL_MS) return
      lastEmit = t
      opts.onProgress(total === null ? null : Math.min(100, (received / total) * 100))
    }
    progress()
    const file = await fs.open(opts.dest, 'w')
    try {
      for await (const chunk of response.body) {
        arm()
        if (head.length < 2) head = Uint8Array.from([...head, ...chunk.subarray(0, 2 - head.length)])
        received += chunk.length
        if (received > MAX_ZIP_BYTES) throw new Error('La descarga es demasiado grande.')
        await file.write(chunk)
        progress()
      }
    } catch (error) {
      if (controller.signal.aborted) throw new Error('La descarga se quedó parada. Prueba otra vez.', { cause: error })
      throw error
    } finally {
      await file.close()
    }
    if (total !== null && received !== total) throw new Error('La descarga se cortó antes de terminar.')
    if (head[0] !== 0x50 || head[1] !== 0x4b) throw new Error('Lo descargado no es un ZIP.')
    if (received <= MIN_ZIP_BYTES) throw new Error('Lo descargado es demasiado pequeño para ser Orquesta.')
    return received
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export interface SpawnedProcess {
  on(event: 'exit', listener: (code: number | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  kill(): unknown
}

/**
 * Orden de PowerShell que lanza `update.ps1` fuera de Orquesta. Ni `detached` (PowerShell 5.1 sin consola
 * sale con 0 sin ejecutar nada) ni un hijo normal (libuv lo mete en un job que lo mata al cerrarse la app):
 * un PowerShell normal lo lanza con `Start-Process`; ese nieto queda fuera del job (libuv permite el
 * «silent breakaway») y tiene su propia consola, oculta.
 */
export function launcherCommand(powershell: string, scriptPath: string): string {
  const inner = `-NoProfile -ExecutionPolicy Bypass -File ${quoteWindowsArg(scriptPath)}`
  return `Start-Process -FilePath ${psQuote(powershell)} -WindowStyle Hidden -ArgumentList ${psQuote(inner)}`
}

/** Código de salida del proceso; error si no arranca o si tarda más de `timeoutMs` (entonces se mata). */
export function waitForExit(child: SpawnedProcess, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('No se pudo lanzar la actualización: PowerShell no respondió.'))
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve(code)
    })
  })
}

export interface UpdateInstallerDeps extends InstallLocation {
  /** `process.argv`: se vuelve a abrir con `argv.slice(1)`. */
  argv: readonly string[]
  /** PID de la ventana. */
  pid: number
  /** PID del anfitrión de esta máquina (`host:status` o `host.lock`); null si no se sabe. */
  hostPid(): Promise<number | null>
  /** `os.tmpdir()`. */
  tmpDir: string
  /** `%SystemRoot%`, para usar el `powershell.exe` del sistema. */
  systemRoot: string
  lastCheck(): UpdateCheckResult | null
  fetch: DownloadFetch
  emitProgress(progress: UpdateProgress): void
  spawn(file: string, args: string[], options: { stdio: 'ignore'; windowsHide: true; cwd: string }): SpawnedProcess
  /**
   * Para el anfitrión para actualizar (`host:stop` con `forUpdate`: los agentes vivos se reanudan solos al volver),
   * espera a que salga su proceso y cierra la app, sin diálogo. No lanza.
   */
  quit(): void | Promise<void>
  fs?: {
    rm(path: string, options: { recursive: true; force: true }): Promise<void>
    mkdir(path: string, options: { recursive: true }): Promise<unknown>
    writeFile(path: string, data: string, encoding: 'utf8'): Promise<void>
  } & DownloadFs
  now?: () => number
}

export class UpdateInstaller {
  private running = false

  constructor(private readonly deps: UpdateInstallerDeps) {}

  canInstall(update: UpdateInfo | null | undefined): boolean {
    return canInstallUpdate(this.deps, update)
  }

  /**
   * Descarga, deja el script y lo lanza; luego cierra la app. Si algo falla antes de lanzar el script,
   * avisa con `error`, la app sigue abierta y se lanza el error.
   */
  async install(): Promise<void> {
    if (this.running) throw new Error('Ya se está actualizando.')
    const update = this.deps.lastCheck()?.update ?? null
    const installDir = installDirFor(this.deps)
    if (!update?.downloadUrl || !this.canInstall(update) || !installDir) {
      throw new Error('Esta copia de Orquesta no se puede actualizar sola. Descarga la versión nueva desde GitHub.')
    }
    this.running = true
    const fs = this.deps.fs ?? nodeFs
    const workDir = join(this.deps.tmpDir, `orquesta-update-${update.version}`)
    const emit = (progress: UpdateProgress): void => {
      try {
        this.deps.emitProgress(progress)
      } catch (error) {
        console.error('[updates] No se pudo enviar el progreso:', error)
      }
    }
    try {
      await fs.rm(workDir, { recursive: true, force: true })
      await fs.mkdir(workDir, { recursive: true })
      const zipPath = join(workDir, ZIP_FILE)
      await downloadZip({
        url: update.downloadUrl,
        dest: zipPath,
        fetch: this.deps.fetch,
        fs,
        now: this.deps.now,
        onProgress: (percent) => emit({ phase: 'downloading', percent, message: null })
      })
      emit({ phase: 'installing', percent: null, message: null })
      const scriptPath = join(workDir, SCRIPT_FILE)
      // El anfitrión también corre con `Orquesta.exe` y tiene abiertos `app.asar` y `pty.node`: se espera a los dos.
      const hostPid = await this.deps.hostPid().catch(() => null)
      const script = buildUpdateScript({
        pids: hostPid !== null && hostPid !== this.deps.pid ? [this.deps.pid, hostPid] : [this.deps.pid],
        zipPath,
        installDir,
        exePath: win32.join(installDir, EXE_NAME),
        args: this.deps.argv.slice(1),
        workDir,
        version: update.version
      })
      // Con BOM: sin él, PowerShell 5.1 lee el script en la página de códigos ANSI y rompe las rutas con tildes.
      await fs.writeFile(scriptPath, `\uFEFF${script}`, 'utf8')
      const powershell = win32.join(this.deps.systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const child = this.deps.spawn(
        powershell,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', launcherCommand(powershell, scriptPath)],
        { stdio: 'ignore', windowsHide: true, cwd: this.deps.tmpDir }
      )
      // Hay que esperarlo: si la app se cierra antes de que lance el script, el job se lo lleva por delante.
      const code = await waitForExit(child, LAUNCHER_TIMEOUT_MS)
      if (code !== 0) throw new Error(`No se pudo lanzar la actualización (PowerShell salió con ${String(code)}).`)
    } catch (error) {
      this.running = false
      const message = error instanceof Error && error.message ? error.message : 'No se pudo actualizar.'
      emit({ phase: 'error', percent: null, message })
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined)
      throw new Error(message, { cause: error })
    }
    emit({ phase: 'restarting', percent: null, message: null })
    // Después de responder al renderer: el cierre no espera a la respuesta del IPC.
    setTimeout(() => {
      Promise.resolve()
        .then(() => this.deps.quit())
        .catch((error: unknown) => console.error('[updates] Error al cerrar para actualizar:', error))
    }, 100)
  }
}
