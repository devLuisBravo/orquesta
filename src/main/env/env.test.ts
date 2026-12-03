import { describe, expect, it, vi } from 'vitest'
import { claudeVersion, findClaude, pickUnixClaude, pickWindowsClaude } from './claudeBin'
import type { RunFn } from './claudeBin'
import { ENV_MARKER_END, ENV_MARKER_START, parseShellPathOutput, pathKey, resolveShellEnv } from './shellEnv'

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

  it('mac: $SHELL -ilc con timeout y sustituye PATH', async () => {
    const exec = vi.fn(async () => `banner${ENV_MARKER_START}/a:/b${ENV_MARKER_END}`)
    const env = await resolveShellEnv('darwin', { SHELL: '/bin/zsh', PATH: '/usr/bin' }, exec)
    expect(env['PATH']).toBe('/a:/b')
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
    expect(await findClaude({}, 'win32', failing)).toBeNull()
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
