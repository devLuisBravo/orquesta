import { describe, expect, it } from 'vitest'
import {
  createGrokLoginWatcher,
  findGrok,
  grokInstallPath,
  grokLogout,
  grokModels,
  grokSessionUsage,
  grokWorktreeForget,
  parseGrokDeviceLogin,
  parseGrokModels,
  parseGrokUsage,
  parseGrokVersion
} from './grokCli'
import type { GrokRunFn } from './grokCli'

const SESSION = 'aaaaaaaa-2222-4333-8444-555555555555'

// Salidas reales de `grok 1.0.112` (fase 0 y `grok models` con un GROK_HOME vacío).
const MODELS_LOGGED_OUT = 'You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n'
const MODELS_LOGGED_IN =
  'You are logged in with grok.com.\r\n\r\nDefault model: grok-4.7-build-fast\r\n\r\nAvailable models:\r\n  - grok-4.6\r\n  * grok-4.7-build-fast (default)\r\n  - grok-4.5\r\n'

describe('grok: versión y dónde está', () => {
  it('parseGrokVersion: la primera línea tal cual', () => {
    expect(parseGrokVersion('grok 1.0.112 (87734434fd21)\n')).toBe('grok 1.0.112 (87734434fd21)')
    expect(parseGrokVersion('error')).toBeNull()
    expect(parseGrokVersion('')).toBeNull()
  })

  it('findGrok: primero el PATH; si no, ~/.grok/bin', async () => {
    const lookup = async (): Promise<string> => 'C:\\tools\\grok\r\nC:\\tools\\grok.exe\r\n'
    expect(await findGrok({}, { platform: 'win32', lookup, isFile: async () => false })).toBe('C:\\tools\\grok.exe')
    const none = async (): Promise<string> => {
      throw new Error('INFO: no se encontró')
    }
    const home = 'C:\\Users\\yo'
    const installed = grokInstallPath(home, 'win32')
    expect(installed).toBe('C:\\Users\\yo\\.grok\\bin\\grok.exe')
    expect(await findGrok({}, { platform: 'win32', home, lookup: none, isFile: async (p) => p === installed })).toBe(installed)
    expect(await findGrok({}, { platform: 'win32', home, lookup: none, isFile: async () => false })).toBeNull()
    expect(grokInstallPath('/home/yo', 'linux')).toBe('/home/yo/.grok/bin/grok')
  })
})

describe('grok models: sesión y lista', () => {
  it('sin sesión (siempre sale con 0): la primera línea lo dice', () => {
    expect(parseGrokModels(MODELS_LOGGED_OUT)).toEqual({
      loggedIn: false,
      method: null,
      defaultModel: 'grok-4.6',
      models: [
        { id: 'grok-4.6', isDefault: true },
        { id: 'grok-4.5', isDefault: false }
      ]
    })
  })

  it('con sesión, con CRLF: método y modelo por defecto', () => {
    const out = parseGrokModels(MODELS_LOGGED_IN)
    expect(out.loggedIn).toBe(true)
    expect(out.method).toBe('grok.com')
    expect(out.defaultModel).toBe('grok-4.7-build-fast')
    expect(out.models.map((m) => m.id)).toEqual(['grok-4.6', 'grok-4.7-build-fast', 'grok-4.5'])
    expect(out.models.filter((m) => m.isDefault).map((m) => m.id)).toEqual(['grok-4.7-build-fast'])
  })

  it('salida desconocida: nada inventado', () => {
    expect(parseGrokModels('Error: algo raro')).toEqual({ loggedIn: null, method: null, defaultModel: null, models: [] })
  })

  it('grokModels ejecuta `grok models` con el entorno de la cuenta', async () => {
    const calls: { file: string; args: string[]; env: Record<string, string> }[] = []
    const run: GrokRunFn = async (file, args, options) => {
      calls.push({ file, args, env: options.env })
      return { code: 0, stdout: MODELS_LOGGED_OUT }
    }
    const out = await grokModels('/bin/grok', { GROK_HOME: '/data/accounts/a' }, 'linux', run)
    expect(out.loggedIn).toBe(false)
    expect(calls).toEqual([{ file: '/bin/grok', args: ['models'], env: { GROK_HOME: '/data/accounts/a' } }])
  })

  it('grokLogout: lanza en español si falla', async () => {
    await expect(grokLogout('/bin/grok', {}, 'linux', async () => ({ code: 0, stdout: '' }))).resolves.toBeUndefined()
    await expect(grokLogout('/bin/grok', {}, 'linux', async () => ({ code: 1, stdout: '' }))).rejects.toThrow('grok logout')
    await expect(
      grokLogout('/bin/grok', {}, 'linux', async () => {
        throw new Error('ENOENT')
      })
    ).rejects.toThrow('No se pudo cerrar la sesión')
  })
})

describe('grok login --device-auth: página y código', () => {
  it('la página de accounts.x.ai y su código', () => {
    const out = 'Open this URL in a browser:\n  https://accounts.x.ai/oauth2/device?user_code=WXYZ-1234\nand enter the code: WXYZ-1234\n'
    expect(parseGrokDeviceLogin(out)).toEqual({ url: 'https://accounts.x.ai/oauth2/device?user_code=WXYZ-1234', code: 'WXYZ-1234' })
  })

  it('con colores y sin línea de código: el código sale de la URL', () => {
    const out = '\x1b[1mVisit\x1b[0m https://accounts.x.ai/oauth2/device?user_code=AB12CD34 \x1b[2mto sign in\x1b[0m\n'
    expect(parseGrokDeviceLogin(out)).toEqual({ url: 'https://accounts.x.ai/oauth2/device?user_code=AB12CD34', code: 'AB12CD34' })
  })

  it('solo páginas de inicio de sesión de Grok; una URL a medias aún no vale', () => {
    expect(parseGrokDeviceLogin('Go to https://evil.example/device?user_code=AAAA-1111\n').url).toBeNull()
    expect(parseGrokDeviceLogin('https://accounts.x.ai/oauth2/dev').url).toBeNull()
  })

  it('el vigilante avisa solo cuando cambia y se queda con lo primero', () => {
    const watcher = createGrokLoginWatcher()
    expect(watcher.push('Signing in…\n')).toBeNull()
    expect(watcher.push('Open https://accounts.x.ai/oauth2/device?user_code=QQQQ-9999 ')).toEqual({
      url: 'https://accounts.x.ai/oauth2/device?user_code=QQQQ-9999',
      code: 'QQQQ-9999'
    })
    expect(watcher.push('\nOpen https://accounts.x.ai/oauth2/device?user_code=ZZZZ-0000\n')).toBeNull()
  })
})

describe('grok usage <id>: tokens de la sesión', () => {
  const JSON_OUT = JSON.stringify({
    session: {
      inputTokens: 1200,
      outputTokens: 300,
      cachedReadTokens: 5000,
      cacheCreationTokens: 40,
      reasoningTokens: 10,
      totalTokens: 6550,
      costUsdTicks: 281640000
    },
    turns: []
  })

  it('parseGrokUsage', () => {
    expect(parseGrokUsage(JSON_OUT)).toEqual({ input: 1200, output: 300, cacheCreation: 40, cacheRead: 5000 })
    expect(parseGrokUsage('Error: nope')).toBeNull()
    expect(parseGrokUsage('{"turns":[]}')).toBeNull()
  })

  it('grokSessionUsage: solo con un id de sesión y código 0', async () => {
    const seen: string[][] = []
    const run: GrokRunFn = async (_file, args) => {
      seen.push(args)
      return { code: 0, stdout: JSON_OUT }
    }
    expect(await grokSessionUsage('/bin/grok', {}, SESSION, 'linux', run)).toMatchObject({ input: 1200 })
    expect(seen).toEqual([['usage', SESSION]])
    expect(await grokSessionUsage('/bin/grok', {}, '--help', 'linux', run)).toBeNull()
    expect(await grokSessionUsage('/bin/grok', {}, SESSION, 'linux', async () => ({ code: 2, stdout: JSON_OUT }))).toBeNull()
  })
})

describe('grok: worktrees', () => {
  it('grokWorktreeForget: `grok worktree rm <ruta>` sin -f; nunca lanza', async () => {
    const seen: string[][] = []
    const run: GrokRunFn = async (_file, args) => {
      seen.push(args)
      return { code: 0, stdout: '' }
    }
    expect(await grokWorktreeForget('/bin/grok', {}, '/g/worktrees/k/uno', 'linux', run)).toBe(true)
    expect(seen).toEqual([['worktree', 'rm', '/g/worktrees/k/uno']])
    expect(await grokWorktreeForget('/bin/grok', {}, '/w', 'linux', async () => ({ code: 1, stdout: '' }))).toBe(false)
    expect(
      await grokWorktreeForget('/bin/grok', {}, '/w', 'linux', async () => {
        throw new Error('ENOENT')
      })
    ).toBe(false)
  })
})
