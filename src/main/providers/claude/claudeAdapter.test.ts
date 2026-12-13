import { describe, expect, it } from 'vitest'
import { PROVIDER_INFO } from '@shared/providers'
import type { ClaudeAuthStatus } from '@shared/types'
import { buildSpawnCommand } from '../../agents/buildArgs'
import type { Env } from '../../env/shellEnv'
import { LOGIN_ARGS, NO_CLAUDE_FOR_LOGIN, setupCommand } from '../../procs/setupTasks'
import type { ProviderLaunchFiles } from '../types'
import { createClaudeAdapter } from './claudeAdapter'

const NO_FILES: ProviderLaunchFiles = { settingsPath: null, mcpConfigPath: null, addDir: null, instructionsPath: null }
const ALL_FILES: ProviderLaunchFiles = {
  settingsPath: 'C:\\o\\session.json',
  mcpConfigPath: 'C:\\o\\run\\mcp.json',
  addDir: 'C:\\o\\run\\heredado',
  instructionsPath: 'C:\\o\\run\\prompt.md'
}
const SESSION = { token: 't0k3n', port: 4321 }
const AGENT = 'aaaaaaaa-2222-4333-8444-555555555555'
/** Entorno de una cuenta con restos de Electron, de una sesión de Claude Code padre y de otra Orquesta. */
const ACCOUNT_ENV: Env = {
  Path: 'C:\\x',
  CLAUDE_CONFIG_DIR: 'C:\\u\\accounts\\b',
  ELECTRON_RUN_AS_NODE: '1',
  CLAUDECODE: '1',
  CLAUDE_CODE_SESSION_ID: 'padre',
  CLAUDE_CODE_CHILD_X: '1',
  ORQUESTA_TOKEN: 'otra',
  CLAUDE_CODE_DISABLE_AGENT_VIEW: '0',
  ANTHROPIC_MODEL: 'opus'
}

const LOGGED_IN: ClaudeAuthStatus = { loggedIn: true, method: 'claude.ai', email: 'yo@example.com', plan: 'max', orgName: null }

describe('adaptador de Claude: lanzar (mismo argv y entorno que antes de los proveedores)', () => {
  const claude = createClaudeAdapter()

  it('id e información', () => {
    expect(claude.id).toBe('claude')
    expect(claude.info).toBe(PROVIDER_INFO.claude)
  })

  it('mínimo: --session-id y --name; entorno filtrado, colores y la vista de agentes apagada', () => {
    const launch = claude.buildLaunch({ sessionId: AGENT, title: 'Nuevo', files: NO_FILES, env: ACCOUNT_ENV, session: null, agentId: AGENT })
    expect(launch.args).toEqual(['--session-id', AGENT, '--name', 'Nuevo'])
    expect(launch.env).toEqual({
      Path: 'C:\\x',
      CLAUDE_CONFIG_DIR: 'C:\\u\\accounts\\b',
      ANTHROPIC_MODEL: 'opus',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      CLAUDE_CODE_DISABLE_AGENT_VIEW: '1'
    })
  })

  it('completo: orquestador, worktree, modelo, esfuerzo, permisos, archivos de la cascada y hooks', () => {
    const launch = claude.buildLaunch({
      sessionId: AGENT,
      title: 'Revisión "UI"',
      agentName: 'orquestador',
      worktreeSlug: 'revision-ui',
      model: 'opus',
      effort: 'high',
      permissionMode: 'acceptEdits',
      files: ALL_FILES,
      env: ACCOUNT_ENV,
      extraEnv: { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '4', CLAUDE_CODE_DISABLE_AGENT_VIEW: '0' },
      session: SESSION,
      agentId: AGENT
    })
    expect(launch.args).toEqual([
      '--session-id', AGENT,
      '--name', 'Revisión "UI"',
      '--agent', 'orquestador',
      '-w', 'revision-ui',
      '--model', 'opus',
      '--effort', 'high',
      '--permission-mode', 'acceptEdits',
      '--settings', 'C:\\o\\session.json',
      '--mcp-config', 'C:\\o\\run\\mcp.json',
      '--add-dir', 'C:\\o\\run\\heredado',
      '--append-system-prompt-file', 'C:\\o\\run\\prompt.md'
    ])
    expect(launch.env).toEqual({
      Path: 'C:\\x',
      CLAUDE_CONFIG_DIR: 'C:\\u\\accounts\\b',
      ANTHROPIC_MODEL: 'opus',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '4',
      CLAUDE_CODE_DISABLE_AGENT_VIEW: '1',
      ORQUESTA_TOKEN: 't0k3n',
      ORQUESTA_PORT: '4321',
      ORQUESTA_AGENT_ID: AGENT
    })
  })

  it('reanudar: --worktree, --resume, permisos, esfuerzo y archivos; nunca --session-id, --model, --agent ni --name', () => {
    const launch = claude.buildResume({
      sessionId: 'bbbbbbbb-2222-4333-8444-555555555555',
      worktreeSlug: 'dormido',
      permissionMode: 'plan',
      effort: 'max',
      files: ALL_FILES,
      env: ACCOUNT_ENV,
      session: SESSION,
      agentId: AGENT
    })
    expect(launch.args).toEqual([
      '--worktree', 'dormido',
      '--resume', 'bbbbbbbb-2222-4333-8444-555555555555',
      '--permission-mode', 'plan',
      '--effort', 'max',
      '--settings', 'C:\\o\\session.json',
      '--mcp-config', 'C:\\o\\run\\mcp.json',
      '--add-dir', 'C:\\o\\run\\heredado',
      '--append-system-prompt-file', 'C:\\o\\run\\prompt.md'
    ])
    // El id del agente va en el entorno aunque se reanude otra sesión (tras un `/clear`).
    expect(launch.env['ORQUESTA_AGENT_ID']).toBe(AGENT)
    expect(launch.env['CLAUDE_CODE_DISABLE_AGENT_VIEW']).toBe('1')
    expect(launch.env['CLAUDECODE']).toBeUndefined()
  })

  it('reanudar sin worktree ni nada más: solo --resume', () => {
    const launch = claude.buildResume({ sessionId: AGENT, files: NO_FILES, env: { PATH: '/bin' }, session: null, agentId: AGENT })
    expect(launch.args).toEqual(['--resume', AGENT])
    expect(launch.env).toEqual({ PATH: '/bin', TERM: 'xterm-256color', COLORTERM: 'truecolor', CLAUDE_CODE_DISABLE_AGENT_VIEW: '1' })
  })

  it('entorno de una cuenta: la heredada tal cual; otra, con su CLAUDE_CONFIG_DIR (sin duplicados en Windows)', () => {
    expect(claude.accountEnv({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/h' }, null, 'linux')).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/h' })
    expect(claude.accountEnv({ Path: 'C:\\x', Claude_Config_Dir: 'C:\\h' }, 'C:\\u\\a', 'win32')).toEqual({
      Path: 'C:\\x',
      CLAUDE_CONFIG_DIR: 'C:\\u\\a'
    })
  })
})

describe('adaptador de Claude: detectar y cuentas', () => {
  it('detect: ruta y versión; sin claude, ni se pide la versión', async () => {
    const versions: string[] = []
    const found = createClaudeAdapter({
      findClaude: async () => '/bin/claude',
      claudeVersion: async (path) => {
        versions.push(path)
        return '2.1.337 (Claude Code)'
      }
    })
    expect(await found.detect({})).toEqual({ path: '/bin/claude', version: '2.1.337 (Claude Code)' })
    const missing = createClaudeAdapter({ findClaude: async () => null, claudeVersion: async () => 'x' })
    expect(await missing.detect({})).toEqual({ path: null, version: null })
    expect(versions).toEqual(['/bin/claude'])
  })

  it('detect nunca lanza', async () => {
    const broken = createClaudeAdapter({
      findClaude: async () => {
        throw new Error('where falló')
      }
    })
    expect(await broken.detect({})).toEqual({ path: null, version: null })
  })

  it('authStatus: con el entorno de la cuenta pasado por buildPtyEnv; sin claude, desconocida', async () => {
    const envs: Env[] = []
    const claude = createClaudeAdapter({
      authStatus: async (_path, env) => {
        envs.push(env)
        return LOGGED_IN
      }
    })
    expect(await claude.authStatus('/bin/claude', { PATH: '/bin', CLAUDE_CONFIG_DIR: '/c', ELECTRON_RUN_AS_NODE: '1' })).toEqual(LOGGED_IN)
    expect(envs).toEqual([{ PATH: '/bin', CLAUDE_CONFIG_DIR: '/c', TERM: 'xterm-256color', COLORTERM: 'truecolor' }])
    expect(await claude.authStatus(null, {})).toEqual({ loggedIn: null, method: null, email: null, plan: null, orgName: null })
    expect(envs).toHaveLength(1)
  })

  it('loginCommand: el de siempre (`claude auth login --claudeai`); sin claude, lanza', () => {
    const claude = createClaudeAdapter()
    expect(claude.loginCommand('C:\\x\\claude.exe', 'win32', 'cmd.exe')).toEqual(setupCommand('login', 'win32', 'C:\\x\\claude.exe', 'cmd.exe'))
    expect(claude.loginCommand('/bin/claude', 'linux')).toEqual(buildSpawnCommand('/bin/claude', LOGIN_ARGS, 'linux'))
    expect(() => claude.loginCommand(null, 'linux')).toThrow(NO_CLAUDE_FOR_LOGIN)
  })

  it('logoutCommand: `claude auth logout` con el entorno de la cuenta; sin claude, lanza', async () => {
    const calls: [string, Env][] = []
    const claude = createClaudeAdapter({
      logout: async (path, env) => {
        calls.push([path, env])
      }
    })
    await claude.logoutCommand('/bin/claude', { CLAUDE_CONFIG_DIR: '/c', ORQUESTA_PORT: '1' })
    expect(calls).toEqual([['/bin/claude', { CLAUDE_CONFIG_DIR: '/c', TERM: 'xterm-256color', COLORTERM: 'truecolor' }]])
    await expect(claude.logoutCommand(null, {})).rejects.toThrow('claude')
  })

  it('rateLimits y readUsage delegan en el código de siempre', async () => {
    const cwds: string[] = []
    const claude = createClaudeAdapter({
      probeUsage: async (_path, _env, cwd) => {
        cwds.push(cwd)
        return null
      }
    })
    expect(await claude.rateLimits?.('/bin/claude', {}, '/tmp/probe')).toBeNull()
    expect(cwds).toEqual(['/tmp/probe'])
    expect(claude.readUsage?.('no es json')).toBeNull()
  })
})
