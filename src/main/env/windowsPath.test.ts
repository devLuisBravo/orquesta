import { describe, expect, it, vi } from 'vitest'
import type { Env, ExecFn } from './shellEnv'
import { expandEnvVars, parseRegQuery, readRegPath, refreshWindowsPath } from './windowsPath'

const reg = (type: string, data: string): string =>
  `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    ${type}    ${data}\r\n\r\n`

/** `exec` falso: responde según la clave consultada (args[1]); sin entrada, reg sale con código 1. */
function fakeExec(byKey: Record<string, string | Error>): ExecFn {
  return vi.fn(async (_file: string, args: string[]) => {
    const r = byKey[args[1]!]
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
  it('sistema primero, luego usuario, luego el actual, sin duplicados', async () => {
    const exec = fakeExec({
      [SYS]: reg('REG_EXPAND_SZ', '%SystemRoot%\\system32;C:\\sys'),
      [USER]: reg('REG_EXPAND_SZ', '%USERPROFILE%\\.local\\bin;C:\\sys')
    })
    const env: Env = { Path: 'C:\\old;C:\\sys', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\yo', FOO: 'bar' }
    const out = await refreshWindowsPath(env, exec, 'win32')
    expect(out['Path']).toBe('C:\\Windows\\system32;C:\\sys;C:\\Users\\yo\\.local\\bin;C:\\old')
    expect(out['FOO']).toBe('bar')
    expect(env['Path']).toBe('C:\\old;C:\\sys')
  })
  it('respeta la clave PATH existente', async () => {
    const exec = fakeExec({ [USER]: reg('REG_SZ', 'C:\\new') })
    expect(await refreshWindowsPath({ PATH: 'C:\\old' }, exec, 'win32')).toEqual({ PATH: 'C:\\new;C:\\old' })
  })
  it('valor ausente en una clave: usa la otra', async () => {
    const exec = fakeExec({ [SYS]: reg('REG_SZ', 'C:\\sys') })
    expect((await refreshWindowsPath({ Path: 'C:\\o' }, exec, 'win32'))['Path']).toBe('C:\\sys;C:\\o')
  })
  it('ambas ausentes, salida rara o fallo de reg: entorno sin tocar y sin lanzar', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const env: Env = { Path: 'C:\\o' }
    expect(await refreshWindowsPath(env, fakeExec({}), 'win32')).toBe(env)
    expect(await refreshWindowsPath(env, fakeExec({ [SYS]: 'basura', [USER]: 'basura' }), 'win32')).toBe(env)
    expect(await refreshWindowsPath(env, fakeExec({ [SYS]: new Error('timeout') }), 'win32')).toBe(env)
    expect(warn).toHaveBeenCalledTimes(2)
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
})
