import { describe, expect, it, vi } from 'vitest'
import { claudeAuthStatus, execCapture, parseAuthStatus, UNKNOWN_AUTH } from './claudeAuth'
import type { CaptureFn } from './claudeAuth'
import { claudeVersion, findClaude, nativeInstallPath, pickUnixClaude, pickWindowsClaude } from './claudeBin'
import type { FindClaudeFallback, RunFn } from './claudeBin'
import { ENV_MARKER_END, ENV_MARKER_START, mergePaths, parseShellPathOutput, pathKey, resolveShellEnv } from './shellEnv'

describe('shellEnv', () => {
  it('extrae el PATH entre marcadores e ignora el ruido de los rc', () => {
    const out = `Bienvenido!\nnvm: usando 24\n${ENV_MARKER_START}/opt/homebrew/bin:/usr/bin${ENV_MARKER_END}\nadiós`
    expect(parseShellPathOutput(out)).toBe('/opt/homebrew/bin:/usr/bin')
  })

  it('sin marcadores o vacío: null', () => {
    expect(parseShellPathOutput('nada')).toBeNull()
    expect(parseShellPathOutput(`${ENV_MARKER_START}${ENV_MARKER_END}`)).toBeNull()
    expect(parseShellPathOutput(`${ENV_MARKER_START}/usr/bin`)).toBeNull()
  })

  it('Windows: process.env tal cual, sin lanzar shell', async () => {
    const exec = vi.fn()
    const env = await resolveShellEnv('win32', { Path: 'C:\\x', FOO: 'bar', U: undefined }, exec)
    expect(env).toEqual({ Path: 'C:\\x', FOO: 'bar' })
    expect(exec).not.toHaveBeenCalled()
    expect(pathKey(env)).toBe('Path')
  })

  it('mergePaths: primero el de la shell, luego el heredado sin repetir ni vacíos', () => {
    expect(mergePaths('/a:/b', '/usr/bin:/b:/c', ':')).toBe('/a:/b:/usr/bin:/c')
    expect(mergePaths('/a::/a:/b:', ':/b::/d', ':')).toBe('/a:/b:/d')
    expect(mergePaths('/a', undefined, ':')).toBe('/a')
    expect(mergePaths('', '/x', ':')).toBe('/x')
  })

  it('mac: $SHELL -ilc con timeout; PATH de la shell primero y el heredado al final', async () => {
    const exec = vi.fn(async () => `banner${ENV_MARKER_START}/a:/b${ENV_MARKER_END}`)
    const env = await resolveShellEnv('darwin', { SHELL: '/bin/zsh', PATH: '/usr/bin:/b:/fake' }, exec)
    expect(env['PATH']).toBe('/a:/b:/usr/bin:/fake')
    expect(exec).toHaveBeenCalledWith('/bin/zsh', ['-ilc', expect.stringContaining('$PATH')], expect.objectContaining({ timeout: 5000 }))
  })

  it('si la shell falla, se queda con el PATH actual', async () => {
    const exec = vi.fn(async () => {
      throw new Error('timeout')
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const env = await resolveShellEnv('linux', { PATH: '/usr/bin' }, exec)
    expect(env['PATH']).toBe('/usr/bin')
    warn.mockRestore()
  })
})

describe('claudeBin', () => {
  it('Windows: prefiere .exe sobre .cmd e ignora scripts sin extensión', () => {
    const out = 'C:\\Users\\l\\AppData\\Roaming\\npm\\claude\r\nC:\\Users\\l\\AppData\\Roaming\\npm\\claude.cmd\r\nC:\\Users\\l\\.local\\bin\\claude.exe\r\n'
    expect(pickWindowsClaude(out)).toBe('C:\\Users\\l\\.local\\bin\\claude.exe')
    expect(pickWindowsClaude('C:\\npm\\claude\r\nC:\\npm\\claude.cmd')).toBe('C:\\npm\\claude.cmd')
    expect(pickWindowsClaude('C:\\npm\\claude')).toBeNull()
    expect(pickWindowsClaude('')).toBeNull()
  })

  it('unix: primera ruta absoluta', () => {
    expect(pickUnixClaude('/Users/l/.local/bin/claude\n')).toBe('/Users/l/.local/bin/claude')
    expect(pickUnixClaude('claude not found')).toBeNull()
  })

  it('findClaude usa where.exe en Windows y which en unix', async () => {
    const run = vi.fn<RunFn>(async () => 'C:\\x\\claude.exe\r\n')
    expect(await findClaude({ Path: 'C:\\x' }, 'win32', run)).toBe('C:\\x\\claude.exe')
    expect(run).toHaveBeenCalledWith('where.exe', ['claude'], expect.anything())

    const run2 = vi.fn<RunFn>(async () => '/usr/local/bin/claude\n')
    expect(await findClaude({ PATH: '/usr/local/bin' }, 'darwin', run2)).toBe('/usr/local/bin/claude')
    expect(run2).toHaveBeenCalledWith('which', ['claude'], expect.anything())

    const failing = vi.fn<RunFn>(async () => {
      throw new Error('no encontrado')
    })
    const noFallback: FindClaudeFallback = { home: 'C:\\Users\\nadie', isFile: async () => false }
    expect(await findClaude({}, 'win32', failing, noFallback)).toBeNull()
  })

  it('findClaude: si where/which fallan o no dan nada, prueba ~/.local/bin (instalador nativo)', async () => {
    const failing = vi.fn<RunFn>(async () => {
      throw new Error('no encontrado')
    })
    const native = new Set(['C:\\Users\\l\\.local\\bin\\claude.exe', '/home/l/.local/bin/claude'])
    const isFile = vi.fn(async (path: string) => native.has(path))
    expect(await findClaude({}, 'win32', failing, { home: 'C:\\Users\\l', isFile })).toBe('C:\\Users\\l\\.local\\bin\\claude.exe')
    expect(await findClaude({}, 'linux', failing, { home: '/home/l', isFile })).toBe('/home/l/.local/bin/claude')
    expect(await findClaude({}, 'darwin', failing, { home: '/Users/x', isFile })).toBeNull()

    // where solo da el script de bash (sin .exe/.cmd): también se prueba el nativo.
    const onlyScript = vi.fn<RunFn>(async () => 'C:\\npm\\claude\r\n')
    expect(await findClaude({}, 'win32', onlyScript, { home: 'C:\\Users\\l', isFile })).toBe('C:\\Users\\l\\.local\\bin\\claude.exe')

    // Si where lo encuentra, no se mira el disco.
    isFile.mockClear()
    const found = vi.fn<RunFn>(async () => 'C:\\x\\claude.exe\r\n')
    expect(await findClaude({}, 'win32', found, { home: 'C:\\Users\\l', isFile })).toBe('C:\\x\\claude.exe')
    expect(isFile).not.toHaveBeenCalled()
    expect(nativeInstallPath('/Users/x', 'darwin')).toBe('/Users/x/.local/bin/claude')
  })

  it('claudeVersion: .exe directo y .cmd vía cmd.exe verbatim', async () => {
    const run = vi.fn<RunFn>(async () => '2.1.335 (Claude Code)\r\n')
    expect(await claudeVersion('C:\\x\\claude.exe', {}, 'win32', run)).toBe('2.1.335 (Claude Code)')
    expect(run).toHaveBeenLastCalledWith('C:\\x\\claude.exe', ['--version'], expect.objectContaining({ verbatim: false }))

    await claudeVersion('C:\\npm\\claude.cmd', { ComSpec: 'C:\\Windows\\cmd.exe' }, 'win32', run)
    expect(run).toHaveBeenLastCalledWith(
      'C:\\Windows\\cmd.exe',
      [expect.stringMatching(/^\/d \/s \/c "/)],
      expect.objectContaining({ verbatim: true })
    )
  })

  it.runIf(process.platform === 'win32')('integración: encuentra claude en esta máquina si está instalado', async () => {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v
    const found = await findClaude(env)
    if (found) expect(found).toMatch(/\.(exe|cmd|bat)$/i)
  })
})

describe('claudeAuth', () => {
  const json = JSON.stringify({
    loggedIn: true,
    authMethod: 'claude.ai',
    apiProvider: 'firstParty',
    email: 'persona@example.com',
    orgId: 'org-1',
    orgName: 'Mi organización',
    subscriptionType: 'max'
  })

  it('parsea solo los campos conocidos; sin JSON, todo null', () => {
    expect(parseAuthStatus(json)).toEqual({
      loggedIn: true,
      method: 'claude.ai',
      email: 'persona@example.com',
      plan: 'max',
      orgName: 'Mi organización'
    })
    expect(parseAuthStatus('{"loggedIn": false}')).toEqual({ ...UNKNOWN_AUTH, loggedIn: false })
    expect(parseAuthStatus('No has iniciado sesión')).toEqual(UNKNOWN_AUTH)
    expect(parseAuthStatus('{roto')).toEqual(UNKNOWN_AUTH)
  })

  it('ejecuta `claude auth status` con 10 s (y .cmd vía cmd.exe); cualquier fallo → todo null', async () => {
    const capture = vi.fn<CaptureFn>(async () => json)
    expect((await claudeAuthStatus('C:\\x\\claude.exe', {}, 'win32', capture)).loggedIn).toBe(true)
    expect(capture).toHaveBeenLastCalledWith(
      'C:\\x\\claude.exe',
      ['auth', 'status'],
      expect.objectContaining({ timeout: 10_000, verbatim: false })
    )

    await claudeAuthStatus('C:\\npm\\claude.cmd', { ComSpec: 'C:\\Windows\\cmd.exe' }, 'win32', capture)
    expect(capture).toHaveBeenLastCalledWith(
      'C:\\Windows\\cmd.exe',
      [expect.stringMatching(/^\/d \/s \/c ".*auth.*status/)],
      expect.objectContaining({ verbatim: true })
    )

    const failing = vi.fn<CaptureFn>(async () => {
      throw new Error('timeout')
    })
    expect(await claudeAuthStatus('/usr/bin/claude', {}, 'linux', failing)).toEqual(UNKNOWN_AUTH)
    expect(await claudeAuthStatus(null, {}, 'linux', capture)).toEqual(UNKNOWN_AUTH)
  })

  it('execCapture: con código de salida 1 (sin sesión) el stdout sigue sirviendo; sin salida, falla', async () => {
    // `node -e` hace de `claude auth status`: imprime JSON y sale con 1.
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v
    const opts = { env, timeout: 10_000, verbatim: false }
    const code = 'process.stdout.write(JSON.stringify({ loggedIn: false, authMethod: "none" })); process.exit(1)'
    const out = await execCapture(process.execPath, ['-e', code], opts)
    expect(parseAuthStatus(out)).toEqual({ ...UNKNOWN_AUTH, loggedIn: false, method: 'none' })
    await expect(execCapture(process.execPath, ['-e', 'process.exit(1)'], opts)).rejects.toThrow()
  })
})
