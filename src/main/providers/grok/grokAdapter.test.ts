import { mkdtempSync, promises as fs, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProviderLaunchFiles } from '../types'
import {
  createGrokAdapter,
  GROK_TELEMETRY_ENV,
  grokAccountEnv,
  NO_GROK_HOME_MESSAGE,
  NO_GROK_MESSAGE,
  prepareGrokAccount,
  statusLineCommandFor,
  statusLineWrapper,
  writeGrokSessionFiles
} from './grokAdapter'

const AGENT = 'aaaaaaaa-2222-4333-8444-555555555555'
const HOME = '/data/accounts/g1'
const NO_FILES: ProviderLaunchFiles = { settingsPath: null, mcpConfigPath: null, addDir: null, instructionsPath: null }
const SESSION = { token: 'tok', port: 4321 }

function launch(extra: Record<string, unknown> = {}) {
  return createGrokAdapter().buildLaunch({
    sessionId: AGENT,
    title: 'Agente',
    env: grokAccountEnv({ PATH: '/bin', ORQUESTA_TOKEN: 'de-otra', ELECTRON_RUN_AS_NODE: '1' }, HOME, 'linux'),
    session: SESSION,
    agentId: AGENT,
    files: NO_FILES,
    ...extra
  })
}

describe('grok: entorno de una cuenta', () => {
  it('GROK_HOME = su carpeta y la telemetría apagada; sustituye lo heredado', () => {
    const env = grokAccountEnv({ PATH: '/bin', grok_home: '/home/yo/.grok', DISABLE_TELEMETRY: '0' }, 'C:\\data\\g', 'win32')
    expect(env).toEqual({
      PATH: '/bin',
      ...GROK_TELEMETRY_ENV,
      GROK_HOME: 'C:\\data\\g'
    })
    expect(env['DISABLE_ERROR_REPORTING']).toBe('1')
    expect(env['GROK_TELEMETRY_TRACE_UPLOAD']).toBe('false')
  })

  it('sin carpeta (no hay cuenta heredada): nunca el ~/.grok real', () => {
    expect(() => grokAccountEnv({ PATH: '/bin' }, null, 'linux')).toThrow(NO_GROK_HOME_MESSAGE)
    expect(() => createGrokAdapter().accountEnv({}, null, 'linux')).toThrow(NO_GROK_HOME_MESSAGE)
  })
})

describe('grok: argv de lanzar y reanudar', () => {
  it('lanzar: -s con el id del agente y nada más si no se pide; nunca --trust', () => {
    const { args, env } = launch()
    expect(args).toEqual(['-s', AGENT])
    expect(args).not.toContain('--trust')
    // Entorno: el de la cuenta filtrado y lo de Orquesta (token, puerto y agente) al final.
    expect(env['GROK_HOME']).toBe(HOME)
    expect(env['ORQUESTA_TOKEN']).toBe('tok')
    expect(env['ORQUESTA_PORT']).toBe('4321')
    expect(env['ORQUESTA_AGENT_ID']).toBe(AGENT)
    expect(env['ELECTRON_RUN_AS_NODE']).toBeUndefined()
    expect(env['DISABLE_TELEMETRY']).toBe('1')
    expect(env['CLAUDE_CODE_DISABLE_AGENT_VIEW']).toBeUndefined()
  })

  it('lanzar con todo: -m, --effort, --permission-mode y --rules con el texto', () => {
    const { args } = launch({
      model: 'grok-4.6',
      effort: 'minimal',
      permissionMode: 'bypassPermissions',
      instructions: 'Eres el orquestador.\n\nResumen: …'
    })
    expect(args).toEqual([
      '-s',
      AGENT,
      '-m',
      'grok-4.6',
      '--effort',
      'minimal',
      '--permission-mode',
      'bypassPermissions',
      '--rules',
      'Eres el orquestador.\n\nResumen: …'
    ])
  })

  it('lo que no es de Grok no se pasa (acceptEdits, un esfuerzo raro, instrucciones vacías)', () => {
    const { args } = launch({ permissionMode: 'acceptEdits', instructions: '   ' })
    expect(args).toEqual(['-s', AGENT])
  })

  it('con el MCP de Orquesta: --allow para sus herramientas, al lanzar y al reanudar', () => {
    expect(launch({ mcp: true }).args).toEqual(['-s', AGENT, '--allow', 'MCPTool(orquesta__*)'])
    const { args } = createGrokAdapter().buildResume({
      sessionId: AGENT,
      env: grokAccountEnv({ PATH: '/bin' }, HOME, 'linux'),
      session: SESSION,
      agentId: AGENT,
      files: NO_FILES,
      mcp: true
    })
    expect(args).toEqual(['-r', AGENT, '--allow', 'MCPTool(orquesta__*)'])
  })

  it('sin servidor de hooks: sin token ni puerto', () => {
    const { env } = launch({ session: null })
    expect(env['ORQUESTA_TOKEN']).toBeUndefined()
    expect(env['ORQUESTA_PORT']).toBeUndefined()
  })

  it('reanudar: -r con la sesión, sin -m, con el modo de permisos, el esfuerzo y las instrucciones', () => {
    const { args, env } = createGrokAdapter().buildResume({
      sessionId: AGENT,
      env: grokAccountEnv({ PATH: '/bin' }, HOME, 'linux'),
      session: SESSION,
      agentId: AGENT,
      files: NO_FILES,
      permissionMode: 'default',
      effort: 'high',
      instructions: 'Resumen: …'
    })
    expect(args).toEqual(['-r', AGENT, '--effort', 'high', '--permission-mode', 'default', '--rules', 'Resumen: …'])
    expect(env['ORQUESTA_AGENT_ID']).toBe(AGENT)
  })

  it('worktree: -w con su nombre y --worktree-ref con la ref; al reanudar, en su carpeta y sin -w', () => {
    expect(launch({ worktreeSlug: 'arreglo', worktreeRef: 'origin/main' }).args).toEqual([
      '-s',
      AGENT,
      '-w',
      'arreglo',
      '--worktree-ref',
      'origin/main'
    ])
    expect(launch({ worktreeSlug: 'arreglo', worktreeRef: null }).args).toEqual(['-s', AGENT, '-w', 'arreglo'])
    expect(launch().cwd).toBeUndefined()
    const resumed = createGrokAdapter().buildResume({
      sessionId: AGENT,
      worktreeSlug: 'arreglo',
      worktreePath: '/data/accounts/g1/worktrees/dev-app/arreglo',
      env: grokAccountEnv({ PATH: '/bin' }, HOME, 'linux'),
      session: SESSION,
      agentId: AGENT,
      files: NO_FILES
    })
    expect(resumed.args).toEqual(['-r', AGENT])
    expect(resumed.cwd).toBe('/data/accounts/g1/worktrees/dev-app/arreglo')
  })

  it('worktree: la carpeta es la del GROK_HOME de la cuenta; olvidar es `grok worktree rm` con su entorno', async () => {
    const seen: [string, string, string][] = []
    const adapter = createGrokAdapter({
      forgetWorktree: async (grokPath, env, path) => {
        seen.push([grokPath, env['GROK_HOME'] ?? '', path])
        return true
      }
    })
    const env = grokAccountEnv({ PATH: '/bin' }, HOME, 'linux')
    expect(adapter.worktrees?.root(env)).toBe(join(HOME, 'worktrees'))
    expect(adapter.worktrees?.root({ PATH: '/bin' })).toBeNull()
    await adapter.worktrees?.forget('/bin/grok', env, '/w')
    expect(seen).toEqual([['/bin/grok', HOME, '/w']])
  })
})

describe('grok: cuentas (sesión, modelos, login y logout)', () => {
  const models = async () => ({
    loggedIn: true,
    method: 'grok.com',
    defaultModel: 'grok-4.6',
    models: [{ id: 'grok-4.6', isDefault: true }]
  })

  it('authStatus sale de `grok models` (sin abrir credenciales); sin CLI o si falla, null', async () => {
    const envs: Record<string, string>[] = []
    const adapter = createGrokAdapter({
      models: async (_path, env) => {
        envs.push(env)
        return models()
      }
    })
    expect(await adapter.authStatus('/bin/grok', { GROK_HOME: HOME, ORQUESTA_TOKEN: 'x' })).toEqual({ loggedIn: true, method: 'grok.com' })
    expect(envs[0]?.['GROK_HOME']).toBe(HOME)
    expect(envs[0]?.['ORQUESTA_TOKEN']).toBeUndefined()
    expect(await adapter.authStatus(null, {})).toEqual({ loggedIn: null })
    const failing = createGrokAdapter({
      models: async () => {
        throw new Error('timeout')
      }
    })
    expect(await failing.authStatus('/bin/grok', {})).toEqual({ loggedIn: null })
  })

  it('listModels: la lista, el modelo por defecto y la sesión', async () => {
    const adapter = createGrokAdapter({ models })
    expect(await adapter.listModels?.('/bin/grok', { GROK_HOME: HOME })).toEqual({
      models: [{ id: 'grok-4.6', isDefault: true }],
      defaultModel: 'grok-4.6',
      loggedIn: true
    })
  })

  it('login: `grok login --device-auth`; sin CLI, error claro', () => {
    const adapter = createGrokAdapter()
    expect(adapter.loginCommand('/bin/grok', 'linux')).toEqual({ file: '/bin/grok', args: ['login', '--device-auth'] })
    expect(adapter.loginCommand('C:\\g\\grok.exe', 'win32')).toEqual({ file: 'C:\\g\\grok.exe', args: 'login --device-auth' })
    expect(() => adapter.loginCommand(null, 'linux')).toThrow(NO_GROK_MESSAGE)
    expect(adapter.loginWatcher?.().push('https://accounts.x.ai/oauth2/device?user_code=ABCD-1234 ')).toMatchObject({
      code: 'ABCD-1234'
    })
  })

  it('logout: `grok logout` con el entorno de la cuenta', async () => {
    const seen: Record<string, string>[] = []
    const adapter = createGrokAdapter({ logout: async (_path, env) => void seen.push(env) })
    await adapter.logoutCommand('/bin/grok', { GROK_HOME: HOME })
    expect(seen[0]?.['GROK_HOME']).toBe(HOME)
    await expect(adapter.logoutCommand(null, {})).rejects.toThrow(NO_GROK_MESSAGE)
  })

  it('detect: ruta y versión; sin grok, nulls', async () => {
    const found = createGrokAdapter({ findGrok: async () => '/bin/grok', grokVersion: async () => 'grok 1.0.112 (x)' })
    expect(await found.detect({})).toEqual({ path: '/bin/grok', version: 'grok 1.0.112 (x)' })
    expect(await createGrokAdapter({ findGrok: async () => null }).detect({})).toEqual({ path: null, version: null })
  })
})

describe('grok: archivos de sesión y de la cuenta', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orquesta-grok-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('status line: un .cmd en Windows (con node o con Electron), entre comillas solo con espacios', () => {
    expect(statusLineWrapper('win32', { nodePath: 'C:\\node\\node.exe', electronPath: 'C:\\e.exe' }, 'C:\\d\\statusline.cjs')).toEqual({
      file: 'grok-statusline.cmd',
      content: '@echo off\r\n"C:\\node\\node.exe" "C:\\d\\statusline.cjs"\r\n'
    })
    expect(statusLineWrapper('win32', { nodePath: null, electronPath: 'C:\\e.exe' }, 'C:\\d\\s.cjs').content).toContain(
      'set ELECTRON_RUN_AS_NODE=1'
    )
    expect(statusLineWrapper('linux', { nodePath: '/usr/bin/node', electronPath: '/e' }, '/d/s.cjs').file).toBe('grok-statusline.sh')
    expect(statusLineCommandFor('C:\\Users\\yo\\x.cmd')).toBe('C:\\Users\\yo\\x.cmd')
    expect(statusLineCommandFor('C:\\Users\\Mi Nombre\\x.cmd')).toBe('"C:\\Users\\Mi Nombre\\x.cmd"')
  })

  it('writeGrokSessionFiles: statusline.cjs, su envoltorio y la plantilla de hooks', async () => {
    const files = await writeGrokSessionFiles({
      userDataDir: dir,
      port: 1234,
      nodePath: process.execPath,
      electronPath: process.execPath,
      platform: process.platform
    })
    expect(files.statusLinePath).toBe(join(dir, 'statusline.cjs'))
    expect(files.settingsPath).toBe(join(dir, 'grok-hooks.json'))
    expect(files.statusLineCommand).toContain('grok-statusline')
    expect(await fs.readFile(files.statusLinePath, 'utf8')).toContain('ORQUESTA_PORT')
    expect(JSON.parse(await fs.readFile(files.settingsPath, 'utf8'))).toHaveProperty('hooks.Stop')
  })

  it('prepareGrokAccount: hooks en <GROK_HOME>/hooks/orquesta.json y la status line en su config.toml', async () => {
    const grokHome = join(dir, 'accounts', 'g1')
    await fs.mkdir(grokHome, { recursive: true })
    // Lo que deja Grok en su config.toml se conserva.
    await fs.writeFile(join(grokHome, 'config.toml'), '[models]\ndefault = "grok-4.6"\n', 'utf8')
    const session = { settingsPath: join(dir, 'grok-hooks.json'), statusLinePath: join(dir, 's.cjs'), statusLineCommand: 'C:\\d\\grok-statusline.cmd' }
    await prepareGrokAccount(grokHome, session)
    const hooks = JSON.parse(await fs.readFile(join(grokHome, 'hooks', 'orquesta.json'), 'utf8')) as { hooks: Record<string, unknown> }
    expect(Object.keys(hooks.hooks)).toContain('UserPromptSubmit')
    expect(await fs.readFile(join(grokHome, 'config.toml'), 'utf8')).toBe(
      `[models]\ndefault = "grok-4.6"\n\n[ui.status_line]\ntype = "command"\ncommand = 'C:\\d\\grok-statusline.cmd'\n`
    )
    // Sin servidor de hooks: solo los hooks (la status line no se toca).
    const other = join(dir, 'accounts', 'g2')
    await prepareGrokAccount(other, null)
    expect(await fs.readFile(join(other, 'hooks', 'orquesta.json'), 'utf8')).toContain('ORQUESTA_TOKEN')
    await expect(fs.stat(join(other, 'config.toml'))).rejects.toThrow()
  })

  it('prepareGrokAccount con mcp: pone y quita [mcp_servers.orquesta]; omitido, no lo toca', async () => {
    const grokHome = join(dir, 'accounts', 'g3')
    await fs.mkdir(grokHome, { recursive: true })
    await fs.writeFile(join(grokHome, 'config.toml'), '[models]\ndefault = "grok-4.6"\n', 'utf8')
    await prepareGrokAccount(grokHome, null, { mcp: true })
    const on = await fs.readFile(join(grokHome, 'config.toml'), 'utf8')
    expect(on).toContain('[mcp_servers.orquesta]\nurl = "http://127.0.0.1:${ORQUESTA_MCP_PORT}/mcp"')
    await prepareGrokAccount(grokHome, null)
    expect(await fs.readFile(join(grokHome, 'config.toml'), 'utf8')).toBe(on)
    await prepareGrokAccount(grokHome, null, { mcp: false })
    expect(await fs.readFile(join(grokHome, 'config.toml'), 'utf8')).toBe('[models]\ndefault = "grok-4.6"\n')
  })
})

describe('grok: Assist', () => {
  it('--trust de su carpeta y --deny de lo que nunca puede usar; un agente normal, nunca --trust', () => {
    const assist = launch({ assist: true, mcp: true }).args
    expect(assist).toContain('--trust')
    expect(assist.join(' ')).toContain('--deny Bash')
    expect(assist.join(' ')).toContain('--deny WebFetch')
    expect(launch({ mcp: true }).args).not.toContain('--trust')
  })
})
