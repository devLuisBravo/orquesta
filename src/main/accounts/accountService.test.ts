import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_ACCOUNT_WITH_SESSION_MESSAGE } from '@shared/accounts'
import type { AccountDeviceEvent } from '@shared/providers'
import type { AccountsState, AgentRecord, ClaudeAuthStatus, SetupTaskInfo, Space } from '@shared/types'
import type { Env } from '../env/shellEnv'
import { buildSpawnCommand } from '../agents/buildArgs'
import { LOGIN_ARGS } from '../procs/setupTasks'
import type { SetupRunOptions } from '../procs/setupTasks'
import { createClaudeAdapter } from '../providers/claude/claudeAdapter'
import { createGrokAdapter } from '../providers/grok/grokAdapter'
import { createProviderRegistry } from '../providers/registry'
import { AppStore } from '../store/appStore'
import {
  ACCOUNT_NOT_FOUND_MESSAGE,
  AccountService,
  AGENT_ACCOUNT_MISSING_MESSAGE,
  PRIMARY_NOT_REMOVABLE_MESSAGE
} from './accountService'
import type { AccountServiceDeps } from './accountService'

const IDS = ['a1111111-2222-4333-8444-555555555555', 'b1111111-2222-4333-8444-555555555555', 'c1111111-2222-4333-8444-555555555555']
const SPACE: Space = { id: 'f1111111-2222-4333-8444-555555555555', path: '/dev', name: 'dev', addedAt: '2026-12-03T10:00:00.000Z' }

let tmp = ''
let userData = ''
let inherited = ''

beforeEach(async () => {
  tmp = await fs.mkdtemp(join(tmpdir(), 'orquesta-accounts-'))
  userData = join(tmp, 'userdata')
  inherited = join(tmp, 'home', '.claude')
  await fs.mkdir(userData, { recursive: true })
})

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

const LOGGED_IN = (email: string): ClaudeAuthStatus => ({ loggedIn: true, method: 'claude.ai', email, plan: 'max', orgName: null })
const LOGGED_OUT: ClaudeAuthStatus = { loggedIn: false, method: null, email: null, plan: null, orgName: null }

function agent(id: string, extra: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id,
    title: 'x',
    projectPath: '/dev/a',
    kind: 'claude',
    agentName: null,
    worktree: null,
    branch: null,
    model: null,
    effort: null,
    permissionMode: null,
    createdAt: '2026-12-03T10:00:00.000Z',
    lastStatus: 'closed',
    ...extra
  }
}

async function setup(
  opts: {
    /** Sesión según la carpeta (`CLAUDE_CONFIG_DIR` o la heredada). */
    auth?: (configDir: string | undefined) => ClaudeAuthStatus
    claudePath?: string | null
    version?: string | null
    platform?: NodeJS.Platform
    baseEnv?: Env
    live?: (string | null)[]
    /** `claude auth logout` falso; omitido = anota la carpeta. */
    logout?: (env: Env) => Promise<void>
    /** Sesión de las cuentas de Grok según su `GROK_HOME` (`grok models`); omitido = con sesión. */
    grokAuth?: (grokHome: string | undefined) => boolean | null
    overrides?: Partial<AccountServiceDeps>
  } = {}
) {
  const store = new AppStore(userData)
  await store.load()
  store.addSpace(SPACE)
  const runs: { accountId: string | undefined; env: Env | undefined; options: SetupRunOptions }[] = []
  const tasks = new Map<string, SetupTaskInfo>()
  const stopped: (string | undefined)[] = []
  const authCalls: (string | undefined)[] = []
  const logouts: (string | undefined)[] = []
  const emitted: AccountsState[] = []
  const loggedIn: string[] = []
  const removed: string[] = []
  const devices: AccountDeviceEvent[] = []
  let n = 0
  const deps: AccountServiceDeps = {
    store,
    userDataDir: userData,
    inheritedConfigDir: inherited,
    platform: opts.platform ?? process.platform,
    getEnv: async () => opts.baseEnv ?? { PATH: '/bin' },
    getCliPath: async () => (opts.claudePath === undefined ? '/bin/claude' : opts.claudePath),
    getCliVersion: async () => opts.version ?? '2.1.337 (Claude Code)',
    providers: createProviderRegistry([
      createClaudeAdapter({
        authStatus: async (_path, env) => {
          authCalls.push(env['CLAUDE_CONFIG_DIR'])
          return (opts.auth ?? (() => LOGGED_IN('yo@example.com')))(env['CLAUDE_CONFIG_DIR'])
        },
        logout: async (_path, env) => {
          if (opts.logout) return opts.logout(env)
          logouts.push(env['CLAUDE_CONFIG_DIR'])
        }
      }),
      // Nunca la `grok` real.
      createGrokAdapter({
        findGrok: async () => null,
        models: async (_path, env) => ({
          loggedIn: (opts.grokAuth ?? (() => true))(env['GROK_HOME']),
          method: 'grok.com',
          defaultModel: 'grok-4.6',
          models: [
            { id: 'grok-4.6', isDefault: true },
            { id: 'grok-4.5', isDefault: false }
          ]
        }),
        logout: async (_path, env) => void logouts.push(env['GROK_HOME'])
      })
    ]),
    setup: {
      run: async (task, _cols, _rows, options = {}) => {
        runs.push({ accountId: options.accountId, env: options.env, options })
        const info: SetupTaskInfo = { id: `task-${runs.length}`, task, status: 'running', exitCode: null }
        if (options.accountId) info.accountId = options.accountId
        tasks.set(options.accountId ?? task, info)
        return { ...info }
      },
      get: (_task, accountId) => {
        const info = tasks.get(accountId ?? 'login')
        return info ? { ...info } : null
      },
      stop: async (_task, accountId) => {
        stopped.push(accountId)
        tasks.delete(accountId ?? 'login')
      }
    },
    liveAgentAccounts: () => opts.live ?? [],
    limits: () => null,
    emitChanged: (state) => emitted.push(state),
    onLoggedIn: (id) => loggedIn.push(id),
    onRemoved: (id) => removed.push(id),
    emitDevice: (event) => devices.push(event),
    newId: () => IDS[n++] as string,
    now: () => new Date('2026-12-04T10:00:00.000Z'),
    ...opts.overrides
  }
  const service = new AccountService(deps)
  return {
    service,
    store,
    runs,
    tasks,
    stopped,
    authCalls,
    logouts,
    emitted,
    loggedIn,
    removed,
    devices,
    primary: store.getPrimaryAccount().id
  }
}

describe('AccountService: alta, nombre y baja', () => {
  it('crear: carpeta propia en <userData>/accounts/<id>, registro y su inicio de sesión con CLAUDE_CONFIG_DIR', async () => {
    const t = await setup()
    const { account, login } = await t.service.create('Trabajo', 100, 30)
    const dir = join(userData, 'accounts', IDS[0] as string)
    expect((await fs.stat(dir)).isDirectory()).toBe(true)
    expect(account).toMatchObject({ id: IDS[0], name: 'Trabajo', provider: 'claude', primary: false, agents: 0 })
    expect(t.store.getAccount(IDS[0] as string)).toMatchObject({ configDir: dir, createdAt: '2026-12-04T10:00:00.000Z' })
    expect(login).toMatchObject({ task: 'login', status: 'running', accountId: IDS[0] })
    expect(t.runs[0]?.env?.['CLAUDE_CONFIG_DIR']).toBe(dir)
    // El estado nunca lleva rutas.
    expect(JSON.stringify(t.emitted.at(-1))).not.toContain(userData.replace(/\\/g, '\\\\'))
    expect(t.emitted.at(-1)?.accounts.map((a) => a.name)).toEqual(['Principal', 'Trabajo'])
  })

  it('crear e iniciar sesión pasan por el adaptador del proveedor (por defecto, Claude)', async () => {
    const asked: string[] = []
    const getCliPath = async (provider: string) => {
      asked.push(provider)
      return '/bin/claude'
    }
    const t = await setup({ overrides: { getCliPath } })
    await t.service.create('Trabajo', 80, 24, 'claude')
    expect(t.store.getAccount(IDS[0] as string)?.provider).toBe('claude')
    expect(asked).toEqual(['claude', 'claude']) // al crear y al lanzar su inicio de sesión
    // El comando del inicio de sesión es el de siempre: `claude auth login --claudeai`.
    expect(t.runs[0]?.options.command).toEqual(buildSpawnCommand('/bin/claude', LOGIN_ARGS, process.platform))
  })

  it('crear: sin claude, o en macOS con un claude antiguo, no se crea nada', async () => {
    const noClaude = await setup({ claudePath: null })
    await expect(noClaude.service.create('X', 80, 24)).rejects.toThrow('No se encontró el ejecutable de claude')
    expect(noClaude.store.getAccounts()).toHaveLength(1)

    const oldMac = await setup({ platform: 'darwin', version: '2.1.300 (Claude Code)' })
    await expect(oldMac.service.create('X', 80, 24)).rejects.toThrow(/2\.1\.326 o posterior/)
    expect(oldMac.store.getAccounts()).toHaveLength(1)
    // La cuenta 1 sí puede iniciar sesión.
    await expect(oldMac.service.login(oldMac.primary, 80, 24)).resolves.toMatchObject({ accountId: oldMac.primary })
    oldMac.service.start()
    oldMac.service.stop()
    await vi.waitFor(() => expect(oldMac.service.state().versionWarning).toMatch(/2\.1\.300/))
  })

  it('renombrar', async () => {
    const t = await setup()
    expect(t.service.rename(t.primary, 'Personal').accounts[0]?.name).toBe('Personal')
    expect(() => t.service.rename(IDS[2] as string, 'x')).toThrow(ACCOUNT_NOT_FOUND_MESSAGE)
  })

  it('quitar: nunca la 1', async () => {
    const t = await setup()
    await expect(t.service.remove(t.primary)).rejects.toThrow(PRIMARY_NOT_REMOVABLE_MESSAGE)
  })

  it('quitar: no si la usa un agente vivo o guardado (también archivado)', async () => {
    const t = await setup({ live: [] })
    await t.service.create('Trabajo', 80, 24)
    const id = IDS[0] as string
    t.store.upsertAgent(agent('d1111111-2222-4333-8444-555555555555', { accountId: id, archivedAt: '2026-12-04T10:00:00.000Z' }))
    await expect(t.service.remove(id)).rejects.toThrow('Hay 1 agente guardado (dormidos o archivados) con esta cuenta.')
    t.store.removeAgent('d1111111-2222-4333-8444-555555555555')

    const live = await setup({ live: [IDS[0] as string] })
    await live.service.create('Trabajo', 80, 24)
    await expect(live.service.remove(IDS[0] as string)).rejects.toThrow('Hay agentes en marcha con esta cuenta.')
    expect(await fs.stat(join(userData, 'accounts', IDS[0] as string)).then(() => true)).toBe(true)
  })

  it('quitar: para su inicio de sesión, cierra su sesión con su carpeta, borra la carpeta y suelta todo', async () => {
    const t = await setup()
    await t.service.create('Trabajo', 80, 24)
    const id = IDS[0] as string
    const dir = join(userData, 'accounts', id)
    await fs.writeFile(join(dir, '.claude.json'), '{}')
    t.service.setDefault(id)
    t.service.setSpace(SPACE.id, id)
    const state = await t.service.remove(id)
    expect(t.stopped).toEqual([id])
    expect(t.logouts).toEqual([dir])
    await expect(fs.stat(dir)).rejects.toThrow()
    expect(state.accounts.map((a) => a.id)).toEqual([t.primary])
    expect(state.defaultAccountId).toBe(t.primary)
    expect(state.spaceAccounts).toEqual({})
    expect(t.removed).toEqual([id])
  })

  it('quitar: si el logout falla, sigue y borra la carpeta igualmente', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const t = await setup({
      logout: async () => {
        throw new Error('timeout')
      }
    })
    await t.service.create('Trabajo', 80, 24)
    await t.service.remove(IDS[0] as string)
    await expect(fs.stat(join(userData, 'accounts', IDS[0] as string))).rejects.toThrow()
    warn.mockRestore()
  })

  it('quitar: la carpeta solo se borra si su ruta real está dentro de <userData>/accounts/', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const t = await setup()
    await fs.mkdir(join(userData, 'accounts'), { recursive: true })
    // Una cuenta (orquesta.json editado a mano) que apunta fuera.
    const outside = join(tmp, 'fuera')
    await fs.mkdir(outside)
    await fs.writeFile(join(outside, 'importante.txt'), 'no tocar')
    t.store.addAccount({ id: IDS[1] as string, name: 'Rara', provider: 'claude', configDir: outside, createdAt: 'x' })
    await t.service.remove(IDS[1] as string)
    expect(await fs.readFile(join(outside, 'importante.txt'), 'utf8')).toBe('no tocar')
    expect(t.store.getAccount(IDS[1] as string)).toBeUndefined()

    // Un enlace dentro de accounts/ que apunta fuera: tampoco (cuenta la ruta real).
    const link = join(userData, 'accounts', IDS[2] as string)
    let linked = true
    try {
      await fs.symlink(outside, link, 'junction')
    } catch {
      linked = false // sin permiso para crear enlaces en esta máquina
    }
    if (linked) {
      t.store.addAccount({ id: IDS[2] as string, name: 'Enlace', provider: 'claude', configDir: link, createdAt: 'x' })
      await t.service.remove(IDS[2] as string)
      expect(await fs.readFile(join(outside, 'importante.txt'), 'utf8')).toBe('no tocar')
    }
    warn.mockRestore()
  })
})

describe('AccountService: sesión, entorno y cascada', () => {
  it('estado de sesión por cuenta, con el entorno de cada una; solo las que tienen sesión se sondean', async () => {
    const t = await setup({ auth: (dir) => (dir ? LOGGED_OUT : LOGGED_IN('yo@example.com')) })
    await t.service.create('Trabajo', 80, 24)
    await t.service.refreshAll()
    const dir = join(userData, 'accounts', IDS[0] as string)
    expect(t.authCalls.sort()).toEqual([dir, undefined].sort())
    const state = t.service.state()
    expect(state.accounts.map((a) => [a.name, a.auth?.loggedIn, a.primary])).toEqual([
      ['Principal', true, true],
      ['Trabajo', false, false]
    ])
    expect(t.service.loggedInIds()).toEqual([t.primary])
    expect(t.loggedIn).toEqual([t.primary])
  })

  it('al terminar el inicio de sesión se vuelve a comprobar esa cuenta', async () => {
    let logged = false
    const t = await setup({ auth: (dir) => (dir && !logged ? LOGGED_OUT : LOGGED_IN('b@example.com')) })
    await t.service.create('Trabajo', 80, 24)
    await t.service.refreshAll()
    expect(t.service.loggedInIds()).toEqual([t.primary])
    logged = true
    t.runs[0]?.options.onExit?.(0)
    await vi.waitFor(() => expect(t.service.loggedInIds()).toEqual([t.primary, IDS[0]]))
    expect(t.loggedIn).toContain(IDS[0])
  })

  it('cerrar sesión: claude auth logout con la carpeta de la cuenta y nueva comprobación', async () => {
    let out = false
    const t = await setup({ auth: () => (out ? LOGGED_OUT : LOGGED_IN('a@example.com')) })
    await t.service.refreshAll()
    out = true
    const state = await t.service.logout(t.primary)
    expect(t.logouts).toEqual([undefined]) // la 1: el entorno heredado, sin CLAUDE_CONFIG_DIR añadido
    expect(state.accounts[0]?.auth?.loggedIn).toBe(false)
  })

  it('entorno: la 1 tal cual (con su CLAUDE_CONFIG_DIR heredado); las demás con la suya', async () => {
    const t = await setup({ baseEnv: { PATH: '/bin', CLAUDE_CONFIG_DIR: inherited } })
    await t.service.create('Trabajo', 80, 24)
    expect(await t.service.envFor(t.primary)).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: inherited })
    expect((await t.service.envFor(IDS[0] as string))['CLAUDE_CONFIG_DIR']).toBe(join(userData, 'accounts', IDS[0] as string))
    await expect(t.service.envFor(IDS[2] as string)).rejects.toThrow(ACCOUNT_NOT_FOUND_MESSAGE)
  })

  it('carpetas: projects por cuenta (la 1, la heredada); cuenta desconocida → null', async () => {
    const t = await setup()
    await t.service.create('Trabajo', 80, 24)
    expect(t.service.projectsDirOf(null)).toBe(join(inherited, 'projects'))
    expect(t.service.projectsDirOf(t.primary)).toBe(join(inherited, 'projects'))
    expect(t.service.projectsDirOf(IDS[0])).toBe(join(userData, 'accounts', IDS[0] as string, 'projects'))
    expect(t.service.projectsDirOf(IDS[2])).toBeNull()
  })

  it('carpetas prohibidas para la configuración de los repos: la heredada, la de cada cuenta y la raíz (dinámico)', async () => {
    const t = await setup()
    expect(t.service.configDirs().sort()).toEqual([inherited, join(userData, 'accounts')].sort())
    await t.service.create('Trabajo', 80, 24)
    expect(t.service.configDirs()).toContain(join(userData, 'accounts', IDS[0] as string))
  })

  it('reanudar: la cuenta del registro; sin accountId, la 1; si ya no existe, error', async () => {
    const t = await setup()
    await t.service.create('Trabajo', 80, 24)
    expect((await t.service.agentAccount({})).accountId).toBe(t.primary)
    const mine = await t.service.agentAccount({ accountId: IDS[0] as string })
    expect(mine.env['CLAUDE_CONFIG_DIR']).toBe(join(userData, 'accounts', IDS[0] as string))
    await expect(t.service.agentAccount({ accountId: IDS[2] as string })).rejects.toThrow(AGENT_ACCOUNT_MISSING_MESSAGE)
  })

  it('lanzar: espera a comprobar las sesiones y aplica la cascada repo > space > global', async () => {
    const t = await setup({ auth: () => LOGGED_IN('x@example.com') })
    await t.service.create('A', 80, 24)
    await t.service.create('B', 80, 24)
    const [a, b] = IDS as [string, string]
    // Sin comprobar aún: la cascada espera a `claude auth status` de todas.
    expect(await t.service.resolveForLaunch({ repo: '/dev/a', spaceId: SPACE.id })).toEqual({ accountId: t.primary, source: 'global' })
    t.service.setSpace(SPACE.id, a)
    expect(await t.service.resolveForLaunch({ repo: '/dev/a', spaceId: SPACE.id })).toEqual({ accountId: a, source: 'space' })
    t.service.setRepo('/dev/a', b)
    expect(await t.service.resolveForLaunch({ repo: '/dev/a', spaceId: SPACE.id })).toEqual({ accountId: b, source: 'repo' })
    expect(await t.service.resolveForLaunch({ chosen: t.primary, repo: '/dev/a', spaceId: SPACE.id })).toEqual({
      accountId: t.primary,
      source: 'chosen'
    })
    // Otro repo: solo el space.
    expect((await t.service.resolveForLaunch({ repo: '/dev/b', spaceId: SPACE.id })).accountId).toBe(a)
    await expect(t.service.resolveForLaunch({ chosen: IDS[2] as string, repo: '/dev/a', spaceId: null })).rejects.toThrow(
      ACCOUNT_NOT_FOUND_MESSAGE
    )
  })

  it('lanzar: ninguna cuenta con sesión → error claro en español', async () => {
    const t = await setup({ auth: () => LOGGED_OUT })
    await expect(t.service.resolveForLaunch({ repo: '/dev/a', spaceId: null })).rejects.toThrow(NO_ACCOUNT_WITH_SESSION_MESSAGE)
  })

  it('estado: variables que mandan sobre la sesión (solo nombres) y número de agentes por cuenta', async () => {
    const t = await setup({ baseEnv: { PATH: '/bin', ANTHROPIC_API_KEY: 'sk-secreta' } })
    await t.service.refreshEnvironment()
    t.store.upsertAgent(agent('d1111111-2222-4333-8444-555555555555')) // sin accountId: la 1
    const state = t.service.state()
    expect(state.authOverrides).toEqual(['ANTHROPIC_API_KEY'])
    expect(JSON.stringify(state)).not.toContain('sk-secreta')
    expect(state.accounts[0]?.agents).toBe(1)
  })
})

describe('AccountService: cuentas de Grok', () => {
  it('crear: su propio GROK_HOME y `grok login --device-auth`; la página y el código llegan al visor', async () => {
    const t = await setup({ overrides: { getCliPath: async (provider) => (provider === 'grok' ? '/bin/grok' : '/bin/claude') } })
    const { account, login } = await t.service.create('Grok', 100, 30, 'grok')
    const dir = join(userData, 'accounts', IDS[0] as string)
    expect(account).toMatchObject({ provider: 'grok', primary: false, device: null })
    expect(login).toMatchObject({ task: 'login', accountId: IDS[0] })
    const run = t.runs[0]
    expect(run?.env?.['GROK_HOME']).toBe(dir)
    expect(run?.env?.['DISABLE_TELEMETRY']).toBe('1')
    expect(run?.env?.['CLAUDE_CONFIG_DIR']).toBeUndefined()
    expect(run?.options.command).toEqual(buildSpawnCommand('/bin/grok', ['login', '--device-auth'], process.platform))

    run?.options.onData?.('Open https://accounts.x.ai/oauth2/device?user_code=ABCD-1234 to sign in\n')
    expect(t.devices).toEqual([
      {
        taskId: login.id,
        accountId: IDS[0],
        provider: 'grok',
        url: 'https://accounts.x.ai/oauth2/device?user_code=ABCD-1234',
        code: 'ABCD-1234'
      }
    ])
    expect(t.service.state().accounts.find((a) => a.id === IDS[0])?.device).toEqual({
      url: 'https://accounts.x.ai/oauth2/device?user_code=ABCD-1234',
      code: 'ABCD-1234'
    })
    // Al terminar, el código ya no vale.
    run?.options.onExit?.(0)
    expect(t.service.state().accounts.find((a) => a.id === IDS[0])?.device).toBeNull()
    // Las de Claude no llevan `device`.
    expect(t.service.state().accounts[0]).not.toHaveProperty('device')
  })

  it('crear sin grok: error con el nombre de su CLI', async () => {
    const t = await setup({ overrides: { getCliPath: async (provider) => (provider === 'grok' ? null : '/bin/claude') } })
    await expect(t.service.create('Grok', 80, 24, 'grok')).rejects.toThrow('No se encontró el ejecutable de grok')
    expect(t.store.getAccounts()).toHaveLength(1)
  })

  it('lanzar: la cascada solo entre las cuentas del proveedor; una elegida de otro proveedor es un error', async () => {
    const t = await setup({ overrides: { getCliPath: async (provider) => `/bin/${provider}` } })
    await t.service.create('Grok', 80, 24, 'grok')
    const grokId = IDS[0] as string
    // La global es la de Grok: un agente pedido de Claude no la usa nunca; sin proveedor, la cascada la elige.
    t.service.setDefault(grokId)
    expect((await t.service.resolveForLaunch({ repo: '/dev/a', spaceId: null, provider: 'claude' })).accountId).toBe(t.primary)
    expect((await t.service.resolveForLaunch({ repo: '/dev/a', spaceId: null })).accountId).toBe(grokId)
    expect((await t.service.resolveForLaunch({ repo: '/dev/a', spaceId: null, provider: 'grok' })).accountId).toBe(grokId)
    expect((await t.service.resolveForLaunch({ chosen: grokId, repo: '/dev/a', spaceId: null })).accountId).toBe(grokId)
    await expect(
      t.service.resolveForLaunch({ chosen: grokId, repo: '/dev/a', spaceId: null, provider: 'claude' })
    ).rejects.toThrow('otro proveedor')
    await expect(
      t.service.resolveForLaunch({ chosen: t.primary, repo: '/dev/a', spaceId: null, provider: 'grok' })
    ).rejects.toThrow('otro proveedor')
    expect(t.service.loggedInIds('claude')).toEqual([t.primary])
    expect(t.service.loggedInIds('grok')).toEqual([grokId])
  })

  it('lanzar Grok sin ninguna cuenta de Grok con sesión: mensaje de Grok', async () => {
    const t = await setup({ grokAuth: () => false, overrides: { getCliPath: async (provider) => `/bin/${provider}` } })
    await t.service.create('Grok', 80, 24, 'grok')
    await expect(t.service.resolveForLaunch({ repo: '/dev/a', spaceId: null, provider: 'grok' })).rejects.toThrow(
      'Ninguna cuenta de Grok tiene la sesión iniciada'
    )
  })

  it('modelos: de la cuenta indicada o la primera de Grok; Claude no tiene lista; otra cuenta, error', async () => {
    const t = await setup({ overrides: { getCliPath: async (provider) => `/bin/${provider}` } })
    expect(await t.service.models('grok', null)).toMatchObject({ provider: 'grok', models: [], error: 'No hay ninguna cuenta de Grok.' })
    await t.service.create('Grok', 80, 24, 'grok')
    const result = await t.service.models('grok', null)
    expect(result).toEqual({
      provider: 'grok',
      models: [
        { id: 'grok-4.6', isDefault: true },
        { id: 'grok-4.5', isDefault: false }
      ],
      defaultModel: 'grok-4.6',
      loggedIn: true,
      error: null
    })
    expect(await t.service.models('grok', IDS[0] as string)).toEqual(result)
    expect((await t.service.models('claude', null)).error).toContain('no tiene lista')
    await expect(t.service.models('grok', t.primary)).rejects.toThrow('otro proveedor')
  })

  it('preparar el lanzamiento deja los hooks de Orquesta en su GROK_HOME (las de Claude, nada)', async () => {
    const t = await setup({ overrides: { getCliPath: async (provider) => `/bin/${provider}` } })
    await t.service.create('Grok', 80, 24, 'grok')
    await t.service.prepareLaunch(IDS[0] as string, null)
    const hooks = await fs.readFile(join(userData, 'accounts', IDS[0] as string, 'hooks', 'orquesta.json'), 'utf8')
    expect(hooks).toContain('${ORQUESTA_TOKEN}')
    await t.service.prepareLaunch(t.primary, null)
    await expect(fs.stat(join(inherited, 'hooks'))).rejects.toThrow()
  })
})
