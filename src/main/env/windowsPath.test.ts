import { describe, expect, it, vi } from 'vitest'
import type { Env, ExecFn } from './shellEnv'
import {
  POWERSHELL_PATH_SCRIPT,
  expandEnvVars,
  parsePowerShellPaths,
  parseRegQuery,
  readPathsWithPowerShell,
  readRegPath,
  refreshWindowsPath
} from './windowsPath'

const reg = (type: string, data: string): string =>
  `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    ${type}    ${data}\r\n\r\n`

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')

/** Salida de `POWERSHELL_PATH_SCRIPT`: null da `-` (sin valor). */
const ps = (machine: string | null, user: string | null): string =>
  `Machine:${machine === null ? '-' : b64(machine)}\r\nUser:${user === null ? '-' : b64(user)}\r\n`

const isPowerShell = (file: string): boolean => file.toLowerCase().endsWith('powershell.exe')

/**
 * `exec` falso. PowerShell responde `powershell` (sin él, falla); reg responde según la clave consultada (args[1]) y,
 * sin entrada, sale con código 1 (valor ausente).
 */
function fakeExec(byKey: Record<string, string | Error>, powershell?: string | Error): ExecFn {
  return vi.fn(async (file: string, args: string[]) => {
    const r = isPowerShell(file) ? (powershell ?? new Error('powershell bloqueado')) : byKey[args[1]!]
    if (r === undefined) throw Object.assign(new Error('no existe'), { code: 1 })
    if (r instanceof Error) throw r
    return r
  })
}
const USER = 'HKCU\\Environment'
const SYS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'

describe('parseRegQuery', () => {
  it('REG_SZ y REG_EXPAND_SZ, con CRLF y líneas en blanco', () => {
    expect(parseRegQuery(reg('REG_SZ', 'C:\\a;C:\\b'), 'Path')).toEqual({ type: 'REG_SZ', data: 'C:\\a;C:\\b' })
    expect(parseRegQuery(reg('REG_EXPAND_SZ', '%X%\\bin'), 'Path')).toEqual({
      type: 'REG_EXPAND_SZ',
      data: '%X%\\bin'
    })
  })
  it('conserva espacios dentro del valor y admite valor vacío', () => {
    expect(parseRegQuery(reg('REG_SZ', 'C:\\Program Files\\x;C:\\y'), 'path')?.data).toBe(
      'C:\\Program Files\\x;C:\\y'
    )
    expect(parseRegQuery('\r\nK\r\n    Path    REG_SZ\r\n', 'Path')).toEqual({ type: 'REG_SZ', data: '' })
  })
  it('salida rara o de otro tipo: null', () => {
    expect(parseRegQuery('', 'Path')).toBeNull()
    expect(parseRegQuery('basura sin formato', 'Path')).toBeNull()
    expect(parseRegQuery(reg('REG_DWORD', '0x1'), 'Path')).toBeNull()
    expect(parseRegQuery(reg('REG_SZ', 'x').replace('Path', 'Otro'), 'Path')).toBeNull()
  })
})

describe('expandEnvVars', () => {
  it('expande sin distinguir mayúsculas y deja las desconocidas', () => {
    const env = { UserProfile: 'C:\\Users\\yo' }
    expect(expandEnvVars('%USERPROFILE%\\bin;%userprofile%\\x;%NOPE%\\y;50%', env)).toBe(
      'C:\\Users\\yo\\bin;C:\\Users\\yo\\x;%NOPE%\\y;50%'
    )
  })
})

describe('parsePowerShellPaths', () => {
  it('decodifica el base64 en UTF-8: las tildes llegan intactas', () => {
    expect(parsePowerShellPaths(ps('C:\\Windows;C:\\Program Files\\x', 'C:\\Users\\José\\.local\\bin'))).toEqual({
      system: 'C:\\Windows;C:\\Program Files\\x',
      user: 'C:\\Users\\José\\.local\\bin'
    })
  })
  it('`-` es sin valor; una cadena vacía es vacía', () => {
    expect(parsePowerShellPaths(ps(null, ''))).toEqual({ system: null, user: '' })
  })
  it('ignora líneas ajenas (avisos de PowerShell) y exige las dos', () => {
    expect(parsePowerShellPaths(`AVISO: algo\n${ps('C:\\a', null)}`)).toEqual({ system: 'C:\\a', user: null })
    expect(parsePowerShellPaths(`Machine:${b64('C:\\a')}\n`)).toBeNull()
    expect(parsePowerShellPaths('')).toBeNull()
    expect(parsePowerShellPaths('Machine:no es base64!\nUser:-\n')).toBeNull()
  })
})

describe('readPathsWithPowerShell', () => {
  it('llama a powershell.exe de SystemRoot con el script codificado', async () => {
    const exec = fakeExec({}, ps('C:\\sys', 'C:\\usr'))
    expect(await readPathsWithPowerShell({ SystemRoot: 'D:\\Win' }, exec)).toEqual({
      system: 'C:\\sys',
      user: 'C:\\usr'
    })
    const [file, args] = vi.mocked(exec).mock.calls[0]!
    expect(file).toBe('D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(args.slice(0, 4)).toEqual(['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand'])
    expect(Buffer.from(args[4]!, 'base64').toString('utf16le')).toBe(POWERSHELL_PATH_SCRIPT)
  })
  it('salida que no se entiende: lanza', async () => {
    await expect(readPathsWithPowerShell({}, fakeExec({}, 'nada'))).rejects.toThrow()
  })
})

describe('readRegPath', () => {
  it('llama a reg.exe de SystemRoot y expande REG_EXPAND_SZ', async () => {
    const exec = fakeExec({ [USER]: reg('REG_EXPAND_SZ', '%USERPROFILE%\\.local\\bin') })
    const env = { SystemRoot: 'D:\\Win', USERPROFILE: 'C:\\Users\\yo' }
    expect(await readRegPath(USER, env, exec)).toBe('C:\\Users\\yo\\.local\\bin')
    expect(exec).toHaveBeenCalledWith(
      'D:\\Win\\System32\\reg.exe',
      ['query', USER, '/v', 'Path'],
      expect.objectContaining({ timeout: expect.any(Number) })
    )
  })
})

describe('refreshWindowsPath', () => {
  it('con PowerShell: sistema primero, luego usuario, luego el actual, sin duplicados ni reg', async () => {
    const exec = fakeExec({}, ps('C:\\Windows\\system32;C:\\sys', 'C:\\Users\\José\\.local\\bin;C:\\sys'))
    const env: Env = { Path: 'C:\\old;C:\\sys', FOO: 'bar' }
    const out = await refreshWindowsPath(env, exec, 'win32')
    expect(out['Path']).toBe('C:\\Windows\\system32;C:\\sys;C:\\Users\\José\\.local\\bin;C:\\old')
    expect(out['FOO']).toBe('bar')
    expect(env['Path']).toBe('C:\\old;C:\\sys')
    expect(exec).toHaveBeenCalledTimes(1)
  })
  it('si PowerShell falla, lee con reg: sistema, usuario y el actual', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const exec = fakeExec({
      [SYS]: reg('REG_EXPAND_SZ', '%SystemRoot%\\system32;C:\\sys'),
      [USER]: reg('REG_EXPAND_SZ', '%USERPROFILE%\\.local\\bin;C:\\sys')
    })
    const env: Env = { Path: 'C:\\old;C:\\sys', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\yo' }
    const out = await refreshWindowsPath(env, exec, 'win32')
    expect(out['Path']).toBe('C:\\Windows\\system32;C:\\sys;C:\\Users\\yo\\.local\\bin;C:\\old')
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
  it('PowerShell con salida rara también cae a reg', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const exec = fakeExec({ [USER]: reg('REG_SZ', 'C:\\new') }, 'basura')
    expect(await refreshWindowsPath({ Path: 'C:\\o' }, exec, 'win32')).toEqual({ Path: 'C:\\new;C:\\o' })
    warn.mockRestore()
  })
  it('respeta la clave PATH existente', async () => {
    const exec = fakeExec({}, ps(null, 'C:\\new'))
    expect(await refreshWindowsPath({ PATH: 'C:\\old' }, exec, 'win32')).toEqual({ PATH: 'C:\\new;C:\\old' })
  })
  it('valor ausente en un ámbito: usa el otro', async () => {
    const exec = fakeExec({}, ps('C:\\sys', null))
    expect((await refreshWindowsPath({ Path: 'C:\\o' }, exec, 'win32'))['Path']).toBe('C:\\sys;C:\\o')
  })
  it('ambos ausentes, salida rara o fallo de los dos: entorno sin tocar y sin lanzar', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const env: Env = { Path: 'C:\\o' }
    expect(await refreshWindowsPath(env, fakeExec({}, ps(null, null)), 'win32')).toBe(env)
    expect(warn).toHaveBeenCalledTimes(0)
    expect(await refreshWindowsPath(env, fakeExec({}), 'win32')).toBe(env)
    expect(await refreshWindowsPath(env, fakeExec({ [SYS]: 'basura', [USER]: 'basura' }), 'win32')).toBe(env)
    expect(await refreshWindowsPath(env, fakeExec({ [SYS]: new Error('timeout') }), 'win32')).toBe(env)
    // Cada caída a reg avisa una vez; los dos últimos además fallan con reg.
    expect(warn).toHaveBeenCalledTimes(5)
    warn.mockRestore()
  })
  it('fuera de Windows: tal cual, sin ejecutar nada', async () => {
    const exec = vi.fn()
    const env: Env = { PATH: '/usr/bin' }
    expect(await refreshWindowsPath(env, exec, 'linux')).toBe(env)
    expect(exec).not.toHaveBeenCalled()
  })
  it.runIf(process.platform === 'win32')('reg real: devuelve una cadena no vacía', async () => {
    const env: Env = {}
    for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v
    const value = await readRegPath(USER, env)
    expect(typeof value).toBe('string')
    expect(value.length).toBeGreaterThan(0)
  })
  it.runIf(process.platform === 'win32')('PowerShell real: lee el Path del sistema', async () => {
    const env: Env = {}
    for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v
    const paths = await readPathsWithPowerShell(env)
    expect(paths.system?.toLowerCase()).toContain('system32')
  }, 20_000)
})
