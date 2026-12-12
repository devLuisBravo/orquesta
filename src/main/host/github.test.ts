import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GithubStatusSchema } from '@shared/githubSchemas'
import {
  AUTH_TIMEOUT_MS,
  GH_LOGIN_ARGS,
  VERSION_TIMEOUT_MS,
  WINGET_INSTALL_ARGS,
  commandFor,
  createDeviceLoginWatcher,
  createGithub,
  detailOf,
  existsOrAlias,
  findGhCli,
  findNodeForTests,
  findWinget,
  ghInstallCommand,
  ghLoginCommand,
  ghNoBrowserEnv,
  ghQueryEnv,
  ghTerminalEnv,
  isRejectedSession,
  knownGhPaths,
  parseAuthStatusJson,
  parseAuthStatusText,
  parseDeviceLogin,
  parseGhVersion,
  plainTerminalText,
  redactTokens,
  sessionSource,
  shlexQuote,
  statusFromAuth
} from './github'
import type { GhAuthEntry, RunFn, RunResult } from './github'

// Todo inventado: cuentas, rutas y salidas (con la forma de las de verdad de varias versiones de gh).

/** Ninguna llamada puede pedir el token. */
const FORBIDDEN_ARGS = ['--show-token', '-t', 'token', 'logout', 'refresh']
const assertNoTokenArgs = (args: string[]): void => {
  for (const bad of FORBIDDEN_ARGS) expect(args, `no debe pasar ${bad}`).not.toContain(bad)
}

const entry = (over: Partial<GhAuthEntry> = {}): GhAuthEntry => ({
  state: 'success',
  login: 'octo-luis',
  active: true,
  source: 'keyring',
  error: null,
  ...over
})

describe('parseGhVersion', () => {
  it('lee la versión de varias épocas', () => {
    expect(parseGhVersion('gh version 2.106.1 (2026-12-04)\nhttps://github.com/cli/cli/releases/tag/v2.106.1\n')).toBe('2.106.1')
    expect(parseGhVersion('gh version 1.14.0 (2021-08-04)\nhttps://github.com/cli/cli/releases/tag/v1.14.0\n')).toBe('1.14.0')
    expect(parseGhVersion('gh version 2.46.0 (2024-04-22 Ubuntu 2.46.0-3)\n')).toBe('2.46.0')
    expect(parseGhVersion('gh version 2.106.1-fake (2026-12-04)')).toBe('2.106.1-fake')
    expect(parseGhVersion('gh version DEV\n')).toBe('DEV')
    expect(parseGhVersion('\x1b[1mgh version 2.50.0\x1b[0m')).toBe('2.50.0')
    expect(parseGhVersion('algo 2.3.4 raro')).toBe('2.3.4')
    expect(parseGhVersion('')).toBeNull()
    expect(parseGhVersion('nada')).toBeNull()
  })
})

describe('parseAuthStatusJson (gh auth status --json hosts)', () => {
  it('con sesión (2.106): la cuenta y de dónde sale, nunca el token ni los permisos', () => {
    const parsed = parseAuthStatusJson({
      hosts: {
        'github.com': [
          {
            state: 'success',
            active: true,
            host: 'github.com',
            login: 'octo-luis',
            tokenSource: 'keyring',
            scopes: 'gist, read:org, repo, workflow',
            gitProtocol: 'https'
          }
        ]
      }
    })
    expect(parsed).toEqual({ kind: 'entry', entry: entry() })
  })

  it('sin sesión: `{"hosts":{}}`', () => {
    expect(parseAuthStatusJson({ hosts: {} })).toEqual({ kind: 'none' })
    expect(parseAuthStatusJson({ hosts: { 'github.com': [] } })).toEqual({ kind: 'none' })
    expect(parseAuthStatusJson({ hosts: { 'ghe.example.com': [{ state: 'success', login: 'x', host: 'ghe.example.com' }] } })).toEqual({
      kind: 'none'
    })
  })

  it('varias cuentas: la activa', () => {
    const parsed = parseAuthStatusJson({
      hosts: {
        'github.com': [
          { state: 'success', active: false, host: 'github.com', login: 'ana-dev', tokenSource: 'keyring' },
          { state: 'success', active: true, host: 'github.com', login: 'octo-luis', tokenSource: 'keyring' }
        ]
      }
    })
    expect(parsed).toMatchObject({ kind: 'entry', entry: { login: 'octo-luis', active: true } })
  })

  it('estados de error, tiempo y renovación rechazada', () => {
    const one = (e: Record<string, unknown>) => parseAuthStatusJson({ hosts: { 'github.com': [{ host: 'github.com', active: true, ...e }] } })
    expect(one({ state: 'error', login: 'octo-luis', tokenSource: 'keyring', error: 'HTTP 401: Bad credentials (https://api.github.com/)' })).toEqual({
      kind: 'entry',
      entry: entry({ state: 'error', error: 'HTTP 401: Bad credentials (https://api.github.com/)' })
    })
    expect(one({ state: 'timeout', login: 'octo-luis' })).toMatchObject({ entry: { state: 'timeout', source: null } })
    expect(one({ state: 'refresh_expired', login: 'octo-luis', tokenSource: '' })).toMatchObject({ entry: { state: 'refresh-expired' } })
    expect(one({ state: 'loquesea', login: 'octo-luis' })).toMatchObject({ entry: { state: 'unknown' } })
    expect(one({ state: 'success', login: 'octo-luis', tokenSource: 'GH_TOKEN' })).toMatchObject({ entry: { source: 'env' } })
    expect(one({ state: 'success', login: 'octo-luis', tokenSource: 'C:\\Users\\x\\AppData\\Roaming\\GitHub CLI\\hosts.yml' })).toMatchObject({
      entry: { source: 'file' }
    })
  })

  it('tapa cualquier token que se colara en el error', () => {
    const parsed = parseAuthStatusJson({
      hosts: { 'github.com': [{ state: 'error', login: 'octo-luis', error: 'algo con ghp_abcdefghijklmnopqrstuvwxyz0123456789 dentro' }] }
    })
    expect(parsed).toMatchObject({ entry: { error: 'algo con [token oculto] dentro' } })
  })

  it('tolera formas raras sin lanzar', () => {
    expect(parseAuthStatusJson(undefined)).toBeNull()
    expect(parseAuthStatusJson(null)).toBeNull()
    expect(parseAuthStatusJson([])).toBeNull()
    expect(parseAuthStatusJson({})).toBeNull()
    expect(parseAuthStatusJson({ hosts: [] })).toBeNull()
    expect(parseAuthStatusJson({ hosts: { 'github.com': 'x' } })).toBeNull()
    expect(parseAuthStatusJson({ hosts: { 'github.com': [null, 3, 'x'] } })).toEqual({ kind: 'none' })
    // Un login que no es de GitHub no pasa.
    expect(parseAuthStatusJson({ hosts: { 'github.com': [{ state: 'success', login: 'a b<c>' }] } })).toMatchObject({
      entry: { login: null }
    })
  })
})

describe('parseAuthStatusText (versiones sin --json)', () => {
  it('2.40+ con sesión (y colores): ignora el token enmascarado', () => {
    const text = [
      'github.com',
      '  \x1b[0;32m✓\x1b[0m Logged in to github.com account \x1b[1mocto-luis\x1b[0m (keyring)',
      '  - Active account: \x1b[1mtrue\x1b[0m',
      '  - Git operations protocol: \x1b[1mhttps\x1b[0m',
      '  - Token: \x1b[1mgho_************************************\x1b[0m',
      "  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'",
      ''
    ].join('\n')
    expect(parseAuthStatusText(text)).toEqual({ kind: 'entry', entry: entry() })
  })

  it('2.40+ con varias cuentas: la activa', () => {
    const text = [
      'github.com',
      '  ✓ Logged in to github.com account ana-dev (keyring)',
      '  - Active account: false',
      '  - Git operations protocol: https',
      '  ✓ Logged in to github.com account octo-luis (keyring)',
      '  - Active account: true',
      ''
    ].join('\r\n')
    expect(parseAuthStatusText(text)).toMatchObject({ kind: 'entry', entry: { login: 'octo-luis' } })
  })

  it('antes de 2.40: «as NOMBRE» y la ruta de hosts.yml', () => {
    const text = [
      'github.com',
      '  ✓ Logged in to github.com as octo-luis (/home/luis/.config/gh/hosts.yml)',
      '  ✓ Git operations for github.com configured to use https protocol.',
      '  ✓ Token: *******************',
      ''
    ].join('\n')
    expect(parseAuthStatusText(text)).toEqual({ kind: 'entry', entry: entry({ source: 'file' }) })
    expect(parseAuthStatusText('github.com\n  ✓ Logged in to github.com as octo-luis (oauth_token)\n')).toMatchObject({
      entry: { source: 'file' }
    })
    expect(parseAuthStatusText('github.com\n  ✓ Logged in to github.com as octo-luis (GITHUB_TOKEN)\n')).toMatchObject({
      entry: { source: 'env' }
    })
  })

  it('fallos: rechazada, sin red, tiempo agotado y renovación rechazada', () => {
    const rejected = [
      'github.com',
      '  X Failed to log in to github.com account octo-luis (keyring)',
      '  - Active account: true',
      '  - The token in keyring is invalid.',
      '  - To re-authenticate, run: gh auth login -h github.com',
      '  - To forget about this account, run: gh auth logout -h github.com -u octo-luis',
      ''
    ].join('\n')
    expect(parseAuthStatusText(rejected)).toEqual({ kind: 'entry', entry: entry({ state: 'error' }) })
    const offline = `${rejected}  - Error: Get "https://api.github.com/": dial tcp: lookup api.github.com: no such host\n`
    expect(parseAuthStatusText(offline)).toMatchObject({
      entry: { state: 'error', error: 'Get "https://api.github.com/": dial tcp: lookup api.github.com: no such host' }
    })
    expect(parseAuthStatusText('github.com\n  X Timeout trying to log in to github.com account octo-luis (keyring)\n  - Active account: true\n')).toMatchObject({
      entry: { state: 'timeout', login: 'octo-luis' }
    })
    expect(parseAuthStatusText('github.com\n  X Refresh token for github.com account octo-luis was rejected\n')).toMatchObject({
      entry: { state: 'refresh-expired', login: 'octo-luis' }
    })
    expect(parseAuthStatusText('github.com\n  X Failed to log in to github.com using token (GH_TOKEN)\n')).toMatchObject({
      entry: { state: 'error', login: null, source: 'env' }
    })
  })

  it('antes de 2.40: authentication failed / api call failed', () => {
    expect(
      parseAuthStatusText('github.com\n  X github.com: authentication failed\n  - The github.com token in /home/luis/.config/gh/hosts.yml is no longer valid.\n')
    ).toEqual({ kind: 'entry', entry: entry({ state: 'error', login: null, source: null }) })
    expect(parseAuthStatusText('github.com\n  X github.com: api call failed: Get "https://api.github.com/user": EOF\n')).toMatchObject({
      entry: { state: 'error', login: null, error: 'Get "https://api.github.com/user": EOF' }
    })
  })

  it('sin sesión (mensajes de varias versiones) y solo otros hosts', () => {
    for (const text of [
      'You are not logged into any GitHub hosts. To log in, run: gh auth login\n',
      'You are not logged into any GitHub hosts. Run gh auth login to authenticate.\n',
      'You are not logged into any accounts on github.com\n',
      'Hostname "github.com" not found among authenticated GitHub hosts\n'
    ]) {
      expect(parseAuthStatusText(text), text).toEqual({ kind: 'none' })
    }
    expect(parseAuthStatusText('ghe.example.com\n  ✓ Logged in to ghe.example.com account octo-luis (keyring)\n')).toEqual({ kind: 'none' })
  })

  it('lo que no se entiende: null', () => {
    expect(parseAuthStatusText('')).toBeNull()
    expect(parseAuthStatusText('panic: runtime error\n')).toBeNull()
  })
})

describe('statusFromAuth', () => {
  it('sin cuenta, con sesión y de una variable de entorno', () => {
    expect(statusFromAuth({ kind: 'none' }, '2.106.1')).toEqual({
      installed: true,
      version: '2.106.1',
      loggedIn: false,
      host: 'github.com',
      problem: 'not-logged-in',
      message: 'GitHub CLI no tiene ninguna sesión de github.com.'
    })
    expect(statusFromAuth({ kind: 'entry', entry: entry() }, null)).toEqual({
      installed: true,
      loggedIn: true,
      login: 'octo-luis',
      source: 'keyring',
      host: 'github.com'
    })
    expect(statusFromAuth({ kind: 'entry', entry: entry({ source: 'env' }) }, null)).toMatchObject({ loggedIn: true, source: 'env' })
  })

  it('rechazada → session-invalid; sin red o tiempo → unverified (con la cuenta)', () => {
    const rejected = statusFromAuth({ kind: 'entry', entry: entry({ state: 'error', error: 'HTTP 401: Bad credentials (https://api.github.com/)' }) }, null)
    expect(rejected).toMatchObject({ loggedIn: false, login: 'octo-luis', problem: 'session-invalid' })
    expect(rejected.message).toContain('vuelve a iniciar sesión')
    expect(statusFromAuth({ kind: 'entry', entry: entry({ state: 'error', error: null }) }, null).problem).toBe('session-invalid')
    expect(statusFromAuth({ kind: 'entry', entry: entry({ state: 'refresh-expired' }) }, null)).toMatchObject({
      loggedIn: false,
      problem: 'session-invalid',
      message: 'La sesión de @octo-luis de GitHub caducó: vuelve a iniciar sesión.'
    })
    const env = statusFromAuth({ kind: 'entry', entry: entry({ login: null, source: 'env', state: 'error', error: 'HTTP 401: Bad credentials' }) }, null)
    expect(env.message).toContain('GH_TOKEN')

    const offline = statusFromAuth(
      { kind: 'entry', entry: entry({ state: 'error', error: 'Get "https://api.github.com/": dial tcp: lookup api.github.com: no such host' }) },
      '2.106.1'
    )
    expect(offline).toMatchObject({ loggedIn: true, login: 'octo-luis', problem: 'unverified', version: '2.106.1' })
    expect(offline.message).toContain('¿sin conexión?')
    expect(offline.message).toContain('no such host')
    expect(statusFromAuth({ kind: 'entry', entry: entry({ state: 'timeout' }) }, null)).toMatchObject({ loggedIn: true, problem: 'unverified' })
    expect(statusFromAuth({ kind: 'entry', entry: entry({ state: 'unknown' }) }, null)).toMatchObject({ loggedIn: true, problem: 'unverified' })
  })

  it('siempre cumple el esquema (mensajes acotados)', () => {
    const long = statusFromAuth({ kind: 'entry', entry: entry({ state: 'error', error: `Get x: ${'y'.repeat(2000)}` }) }, '2.106.1')
    expect(GithubStatusSchema.safeParse(long).success).toBe(true)
    expect(long.message!.length).toBeLessThanOrEqual(500)
  })

  it('isRejectedSession', () => {
    expect(isRejectedSession(null)).toBe(true)
    expect(isRejectedSession('HTTP 401: Bad credentials (https://api.github.com/)')).toBe(true)
    expect(isRejectedSession('HTTP 503: Service Unavailable')).toBe(false)
    expect(isRejectedSession('Get "https://api.github.com/": proxyconnect tcp: dial tcp 127.0.0.1:9: connectex: refused')).toBe(false)
  })
})

describe('tokens fuera y textos', () => {
  it('redactTokens y detailOf', () => {
    expect(redactTokens('a gho_ABCDEFGHIJKLMNOP1234 b github_pat_11ABCDEFG0123456789_xyz c')).toBe('a [token oculto] b [token oculto] c')
    expect(redactTokens('sha 0123456789abcdef0123456789abcdef01234567 fin')).toBe('sha [token oculto] fin')
    expect(redactTokens('gho_************************************')).toBe('gho_************************************')
    expect(detailOf('\n\n  \x1b[31mprimera\x1b[0m línea  \nsegunda')).toBe('primera línea')
    expect(detailOf('x'.repeat(1000))).toHaveLength(300)
    expect(detailOf('')).toBe('')
  })

  it('sessionSource', () => {
    expect(sessionSource('keyring')).toBe('keyring')
    expect(sessionSource('GH_TOKEN')).toBe('env')
    expect(sessionSource('GITHUB_ENTERPRISE_TOKEN')).toBe('env')
    expect(sessionSource('oauth_token')).toBe('file')
    expect(sessionSource('/home/luis/.config/gh/hosts.yml')).toBe('file')
    expect(sessionSource('')).toBeNull()
    expect(sessionSource('otra-cosa')).toBeNull()
  })

  it('plainTerminalText: colores fuera, movimientos de cursor como espacio, \\r\\n como \\n', () => {
    expect(plainTerminalText('\x1b[1mhola\x1b[0m\r\nmundo\x1b[K\r')).toBe('hola\nmundo\n')
    expect(plainTerminalText('Press\x1b[1CEnter\x1b]0;título\x07!\x1b(B\x07')).toBe('Press Enter!')
  })
})

describe('localizar gh y winget', () => {
  const only = (...paths: string[]) => (p: string) => paths.includes(p)

  it('PATH primero', () => {
    expect(findGhCli({ env: { PATH: '/x:/opt/bin' }, platform: 'linux', exists: only('/opt/bin/gh', '/usr/bin/gh') })).toBe('/opt/bin/gh')
    expect(findGhCli({ env: { Path: 'C:\\a;"C:\\tools\\gh\\"' }, platform: 'win32', exists: only('C:\\tools\\gh\\gh.exe') })).toBe(
      'C:\\tools\\gh\\gh.exe'
    )
    expect(findGhCli({ env: { pAtH: 'C:\\b' }, platform: 'win32', exists: only('C:\\b\\gh.exe') })).toBe('C:\\b\\gh.exe')
  })

  it('en Windows solo gh.exe (un .cmd no se puede lanzar sin shell)', () => {
    expect(findGhCli({ env: { Path: 'C:\\b' }, platform: 'win32', exists: only('C:\\b\\gh.cmd') })).toBeNull()
  })

  it('rutas conocidas: MSI, por usuario, scoop, chocolatey, winget', () => {
    const env = { USERPROFILE: 'C:\\Users\\ana', LOCALAPPDATA: 'D:\\Local', ProgramFiles: 'E:\\Programas' }
    const known = knownGhPaths('win32', env)
    expect(known).toEqual([
      'E:\\Programas\\GitHub CLI\\gh.exe',
      'C:\\Program Files\\GitHub CLI\\gh.exe',
      'C:\\Program Files (x86)\\GitHub CLI\\gh.exe',
      'D:\\Local\\Programs\\GitHub CLI\\gh.exe',
      'D:\\Local\\Microsoft\\WinGet\\Links\\gh.exe',
      'C:\\Users\\ana\\scoop\\shims\\gh.exe',
      'C:\\ProgramData\\chocolatey\\bin\\gh.exe'
    ])
    expect(knownGhPaths('win32', {})[0]).toBe('C:\\Program Files\\GitHub CLI\\gh.exe')
    expect(new Set(knownGhPaths('win32', {})).size).toBe(knownGhPaths('win32', {}).length)
    expect(findGhCli({ env: { Path: '' }, platform: 'win32', exists: only('C:\\Program Files\\GitHub CLI\\gh.exe') })).toBe(
      'C:\\Program Files\\GitHub CLI\\gh.exe'
    )
    expect(findGhCli({ env: { SCOOP: 'S:\\scoop' }, platform: 'win32', exists: only('S:\\scoop\\shims\\gh.exe') })).toBe('S:\\scoop\\shims\\gh.exe')
    expect(findGhCli({ env: {}, platform: 'darwin', exists: only('/opt/homebrew/bin/gh') })).toBe('/opt/homebrew/bin/gh')
    expect(findGhCli({ env: {}, platform: 'linux', exists: () => false })).toBeNull()
  })

  it('winget: PATH o el alias de WindowsApps; fuera de Windows, nada', () => {
    expect(findWinget({ env: { Path: 'C:\\w' }, platform: 'win32', exists: only('C:\\w\\winget.exe') })).toBe('C:\\w\\winget.exe')
    expect(
      findWinget({ env: { LOCALAPPDATA: 'C:\\Users\\ana\\AppData\\Local' }, platform: 'win32', exists: only('C:\\Users\\ana\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe') })
    ).toBe('C:\\Users\\ana\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe')
    expect(
      findWinget({ env: { USERPROFILE: 'C:\\Users\\ana' }, platform: 'win32', exists: only('C:\\Users\\ana\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe') })
    ).toBe('C:\\Users\\ana\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe')
    expect(findWinget({ env: {}, platform: 'win32', exists: () => false })).toBeNull()
    expect(findWinget({ env: { PATH: '/usr/bin' }, platform: 'linux', exists: () => true })).toBeNull()
  })

  it('existsOrAlias con archivos de verdad', () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orq-gh-exists-')))
    try {
      const file = join(dir, 'a.exe')
      writeFileSync(file, '')
      expect(existsOrAlias(file)).toBe(true)
      expect(existsOrAlias(join(dir, 'no.exe'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('node para los scripts de pruebas en una terminal', () => {
  it('el del PATH (`node.exe` en Windows); null si no hay', () => {
    const exists = (p: string): boolean => p === 'C:\\nodejs\\node.exe' || p === '/usr/local/bin/node'
    expect(findNodeForTests({ env: { Path: 'C:\\x;"C:\\nodejs\\"' }, platform: 'win32', exists })).toBe('C:\\nodejs\\node.exe')
    expect(findNodeForTests({ env: { PATH: '/usr/bin:/usr/local/bin' }, platform: 'linux', exists })).toBe('/usr/local/bin/node')
    expect(findNodeForTests({ env: { Path: 'C:\\x' }, platform: 'win32', exists })).toBeNull()
  })
})

describe('comandos (puros)', () => {
  it('iniciar sesión: los flags comprobados', () => {
    expect(GH_LOGIN_ARGS).toEqual(['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'])
    expect(ghLoginCommand('C:\\Program Files\\GitHub CLI\\gh.exe')).toEqual({
      file: 'C:\\Program Files\\GitHub CLI\\gh.exe',
      args: [...GH_LOGIN_ARGS],
      extraEnv: {}
    })
    expect(ghLoginCommand('/e2e/fake-gh.mjs', '/node')).toEqual({
      file: '/node',
      args: ['/e2e/fake-gh.mjs', ...GH_LOGIN_ARGS],
      extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
    })
    assertNoTokenArgs([...GH_LOGIN_ARGS])
  })

  it('instalar con winget: solo Windows y con winget', () => {
    expect(WINGET_INSTALL_ARGS).toEqual([
      'install',
      '--id',
      'GitHub.cli',
      '-e',
      '--source',
      'winget',
      '--accept-package-agreements',
      '--accept-source-agreements'
    ])
    expect(ghInstallCommand({ platform: 'win32', winget: 'C:\\w\\winget.exe' })).toEqual({
      file: 'C:\\w\\winget.exe',
      args: [...WINGET_INSTALL_ARGS],
      extraEnv: {}
    })
    expect(ghInstallCommand({ platform: 'win32', winget: null })).toBeNull()
    expect(ghInstallCommand({ platform: 'darwin', winget: '/x/winget' })).toBeNull()
    expect(commandFor('/e2e/fake-winget.mjs', ['install'], '/node')).toEqual({
      file: '/node',
      args: ['/e2e/fake-winget.mjs', 'install'],
      extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
    })
  })

  it('entornos: consultas sin preguntas, colores ni depuración; la terminal, con preguntas', () => {
    const base = {
      Path: 'C:\\x',
      GH_TOKEN: 'lo-que-ponga-el-usuario',
      gh_debug: 'api',
      DEBUG: '1',
      GH_FORCE_TTY: '1',
      GH_PROMPT_DISABLED: '',
      no_color: '',
      GH_TELEMETRY: 'log',
      VACIA: undefined
    }
    const query = ghQueryEnv(base)
    expect(query).toEqual({
      Path: 'C:\\x',
      GH_TOKEN: 'lo-que-ponga-el-usuario',
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
      GH_SPINNER_DISABLED: '1',
      NO_COLOR: '1',
      CLICOLOR: '0',
      GH_TELEMETRY: '0'
    })
    const terminal = ghTerminalEnv(base)
    expect(terminal).not.toHaveProperty('GH_PROMPT_DISABLED')
    expect(terminal).not.toHaveProperty('gh_debug')
    expect(terminal).not.toHaveProperty('DEBUG')
    expect(terminal).toMatchObject({ Path: 'C:\\x', GH_NO_UPDATE_NOTIFIER: '1', GH_TELEMETRY: '0', no_color: '' })
  })

  it('sin navegador en el anfitrión: `GH_BROWSER` es su ejecutable en modo Node con `-e 0`, como una palabra de shell', () => {
    expect(shlexQuote('C:\\Program Files\\Orquesta\\Orquesta.exe')).toBe('"C:\\\\Program Files\\\\Orquesta\\\\Orquesta.exe"')
    expect(shlexQuote('/opt/Orq "beta"/orquesta')).toBe('"/opt/Orq \\"beta\\"/orquesta"')
    expect(ghNoBrowserEnv('C:\\Program Files\\Orquesta\\Orquesta.exe', true)).toEqual({
      GH_BROWSER: '"C:\\\\Program Files\\\\Orquesta\\\\Orquesta.exe" -e 0',
      ELECTRON_RUN_AS_NODE: '1'
    })
    expect(ghNoBrowserEnv('/usr/bin/node', false)).toEqual({ GH_BROWSER: '"/usr/bin/node" -e 0' })
  })
})

describe('parseDeviceLogin y createDeviceLoginWatcher', () => {
  const ptyOutput =
    '\x1b[?25l? Authenticate Git with your GitHub credentials? \x1b[1mYes\x1b[0m\r\n' +
    '\r\n\x1b[0;33m!\x1b[0m First copy your one-time code: \x1b[0;1;39mABCD-12EF\x1b[0m\r\n' +
    '\x1b[0;1;39mPress Enter\x1b[0m to open https://github.com/login/device in your browser... '

  it('en una terminal (colores, sin salto tras «browser...»)', () => {
    expect(parseDeviceLogin(ptyOutput)).toEqual({ code: 'ABCD-12EF', url: 'https://github.com/login/device' })
  })

  it('sin terminal y con --clipboard', () => {
    expect(
      parseDeviceLogin('\n! First copy your one-time code: WXYZ-0001\nOpen this URL to continue in your web browser: https://github.com/login/device\n')
    ).toEqual({ code: 'WXYZ-0001', url: 'https://github.com/login/device' })
    expect(parseDeviceLogin('! One-time code (QQQQ-7777) copied to clipboard\n')).toEqual({ code: 'QQQQ-7777', url: null })
  })

  it('la consola de Windows con movimientos de cursor en vez de espacios', () => {
    const conpty = '!\x1b[1CFirst\x1b[1Ccopy\x1b[1Cyour\x1b[1Cone-time\x1b[1Ccode:\x1b[1CABCD-1234\x1b[K\r\nPress\x1b[1CEnter\x1b[1Cto\x1b[1Copen\x1b[1Chttps://github.com/login/device\x1b[1Cin'
    expect(parseDeviceLogin(conpty)).toEqual({ code: 'ABCD-1234', url: 'https://github.com/login/device' })
  })

  it('nada a medias: al final de la salida aún puede faltar un trozo', () => {
    expect(parseDeviceLogin('Press Enter to open https://github.com/login/dev')).toEqual({ code: null, url: null })
    expect(parseDeviceLogin('Press Enter to open https://github.com/login/device')).toEqual({ code: null, url: null })
    expect(parseDeviceLogin('code: ABCD-1234')).toEqual({ code: null, url: null })
  })

  it('solo páginas https de github.com (la del dispositivo)', () => {
    for (const bad of [
      'http://github.com/login/device',
      'https://github.com.evil.example/login/device',
      'https://evil.example/github.com/login/device',
      'https://github.com@evil.example/login/device',
      'https://user@github.com/login/device',
      'https://github.com:8443/login/device',
      'https://github.com/cli/cli/releases/tag/v2.107.0'
    ]) {
      expect(parseDeviceLogin(`open ${bad} now\n`).url, bad).toBeNull()
    }
    expect(parseDeviceLogin('(https://github.com/login/device).\n').url).toBe('https://github.com/login/device')
  })

  it('el código: el de la línea que habla de un código; nunca uno de dentro de una URL', () => {
    expect(parseDeviceLogin('ref AAAA-1111 x\none-time code: BBBB-2222\n').code).toBe('BBBB-2222')
    expect(parseDeviceLogin('copia esto: CCCC-3333\n').code).toBe('CCCC-3333')
    expect(parseDeviceLogin('https://github.com/login/device?user_code=DDDD-4444 \n').code).toBeNull()
    expect(parseDeviceLogin('code: abcd-1234 y XABCD-1234 y ABCD-12345\n').code).toBeNull()
  })

  it('el vigilante: trozo a trozo, avisa solo cuando cambia', () => {
    const watcher = createDeviceLoginWatcher()
    expect(watcher.push('\n! First copy your one-time code: AB')).toBeNull()
    expect(watcher.push('CD-1234\r\nPress Enter to open https://github.com/lo')).toEqual({ code: 'ABCD-1234', url: null })
    expect(watcher.push('gin/device in your browser... ')).toEqual({ code: 'ABCD-1234', url: 'https://github.com/login/device' })
    expect(watcher.push('\n✓ Logged in as octo-luis\n')).toBeNull()
    expect(watcher.current()).toEqual({ code: 'ABCD-1234', url: 'https://github.com/login/device' })
  })
})

describe('createGithub (ejecución falsa)', () => {
  type Call = { file: string; args: string[]; timeout: number; env: Record<string, string> }
  const fakeRun = (respond: (args: string[]) => RunResult | Error | Promise<RunResult>) => {
    const calls: Call[] = []
    const run: RunFn = async (file, args, options) => {
      assertNoTokenArgs(args)
      calls.push({ file, args, timeout: options.timeout, env: options.env })
      const r = await respond(args)
      if (r instanceof Error) throw r
      return r
    }
    return { run, calls }
  }
  const ok = (stdout: string, stderr = '', code = 0): RunResult => ({ code, stdout, stderr })
  const VERSION = ok('gh version 2.106.1 (2026-12-04)\nhttps://github.com/cli/cli/releases/tag/v2.106.1\n')
  const JSON_OK = ok(
    JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, host: 'github.com', login: 'octo-luis', tokenSource: 'keyring', scopes: 'repo', gitProtocol: 'https' }] } })
  )
  const found = { exists: (p: string) => p === '/bin/gh', getEnv: () => ({ PATH: '/bin' }), platform: 'linux' as const }
  const isVersion = (a: string[]) => a[0] === '--version'
  const isJson = (a: string[]) => a.includes('--json')

  it('sin gh: not-installed sin ejecutar nada', async () => {
    const { run, calls } = fakeRun(() => VERSION)
    expect(await createGithub({ run, exists: () => false, getEnv: () => ({}), platform: 'linux' }).status()).toEqual({
      installed: false,
      loggedIn: false,
      host: 'github.com',
      problem: 'not-installed',
      message: 'No se encontró GitHub CLI (gh) en esta máquina.'
    })
    expect(calls).toHaveLength(0)
  })

  it('ENOENT al ejecutar: not-installed', async () => {
    const { run } = fakeRun(() => Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }))
    expect(await createGithub({ ...found, run }).status()).toMatchObject({ installed: false, problem: 'not-installed' })
  })

  it('con sesión: versión, cuenta y llamadas sin shell, con tiempos y el entorno de consulta', async () => {
    const { run, calls } = fakeRun((a) => (isVersion(a) ? VERSION : JSON_OK))
    const status = await createGithub({ ...found, run, getEnv: () => ({ PATH: '/bin', GH_DEBUG: 'api' }) }).status()
    expect(status).toEqual({ installed: true, version: '2.106.1', loggedIn: true, login: 'octo-luis', source: 'keyring', host: 'github.com' })
    expect(calls.map((c) => [c.file, c.args, c.timeout])).toEqual([
      ['/bin/gh', ['--version'], VERSION_TIMEOUT_MS],
      ['/bin/gh', ['auth', 'status', '--hostname', 'github.com', '--active', '--json', 'hosts'], AUTH_TIMEOUT_MS]
    ])
    expect(calls[1]!.env).toMatchObject({ GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_TELEMETRY: '0' })
    expect(calls[1]!.env).not.toHaveProperty('GH_DEBUG')
  })

  it('sin sesión (JSON vacío)', async () => {
    const { run } = fakeRun((a) => (isVersion(a) ? VERSION : ok('{"hosts":{}}\n', 'You are not logged into any GitHub hosts. To log in, run: gh auth login\n')))
    expect(await createGithub({ ...found, run }).status()).toMatchObject({ installed: true, loggedIn: false, problem: 'not-logged-in', version: '2.106.1' })
  })

  it('versión sin --json: cae al texto', async () => {
    const { run, calls } = fakeRun((a) => {
      if (isVersion(a)) return ok('gh version 2.45.0 (2024-03-04)\n')
      if (isJson(a)) return ok('', 'unknown flag: --json\n\nUsage:  gh auth status [flags]\n', 1)
      return ok('', 'github.com\n  X Failed to log in to github.com account octo-luis (keyring)\n  - Active account: true\n  - The token in keyring is invalid.\n', 1)
    })
    expect(await createGithub({ ...found, run }).status()).toMatchObject({
      installed: true,
      version: '2.45.0',
      loggedIn: false,
      login: 'octo-luis',
      problem: 'session-invalid'
    })
    expect(calls[2]!.args).toEqual(['auth', 'status', '--hostname', 'github.com'])
  })

  it('ni JSON ni texto reconocible: error con el detalle (sin tokens)', async () => {
    const { run } = fakeRun((a) => (isVersion(a) ? VERSION : ok('', 'panic: algo ghp_abcdefghijklmnop0123 roto\n', 2)))
    const status = await createGithub({ ...found, run }).status()
    expect(status).toMatchObject({ installed: true, loggedIn: false, problem: 'error', version: '2.106.1' })
    expect(status.message).toBe('GitHub CLI devolvió algo que no se entiende: panic: algo [token oculto] roto')
  })

  it('--version que falla o se cuelga: error', async () => {
    const failing = fakeRun(() => ok('', 'Segmentation fault\n', 139))
    expect(await createGithub({ ...found, run: failing.run }).status()).toMatchObject({
      installed: true,
      problem: 'error',
      message: 'GitHub CLI falló: Segmentation fault'
    })
    const hung = fakeRun(() => Object.assign(new Error('timeout'), { timedOut: true }))
    expect(await createGithub({ ...found, run: hung.run }).status()).toMatchObject({
      installed: true,
      problem: 'error',
      message: 'GitHub CLI no respondió a tiempo.'
    })
  })

  it('auth status colgado (red): la cuenta guardada sin red, como unverified', async () => {
    const timeout = () => Object.assign(new Error('timeout'), { timedOut: true })
    const withUser = fakeRun((a) => (isVersion(a) ? VERSION : a[0] === 'config' ? ok('octo-luis\n') : timeout()))
    expect(await createGithub({ ...found, run: withUser.run, authTimeoutMs: 1234 }).status()).toEqual({
      installed: true,
      version: '2.106.1',
      loggedIn: true,
      login: 'octo-luis',
      host: 'github.com',
      problem: 'unverified',
      message: 'No se pudo comprobar la sesión de @octo-luis con GitHub (no respondió a tiempo).'
    })
    expect(withUser.calls.map((c) => [c.args, c.timeout])).toEqual([
      [['--version'], VERSION_TIMEOUT_MS],
      [['auth', 'status', '--hostname', 'github.com', '--active', '--json', 'hosts'], 1234],
      [['config', 'get', 'user', '--host', 'github.com'], VERSION_TIMEOUT_MS]
    ])
    const noUser = fakeRun((a) => (isVersion(a) ? VERSION : a[0] === 'config' ? ok('', 'could not find key "user"\n', 1) : timeout()))
    expect(await createGithub({ ...found, run: noUser.run }).status()).toMatchObject({
      installed: true,
      loggedIn: false,
      problem: 'error',
      message: 'GitHub CLI no respondió a tiempo.'
    })
  })

  it('una sola comprobación a la vez', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const { run, calls } = fakeRun(async (a) => {
      await gate
      return isVersion(a) ? VERSION : JSON_OK
    })
    const gh = createGithub({ ...found, run })
    const a = gh.status()
    const b = gh.status()
    expect(a).toBe(b)
    release()
    expect((await a).loggedIn).toBe(true)
    expect(calls).toHaveLength(2)
    await gh.status()
    expect(calls).toHaveLength(4)
  })

  it('el entorno de cada vez: tras releer el Path, la encuentra', async () => {
    let env: Record<string, string> = { PATH: '/usr/bin' }
    const { run } = fakeRun((a) => (isVersion(a) ? VERSION : JSON_OK))
    const gh = createGithub({ run, exists: (p) => p === '/nuevo/gh', getEnv: async () => env, platform: 'linux' })
    expect((await gh.status()).installed).toBe(false)
    env = { PATH: '/usr/bin:/nuevo' }
    expect(await gh.findCli()).toBe('/nuevo/gh')
    expect((await gh.status()).loggedIn).toBe(true)
  })

  it('CLI fija (pruebas): si no existe, no instalada; si es un script, con Node y ELECTRON_RUN_AS_NODE', async () => {
    const { run, calls } = fakeRun((a) => (isVersion(a) ? VERSION : JSON_OK))
    const missing = createGithub({ run, cliPath: '/e2e/gh.mjs', exists: () => false, getEnv: () => ({}) })
    expect(await missing.status()).toMatchObject({ installed: false, problem: 'not-installed' })
    expect(await missing.loginCommand()).toBeNull()
    const script = createGithub({ run, cliPath: '/e2e/gh.mjs', nodePath: '/node', exists: (p) => p === '/e2e/gh.mjs', getEnv: () => ({ A: '1' }) })
    expect((await script.status()).loggedIn).toBe(true)
    expect(calls[0]).toMatchObject({ file: '/node', args: ['/e2e/gh.mjs', '--version'] })
    expect(calls[0]!.env).toMatchObject({ A: '1', ELECTRON_RUN_AS_NODE: '1', GH_PROMPT_DISABLED: '1' })
    expect(await script.loginCommand()).toEqual({ file: '/node', args: ['/e2e/gh.mjs', ...GH_LOGIN_ARGS], extraEnv: { ELECTRON_RUN_AS_NODE: '1' } })
  })

  it('installCommand: winget de la máquina o el fijo de pruebas', async () => {
    const win = createGithub({ platform: 'win32', getEnv: () => ({ Path: 'C:\\w' }), exists: () => false })
    // Sin `exists` propio para winget: se busca con `existsOrAlias` y en esa ruta inventada no hay nada.
    expect(await win.installCommand()).toBeNull()
    const fixed = createGithub({ platform: 'linux', wingetPath: '/e2e/fake-winget.mjs', nodePath: '/node', exists: (p) => p === '/e2e/fake-winget.mjs' })
    expect(await fixed.installCommand()).toEqual({
      file: '/node',
      args: ['/e2e/fake-winget.mjs', ...WINGET_INSTALL_ARGS],
      extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
    })
    const gone = createGithub({ platform: 'win32', wingetPath: '/no/winget.mjs', exists: () => false })
    expect(await gone.installCommand()).toBeNull()
  })
})

describe('con la gh falsa de verdad', () => {
  const dir = resolve(__dirname, '../../../e2e/fixtures/fake-gh')
  const fakeGh = join(dir, 'fake-gh.mjs')
  const fakeWinget = join(dir, 'fake-winget.mjs')
  const tmps: string[] = []
  afterEach(() => {
    for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const tempDir = (): string => {
    const d = realpathSync.native(mkdtempSync(join(tmpdir(), 'orq-fake-gh-')))
    tmps.push(d)
    return d
  }
  const writeState = (state: unknown): string => {
    const f = join(tempDir(), 'state.json')
    writeFileSync(f, JSON.stringify(state))
    return f
  }
  const client = (stateFile?: string, extra: Partial<Parameters<typeof createGithub>[0]> = {}) =>
    createGithub({
      cliPath: fakeGh,
      getEnv: () => ({ ...process.env, ...(stateFile ? { ORQUESTA_FAKE_GH_STATE: stateFile } : {}) }),
      ...extra
    })

  it('por defecto: con sesión de fake-user', async () => {
    expect(await client().status()).toEqual({
      installed: true,
      version: '2.106.1-fake',
      loggedIn: true,
      login: 'fake-user',
      source: 'keyring',
      host: 'github.com'
    })
  })

  it('sin sesión, rechazada, sin red y renovación rechazada', async () => {
    expect(await client(writeState({ login: null })).status()).toMatchObject({ installed: true, loggedIn: false, problem: 'not-logged-in' })
    expect(await client(writeState({ login: 'octo-luis', check: 'invalid' })).status()).toMatchObject({
      loggedIn: false,
      login: 'octo-luis',
      problem: 'session-invalid'
    })
    expect(await client(writeState({ login: 'octo-luis', check: 'offline' })).status()).toMatchObject({
      loggedIn: true,
      login: 'octo-luis',
      problem: 'unverified'
    })
    expect(await client(writeState({ login: 'octo-luis', check: 'timeout' })).status()).toMatchObject({ loggedIn: true, problem: 'unverified' })
    expect(await client(writeState({ login: 'octo-luis', check: 'refresh-expired' })).status()).toMatchObject({
      loggedIn: false,
      problem: 'session-invalid'
    })
  })

  it('versión antigua sin --json: por el texto', async () => {
    const f = writeState({ version: '2.45.0', login: 'octo-luis', legacy: true })
    expect(await client(f).status()).toEqual({
      installed: true,
      version: '2.45.0',
      loggedIn: true,
      login: 'octo-luis',
      source: 'keyring',
      host: 'github.com'
    })
    expect(await client(writeState({ legacy: true, login: 'octo-luis', check: 'offline' })).status()).toMatchObject({
      loggedIn: true,
      problem: 'unverified'
    })
    expect(await client(writeState({ legacy: true })).status()).toMatchObject({ loggedIn: false, problem: 'not-logged-in' })
  })

  it('auth status colgado: se corta a tiempo y queda la cuenta guardada', async () => {
    const started = Date.now()
    const status = await client(writeState({ login: 'octo-luis', check: 'hang' }), { authTimeoutMs: 1500 }).status()
    expect(status).toMatchObject({ loggedIn: true, login: 'octo-luis', problem: 'unverified' })
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('el estado puede pedir que falle', async () => {
    expect(await client(writeState({ fail: 'gh roto' })).status()).toMatchObject({ installed: true, problem: 'error', message: 'GitHub CLI falló: gh roto' })
  })

  it('«Iniciar sesión»: código y página, Enter, y queda la sesión', async () => {
    const f = writeState({ login: null, device: { code: 'WXYZ-0042', loginAs: 'octo-luis' } })
    const gh = client(f)
    expect(await gh.status()).toMatchObject({ loggedIn: false })
    const cmd = (await gh.loginCommand())!
    const child = spawn(cmd.file, cmd.args, {
      env: { ...ghTerminalEnv(process.env), ...cmd.extraEnv, ORQUESTA_FAKE_GH_STATE: f },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    const watcher = createDeviceLoginWatcher()
    const found = new Promise<void>((done) => {
      const onData = (chunk: Buffer): void => {
        const update = watcher.push(chunk.toString('utf8'))
        if (update?.code && update.url) done()
      }
      child.stdout.on('data', onData)
      child.stderr.on('data', onData)
    })
    await found
    expect(watcher.current()).toEqual({ code: 'WXYZ-0042', url: 'https://github.com/login/device' })
    child.stdin.write('\n')
    const code = await new Promise<number | null>((done) => child.once('exit', done))
    expect(code).toBe(0)
    const saved = JSON.parse(readFileSync(f, 'utf8')) as { login: string; loginArgs: string[]; loginCount: number }
    expect(saved).toMatchObject({ login: 'octo-luis', loginArgs: [...GH_LOGIN_ARGS], loginCount: 1 })
    expect(await gh.status()).toMatchObject({ loggedIn: true, login: 'octo-luis' })
  })

  it('«Iniciar sesión» con el `GH_BROWSER` de Orquesta: tras Enter se ejecuta (sin abrir nada) y sale con 0', async () => {
    const f = writeState({ login: null })
    const cmd = (await client(f).loginCommand())!
    // En los tests, el «ejecutable del anfitrión» es este Node.
    const node = process.execPath
    const child = spawn(cmd.file, cmd.args, {
      env: { ...ghTerminalEnv(process.env), ...cmd.extraEnv, ...ghNoBrowserEnv(node, false), ORQUESTA_FAKE_GH_STATE: f },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    let err = ''
    child.stderr.on('data', (c: Buffer) => (err += c.toString('utf8')))
    child.stdin.write('\n')
    const code = await new Promise<number | null>((done) => child.once('exit', done))
    expect(code).toBe(0)
    expect(err).not.toMatch(/Failed opening a web browser/)
    const saved = JSON.parse(readFileSync(f, 'utf8')) as { browser: unknown; loginTelemetry: unknown }
    expect(saved.browser).toEqual({ launcher: `${shlexQuote(node)} -e 0`, status: 0 })
    expect(saved.loginTelemetry).toBe('0')
  })

  it('«Instalar» con el winget falso: de no instalada a instalada', async () => {
    const target = join(tempDir(), 'bin', 'gh.mjs')
    const gh = createGithub({ cliPath: target, wingetPath: fakeWinget, getEnv: () => ({ ...process.env }) })
    expect(await gh.status()).toMatchObject({ installed: false, problem: 'not-installed' })
    const cmd = (await gh.installCommand())!
    expect(cmd.args.slice(1)).toEqual([...WINGET_INSTALL_ARGS])
    const output = await new Promise<{ code: number | null; out: string }>((done) => {
      const child = spawn(cmd.file, cmd.args, {
        env: { ...process.env, ...cmd.extraEnv, ORQUESTA_FAKE_GH_INSTALL_TO: target },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
      let out = ''
      child.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')))
      child.once('exit', (code) => done({ code, out }))
    })
    expect(output.code).toBe(0)
    expect(output.out).toContain('Instalado correctamente')
    expect(await gh.status()).toMatchObject({ installed: true, loggedIn: true, login: 'fake-user' })
  })

  it('el winget falso solo instala GitHub.cli', async () => {
    const target = join(tempDir(), 'gh.mjs')
    mkdirSync(join(target, '..'), { recursive: true })
    const code = await new Promise<number | null>((done) => {
      const child = spawn(process.execPath, [fakeWinget, 'install', '--id', 'Otro.Paquete'], {
        env: { ...process.env, ORQUESTA_FAKE_GH_INSTALL_TO: target },
        stdio: 'ignore',
        windowsHide: true
      })
      child.once('exit', done)
    })
    expect(code).toBe(1)
    await expect(createGithub({ cliPath: target }).findCli()).resolves.toBeNull()
  })
})
