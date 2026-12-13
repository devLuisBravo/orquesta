import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateCheckResult, UpdateInfo, UpdateProgress } from '@shared/types'
import {
  buildUpdateScript,
  canInstallUpdate,
  downloadZip,
  installDirFor,
  launcherCommand,
  MIN_ZIP_BYTES,
  psQuote,
  quoteWindowsArg,
  UpdateInstaller,
  type DownloadFetch,
  type DownloadFs,
  type DownloadResponse,
  type InstallLocation,
  type SpawnedProcess,
  type UpdateInstallerDeps
} from './updateInstaller'

/** Proceso falso que sale con `code` (o falla al arrancar con `error`). */
function fakeChild(code: number | null, error?: Error): SpawnedProcess {
  return {
    on: (event: 'exit' | 'error', listener: (arg: never) => void) => {
      queueMicrotask(() => {
        if (event === 'exit' && !error) (listener as (c: number | null) => void)(code)
        if (event === 'error' && error) (listener as (e: Error) => void)(error)
      })
      return undefined
    },
    kill: vi.fn()
  } as SpawnedProcess
}

const URL_OK = 'https://github.com/acme/orquesta/releases/download/v1.2.0/Orquesta-1.2.0-win-x64.zip'
const INSTALL = 'C:\\Program Files\\Mis Apps\\Orquesta'
const EXE = `${INSTALL}\\Orquesta.exe`

function update(overrides: Partial<UpdateInfo> = {}): UpdateInfo {
  return {
    version: '1.2.0',
    pageUrl: 'https://github.com/acme/orquesta/releases/tag/v1.2.0',
    downloadUrl: URL_OK,
    notes: '',
    publishedAt: null,
    ...overrides
  }
}

const LOC: InstallLocation = { isPackaged: true, platform: 'win32', execPath: EXE, exists: () => true }

describe('canInstall', () => {
  it('empaquetada, Windows, Orquesta.exe fuera de node_modules y ZIP de GitHub Releases', () => {
    expect(installDirFor(LOC)).toBe(INSTALL)
    expect(canInstallUpdate(LOC, update())).toBe(true)
  })

  it('también instalada con el Setup (por usuario, en %LOCALAPPDATA%\\Programs)', () => {
    const dir = 'C:\\Users\\ana\\AppData\\Local\\Programs\\orquesta'
    const files = [`${dir}\\Orquesta.exe`, `${dir}\\Uninstall Orquesta.exe`]
    const loc: InstallLocation = { ...LOC, execPath: `${dir}\\Orquesta.exe`, exists: (p) => files.includes(p) }
    expect(installDirFor(loc)).toBe(dir)
    expect(canInstallUpdate(loc, update())).toBe(true)
  })

  it('cada condición que falta lo impide', () => {
    expect(canInstallUpdate({ ...LOC, isPackaged: false }, update())).toBe(false)
    expect(canInstallUpdate({ ...LOC, platform: 'darwin' }, update())).toBe(false)
    expect(canInstallUpdate({ ...LOC, exists: () => false }, update())).toBe(false)
    expect(canInstallUpdate({ ...LOC, execPath: 'C:\\dev\\o\\node_modules\\electron\\dist\\electron.exe' }, update())).toBe(false)
    expect(canInstallUpdate({ ...LOC, execPath: 'C:\\dev\\node_modules\\x\\Orquesta.exe' }, update())).toBe(false)
    expect(canInstallUpdate(LOC, update({ downloadUrl: null }))).toBe(false)
    expect(canInstallUpdate(LOC, update({ downloadUrl: 'https://evil.example/releases/download/x.zip' }))).toBe(false)
    expect(canInstallUpdate(LOC, update({ downloadUrl: 'https://github.com/acme/orquesta/releases/download/v1/x.exe' }))).toBe(false)
    expect(canInstallUpdate(LOC, null)).toBe(false)
  })
})

describe('script de actualización', () => {
  it('argumentos de Windows: espacios, comillas y barras invertidas', () => {
    expect(quoteWindowsArg('--flag')).toBe('--flag')
    expect(quoteWindowsArg('')).toBe('""')
    expect(quoteWindowsArg('--user-data-dir=C:\\Mis datos\\perfil')).toBe('"--user-data-dir=C:\\Mis datos\\perfil"')
    expect(quoteWindowsArg('C:\\con espacio\\')).toBe('"C:\\con espacio\\\\"')
    expect(quoteWindowsArg('di "hola"')).toBe('"di \\"hola\\""')
    expect(quoteWindowsArg('a\\"b')).toBe('"a\\\\\\"b"')
  })

  it('literales de PowerShell: comillas simples (también las tipográficas) dobladas', () => {
    expect(psQuote("C:\\Users\\O'Brien")).toBe("'C:\\Users\\O''Brien'")
    expect(psQuote('C:\\Users\\O\u2019Brien')).toBe("'C:\\Users\\O\u2019\u2019Brien'")
    expect(psQuote('$env:x `n')).toBe("'$env:x `n'")
  })

  it('genera el script con rutas con espacios y los mismos argumentos', () => {
    const script = buildUpdateScript({
      pids: [4321, 8765],
      zipPath: 'C:\\Users\\Ana María\\AppData\\Local\\Temp\\orquesta-update-1.2.0\\update.zip',
      installDir: INSTALL,
      exePath: EXE,
      args: ['--user-data-dir=C:\\Mis datos', "it's", 'di "hola"'],
      workDir: 'C:\\Users\\Ana María\\AppData\\Local\\Temp\\orquesta-update-1.2.0',
      version: '1.2.0'
    })
    // La ventana y su anfitrión: los dos tienen que haber salido.
    expect(script).toContain('$OrquestaPids = @(4321, 8765)')
    expect(script).toContain('foreach ($id in $OrquestaPids)')
    expect(script).toContain("$ZipPath = 'C:\\Users\\Ana María\\AppData\\Local\\Temp\\orquesta-update-1.2.0\\update.zip'")
    expect(script).toContain(`$InstallDir = '${INSTALL}'`)
    expect(script).toContain(`$ExePath = '${EXE}'`)
    expect(script).toContain(`$ArgLine = '"--user-data-dir=C:\\Mis datos" it''s "di \\"hola\\""'`)
    expect(script).toContain('Expand-Archive -LiteralPath $ZipPath -DestinationPath $InstallDir -Force')
    // El módulo de ZIP del propio Windows PowerShell, aunque se herede el PSModulePath de PowerShell 7.
    expect(script).toContain("Import-Module (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Archive') -Force")
    expect(script.indexOf('Import-Module')).toBeLessThan(script.indexOf('Expand-Archive'))
    expect(script).toContain('if ($attempt -gt 5) { throw }')
    expect(script).toContain('AddSeconds(60)')
    expect(script).toContain('Start-Process -FilePath $ExePath -ArgumentList $ArgLine -WorkingDirectory $InstallDir')
    expect(script).toContain('Remove-Item -LiteralPath $WorkDir -Recurse -Force')
    expect(script).toContain("$LogPath = Join-Path $WorkDir 'update.log'")
    const base = { zipPath: 'a', installDir: 'b', exePath: 'c', args: [], workDir: 'd', version: '1.2.0' }
    expect(() => buildUpdateScript({ ...base, pids: [0] })).toThrow()
    expect(() => buildUpdateScript({ ...base, pids: [12, -1] })).toThrow()
    expect(() => buildUpdateScript({ ...base, pids: [] })).toThrow()
    for (const version of ['', 'v1.2.0', '1.2', "1.2.0'; rm x", '1.2.0 beta']) {
      expect(() => buildUpdateScript({ ...base, pids: [12], version })).toThrow('Versión')
    }
    for (const version of ['1.3.0-beta.1', '1.3.0+build.7']) {
      expect(() => buildUpdateScript({ ...base, pids: [12], version })).not.toThrow()
    }
  })

  it('con el Setup, pone la versión nueva en «Aplicaciones instaladas» si su entrada es de esta carpeta', () => {
    const script = buildUpdateScript({
      pids: [4321],
      zipPath: 'C:\\Temp\\update.zip',
      installDir: INSTALL,
      exePath: EXE,
      args: [],
      workDir: 'C:\\Temp',
      version: '1.2.0'
    })
    expect(script).toContain("$Version = '1.2.0'")
    // Las claves del NSIS de electron-builder (GUID del appId, en HKCU: es por usuario).
    expect(script).toContain("$InstallKey = 'HKCU:\\Software\\1f8816b2-a00b-5d62-b65f-2a6109c1e3a9'")
    expect(script).toContain(
      "$UninstallKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\1f8816b2-a00b-5d62-b65f-2a6109c1e3a9'"
    )
    expect(script).toContain('if (-not (Test-Path -LiteralPath $UninstallKey) -or -not (Test-Path -LiteralPath $InstallKey))')
    expect(script).toContain('$location = (Get-ItemProperty -LiteralPath $InstallKey).InstallLocation')
    expect(script).toContain("Set-ItemProperty -LiteralPath $UninstallKey -Name 'DisplayVersion' -Value $Version")
    // Solo tras descomprimir bien, y antes de volver a abrir la app.
    const call = script.indexOf('  Update-InstalledVersion\r\n')
    expect(call).toBeGreaterThan(script.indexOf('Expand-Archive -LiteralPath'))
    expect(call).toBeLessThan(script.indexOf('} catch {\r\n  $failed = $true'))
    expect(call).toBeLessThan(script.indexOf('Start-Process -FilePath $ExePath'))
  })
})

const MB = 1024 * 1024

function zipChunks(totalMb: number, magic = 'PK'): Uint8Array[] {
  const chunks: Uint8Array[] = []
  for (let i = 0; i < totalMb; i++) {
    const c = new Uint8Array(MB)
    if (i === 0) c.set([magic.charCodeAt(0), magic.charCodeAt(1)])
    chunks.push(c)
  }
  return chunks
}

function response(chunks: Uint8Array[], headers: Record<string, string> = {}, overrides: Partial<DownloadResponse> = {}): DownloadResponse {
  return {
    ok: true,
    status: 200,
    url: 'https://release-assets.githubusercontent.com/x',
    headers: { get: (n) => headers[n.toLowerCase()] ?? null },
    body: (async function* () {
      yield* chunks
    })(),
    ...overrides
  }
}

function memFs(): DownloadFs & { written: number; closed: boolean } {
  const state = { written: 0, closed: false }
  return Object.assign(state, {
    open: async () => ({
      write: async (data: Uint8Array) => {
        state.written += data.length
      },
      close: async () => {
        state.closed = true
      }
    })
  })
}

describe('downloadZip', () => {
  it('descarga con redirecciones, progreso como mucho cada 250 ms y comprueba el ZIP', async () => {
    const chunks = zipChunks(12)
    const fetch = vi.fn<DownloadFetch>(async () => response(chunks, { 'content-length': String(12 * MB) }))
    const fs = memFs()
    let t = 0
    const progress: (number | null)[] = []
    const bytes = await downloadZip({
      url: URL_OK,
      dest: '/tmp/x.zip',
      fetch,
      fs,
      // Cada lectura del reloj avanza 100 ms: con 12 trozos, como mucho uno de cada tres emite.
      now: () => (t += 100),
      onProgress: (p) => progress.push(p)
    })
    expect(bytes).toBe(12 * MB)
    expect(fs.written).toBe(12 * MB)
    expect(fs.closed).toBe(true)
    expect(fetch.mock.calls[0]?.[1].redirect).toBe('follow')
    expect(progress[0]).toBe(0)
    expect(progress.length).toBeLessThanOrEqual(5)
    for (let i = 1; i < progress.length; i++) expect(progress[i]).toBeGreaterThan(progress[i - 1] as number)
  })

  it('sin content-length: progreso null', async () => {
    const progress: (number | null)[] = []
    await downloadZip({ url: URL_OK, dest: 'x', fetch: async () => response(zipChunks(11)), fs: memFs(), onProgress: (p) => progress.push(p) })
    expect(progress.every((p) => p === null)).toBe(true)
  })

  it('rechaza lo que no es un ZIP, lo pequeño, lo cortado y los errores HTTP', async () => {
    const run = (r: DownloadResponse) => downloadZip({ url: URL_OK, dest: 'x', fetch: async () => r, fs: memFs(), onProgress: () => {} })
    await expect(run(response(zipChunks(12, 'MZ')))).rejects.toThrow('no es un ZIP')
    await expect(run(response(zipChunks(10)))).rejects.toThrow('demasiado pequeño')
    expect(MIN_ZIP_BYTES).toBe(10 * MB)
    await expect(run(response(zipChunks(11), { 'content-length': String(20 * MB) }))).rejects.toThrow('se cortó')
    await expect(run(response([], {}, { ok: false, status: 404 }))).rejects.toThrow('(404)')
    await expect(
      downloadZip({ url: URL_OK, dest: 'x', fetch: async () => Promise.reject(new TypeError('x')), fs: memFs(), onProgress: () => {} })
    ).rejects.toThrow('conexión')
  })
})

describe('UpdateInstaller', () => {
  function makeInstaller(overrides: Partial<UpdateInstallerDeps> = {}) {
    const progress: UpdateProgress[] = []
    const files = new Map<string, string>()
    const removed: string[] = []
    const spawn = vi.fn<UpdateInstallerDeps['spawn']>(() => fakeChild(0))
    const quit = vi.fn()
    const last: UpdateCheckResult = {
      current: '1.0.3',
      source: 'acme/orquesta',
      update: update(),
      error: null,
      checkedAt: '2026-12-03T10:00:00.000Z',
      canInstall: true
    }
    const mem = memFs()
    const deps: UpdateInstallerDeps = {
      ...LOC,
      argv: [EXE, '--user-data-dir=C:\\Mis datos'],
      pid: 999,
      hostPid: async () => 1234,
      tmpDir: 'C:\\Temp',
      systemRoot: 'C:\\Windows',
      lastCheck: () => last,
      fetch: async () => response(zipChunks(11)),
      emitProgress: (p) => progress.push(p),
      spawn,
      quit,
      fs: {
        rm: async (p) => {
          removed.push(p)
        },
        mkdir: async () => undefined,
        writeFile: async (p, data) => {
          files.set(p, data)
        },
        open: mem.open
      },
      ...overrides
    }
    return { installer: new UpdateInstaller(deps), progress, files, removed, spawn, quit }
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('descarga, escribe el script con BOM, lo lanza separado y cierra la app', async () => {
    vi.useFakeTimers()
    const { installer, progress, files, spawn, quit } = makeInstaller()
    await installer.install()
    const workDir = join('C:\\Temp', 'orquesta-update-1.2.0')
    const scriptPath = join(workDir, 'update.ps1')
    const script = files.get(scriptPath) ?? ''
    expect(script.startsWith('\uFEFF')).toBe(true)
    expect(script).toContain('$OrquestaPids = @(999, 1234)')
    expect(script).toContain(`$ArgLine = '"--user-data-dir=C:\\Mis datos"'`)
    expect(script).toContain("$Version = '1.2.0'")
    const ps = win32.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    expect(spawn).toHaveBeenCalledWith(
      ps,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', launcherCommand(ps, scriptPath)],
      { stdio: 'ignore', windowsHide: true, cwd: 'C:\\Temp' }
    )
    expect(progress.map((p) => p.phase)).toEqual(['downloading', 'installing', 'restarting'])
    expect(quit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(quit).toHaveBeenCalledTimes(1)
  })

  it('sin pid del anfitrión (o si falla al pedirlo), el script solo espera a la ventana', async () => {
    for (const hostPid of [async () => null, async () => Promise.reject(new Error('sin conexión'))]) {
      const { installer, files } = makeInstaller({ hostPid })
      await installer.install()
      const script = files.get(join('C:\\Temp', 'orquesta-update-1.2.0', 'update.ps1')) ?? ''
      expect(script).toContain('$OrquestaPids = @(999)')
    }
  })

  it('el cierre puede ser asíncrono y sus errores no se escapan', async () => {
    vi.useFakeTimers()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const quit = vi.fn(async () => {
      throw new Error('anfitrión colgado')
    })
    const { installer } = makeInstaller({ quit })
    await installer.install()
    await vi.advanceTimersByTimeAsync(200)
    expect(quit).toHaveBeenCalledTimes(1)
    expect(errors).toHaveBeenCalled()
    errors.mockRestore()
  })

  it('si falla la descarga: progreso error, no lanza nada, no cierra y se puede reintentar', async () => {
    const { installer, progress, spawn, quit, removed } = makeInstaller({ fetch: async () => response(zipChunks(11, 'MZ')) })
    await expect(installer.install()).rejects.toThrow('no es un ZIP')
    expect(progress.at(-1)).toEqual({ phase: 'error', percent: null, message: 'Lo descargado no es un ZIP.' })
    expect(spawn).not.toHaveBeenCalled()
    expect(quit).not.toHaveBeenCalled()
    expect(removed.length).toBeGreaterThanOrEqual(2)
    await expect(installer.install()).rejects.toThrow('no es un ZIP')
  })

  it('si el lanzador falla o no arranca: error, no cierra y se puede reintentar', async () => {
    const failing = makeInstaller({ spawn: vi.fn<UpdateInstallerDeps['spawn']>(() => fakeChild(1)) })
    await expect(failing.installer.install()).rejects.toThrow('salió con 1')
    expect(failing.progress.at(-1)?.phase).toBe('error')
    expect(failing.quit).not.toHaveBeenCalled()
    const broken = makeInstaller({
      spawn: vi.fn<UpdateInstallerDeps['spawn']>(() => fakeChild(null, new Error('spawn ENOENT')))
    })
    await expect(broken.installer.install()).rejects.toThrow('ENOENT')
    expect(broken.quit).not.toHaveBeenCalled()
    await expect(broken.installer.install()).rejects.toThrow('ENOENT')
  })

  it('sin canInstall: error en español y ninguna descarga', async () => {
    const fetch = vi.fn<DownloadFetch>()
    const { installer } = makeInstaller({ isPackaged: false, fetch })
    await expect(installer.install()).rejects.toThrow('no se puede actualizar sola')
    expect(fetch).not.toHaveBeenCalled()
    const other = makeInstaller({ lastCheck: () => null, fetch })
    await expect(other.installer.install()).rejects.toThrow('no se puede actualizar sola')
  })
})

describe('launcherCommand', () => {
  it('rutas con espacios y comillas simples (también tipográficas)', () => {
    expect(launcherCommand('C:\\Windows\\ps.exe', "C:\\Temp\\O'Brien \u2019\\update.ps1")).toBe(
      "Start-Process -FilePath 'C:\\Windows\\ps.exe' -WindowStyle Hidden -ArgumentList " +
        "'-NoProfile -ExecutionPolicy Bypass -File \"C:\\Temp\\O''Brien \u2019\u2019\\update.ps1\"'"
    )
  })
})

describe.skipIf(process.platform !== 'win32')('update.ps1 de verdad (Windows)', () => {
  let root = ''
  // Las claves del Setup, en una clave temporal de HKCU (nunca las de verdad): `Install` y `Uninstall`.
  let regRoot = ''
  let registry = { installKey: '', uninstallKey: '' }
  beforeEach(async () => {
    // Espacios y comillas (también tipográficas) en todas las rutas.
    root = await fs.mkdtemp(join(tmpdir(), "orquesta update O'Brien \u2019 "))
    regRoot = `HKCU:\\Software\\Orquesta-test-${randomUUID()}`
    registry = { installKey: `${regRoot}\\Install`, uninstallKey: `${regRoot}\\Uninstall` }
  })
  afterEach(async () => {
    ps('Remove-Item -LiteralPath $env:ORQ_KEY -Recurse -Force -ErrorAction SilentlyContinue', { ORQ_KEY: regRoot })
    // Un proceso relanzado puede tardar en soltar su carpeta (antivirus, cwd): se reintenta.
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  })

  /** Para entender un fallo en la CI: `update.log` (si existe) y la salida del script. */
  const diagnostics = (workDir: string, run: { stdout: string; stderr: string; status: number | null }): string => {
    const log = join(workDir, 'update.log')
    const logText = existsSync(log) ? readFileSync(log, 'utf8') : '(no hay update.log)'
    return `status=${String(run.status)}
update.log:
${logText}
stdout:
${run.stdout}
stderr:
${run.stderr}`
  }

  const powershell = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

  /** Una orden de PowerShell; los datos van por variables de entorno (rutas con comillas). */
  const ps = (command: string, env: Record<string, string>) =>
    spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
      env: { ...process.env, ...env },
      windowsHide: true,
      encoding: 'utf8'
    })

  /** Lo que escribe el Setup: `InstallLocation` en una clave y la entrada de «Aplicaciones instaladas» en otra. */
  const fakeSetupEntry = (installLocation: string, displayVersion: string): void => {
    const run = ps(
      [
        'New-Item -Path $env:ORQ_ROOT -Force | Out-Null',
        'New-Item -Path $env:ORQ_INSTALL -Force | Out-Null',
        'New-Item -Path $env:ORQ_UNINSTALL -Force | Out-Null',
        'New-ItemProperty -LiteralPath $env:ORQ_INSTALL -Name InstallLocation -Value $env:ORQ_LOCATION -Force | Out-Null',
        'New-ItemProperty -LiteralPath $env:ORQ_UNINSTALL -Name DisplayVersion -Value $env:ORQ_VERSION -Force | Out-Null'
      ].join('; '),
      {
        ORQ_ROOT: regRoot,
        ORQ_INSTALL: registry.installKey,
        ORQ_UNINSTALL: registry.uninstallKey,
        ORQ_LOCATION: installLocation,
        ORQ_VERSION: displayVersion
      }
    )
    expect(run.status, run.stderr).toBe(0)
  }

  const displayVersion = (): string =>
    ps('(Get-ItemProperty -LiteralPath $env:ORQ_KEY).DisplayVersion', { ORQ_KEY: registry.uninstallKey }).stdout.trim()

  it('espera a los PID (la ventana y el anfitrión), descomprime encima y vuelve a abrir con los mismos argumentos', async () => {
    const installDir = join(root, 'Mi App')
    const workDir = join(root, 'temp dir')
    const srcDir = join(root, 'src')
    await Promise.all([fs.mkdir(installDir), fs.mkdir(workDir), fs.mkdir(srcDir)])
    const exePath = join(installDir, 'Orquesta.exe')
    await fs.copyFile(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe'), exePath)
    // El «anfitrión»: el mismo `Orquesta.exe` (la copia de cmd.exe) vivo unos 3 s más.
    const host = spawn(exePath, ['/c', 'ping', '-n', '4', '127.0.0.1'], { cwd: root, stdio: 'ignore', windowsHide: true })
    expect(host.pid).toBeGreaterThan(0)
    const hostExited = new Promise<void>((resolve) => host.once('exit', () => resolve()))
    await fs.writeFile(join(installDir, 'viejo.txt'), 'viejo', 'utf8')
    await fs.writeFile(join(srcDir, 'nuevo.txt'), 'nuevo', 'utf8')
    // Instalada con el Setup en esta carpeta (en el registro, con otras mayúsculas y con barra final).
    fakeSetupEntry(`${installDir.toUpperCase()}\\`, '1.0.0')
    const zipPath = join(workDir, 'update.zip')
    const zip = spawnSync(
      powershell,
      ['-NoProfile', '-NonInteractive', '-Command', 'Compress-Archive -LiteralPath $env:ORQ_SRC -DestinationPath $env:ORQ_ZIP'],
      { env: { ...process.env, ORQ_SRC: join(srcDir, 'nuevo.txt'), ORQ_ZIP: zipPath }, windowsHide: true, encoding: 'utf8' }
    )
    expect(zip.status, zip.stderr).toBe(0)

    // Un PID que ya terminó.
    const dead = spawnSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/c', 'exit 0'], {
      windowsHide: true
    })
    expect(dead.pid).toBeGreaterThan(0)

    // En vez de Orquesta, la copia de cmd.exe: con estos argumentos copia viejo.txt a un marcador con espacios.
    const script = buildUpdateScript({
      pids: [dead.pid as number, host.pid as number],
      zipPath,
      installDir,
      exePath,
      args: ['/c', 'copy', 'viejo.txt', 'relanzado con espacios.txt'],
      workDir,
      version: '1.2.0',
      registry
    })
    const scriptPath = join(workDir, 'update.ps1')
    await fs.writeFile(scriptPath, `\uFEFF${script}`, 'utf8')
    const started = Date.now()
    const run = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      cwd: tmpdir(),
      windowsHide: true,
      encoding: 'utf8'
    })
    expect(run.status, diagnostics(workDir, run)).toBe(0)
    // No descomprimi\u00F3 hasta que sali\u00F3 el \u00ABanfitri\u00F3n\u00BB (unos 3 s).
    expect(Date.now() - started).toBeGreaterThanOrEqual(2000)
    let hostAlive = true
    try {
      process.kill(host.pid as number, 0)
    } catch {
      hostAlive = false
    }
    expect(hostAlive).toBe(false)
    await hostExited

    expect(existsSync(join(installDir, 'nuevo.txt')), diagnostics(workDir, run)).toBe(true)
    expect(await fs.readFile(join(installDir, 'nuevo.txt'), 'utf8')).toBe('nuevo')
    expect(await fs.readFile(join(installDir, 'viejo.txt'), 'utf8')).toBe('viejo')
    const marker = join(installDir, 'relanzado con espacios.txt')
    for (let i = 0; i < 100 && !existsSync(marker); i++) await new Promise((r) => setTimeout(r, 100))
    expect(await fs.readFile(marker, 'utf8')).toBe('viejo')
    // «Aplicaciones instaladas» muestra la versión nueva.
    expect(displayVersion()).toBe('1.2.0')
    // Todo fue bien: la carpeta temporal (con el ZIP, el script y sin update.log) ya no está.
    expect(existsSync(workDir)).toBe(false)
  }, 60_000)

  it('una copia en otra carpeta no toca la entrada del Setup', async () => {
    const installDir = join(root, 'Copia ZIP')
    const workDir = join(root, 'temp dir')
    await Promise.all([fs.mkdir(installDir), fs.mkdir(workDir)])
    const exePath = join(installDir, 'Orquesta.exe')
    await fs.copyFile(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe'), exePath)
    await fs.writeFile(join(workDir, 'nuevo.txt'), 'nuevo', 'utf8')
    const zipPath = join(workDir, 'update.zip')
    const zip = ps('Compress-Archive -LiteralPath $env:ORQ_SRC -DestinationPath $env:ORQ_ZIP', {
      ORQ_SRC: join(workDir, 'nuevo.txt'),
      ORQ_ZIP: zipPath
    })
    expect(zip.status, zip.stderr).toBe(0)
    const dead = spawnSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/c', 'exit 0'], {
      windowsHide: true
    })
    // El Setup está instalado en otra carpeta.
    fakeSetupEntry(join(root, 'Otra carpeta'), '1.0.0')
    const script = buildUpdateScript({
      pids: [dead.pid as number],
      zipPath,
      installDir,
      exePath,
      args: ['/c', 'exit 0'],
      workDir,
      version: '1.3.0',
      registry
    })
    const scriptPath = join(workDir, 'update.ps1')
    await fs.writeFile(scriptPath, `\uFEFF${script}`, 'utf8')
    const run = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      cwd: tmpdir(),
      windowsHide: true,
      encoding: 'utf8'
    })
    expect(run.status, diagnostics(workDir, run)).toBe(0)
    expect(existsSync(join(installDir, 'nuevo.txt'))).toBe(true)
    expect(displayVersion()).toBe('1.0.0')
  }, 60_000)

  it('el lanzador deja el script corriendo aunque el proceso que lo lanzó salga enseguida', async () => {
    const marker = join(root, 'ejecutado de verdad.txt')
    const scriptPath = join(root, 'tarea.ps1')
    await fs.writeFile(
      scriptPath,
      `\uFEFFStart-Sleep -Seconds 3\r\nSet-Content -LiteralPath ${psQuote(marker)} -Value 'ok'\r\n`,
      'utf8'
    )
    // Como la app: un proceso Node lanza el lanzador, espera a que salga y termina enseguida.
    const parent = spawnSync(
      process.execPath,
      [
        '-e',
        [
          "const { spawn } = require('node:child_process')",
          'const c = spawn(process.env.ORQ_PS, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", process.env.ORQ_CMD], { stdio: "ignore", windowsHide: true })',
          "c.on('exit', (code) => process.exit(code ?? 1))"
        ].join('\n')
      ],
      {
        env: { ...process.env, ORQ_PS: powershell, ORQ_CMD: launcherCommand(powershell, scriptPath), ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        encoding: 'utf8'
      }
    )
    expect(parent.status, parent.stderr).toBe(0)
    expect(existsSync(marker)).toBe(false)
    for (let i = 0; i < 150 && !existsSync(marker); i++) await new Promise((r) => setTimeout(r, 100))
    expect(existsSync(marker)).toBe(true)
  }, 60_000)
})
