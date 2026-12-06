import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { accountEnv, authOverrides, inheritedConfigDir, multiAccountVersionWarning, parseClaudeVersion } from './accountEnv'

describe('accountEnv', () => {
  it('cuenta 1 (configDir null): el entorno heredado tal cual, también su CLAUDE_CONFIG_DIR', () => {
    const base = { PATH: '/bin', CLAUDE_CONFIG_DIR: '/home/u/.claude-work' }
    const env = accountEnv(base, null, 'linux')
    expect(env).toEqual(base)
    expect(env).not.toBe(base) // copia
  })

  it('otra cuenta: su carpeta en CLAUDE_CONFIG_DIR, sustituyendo la heredada', () => {
    expect(accountEnv({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/x' }, '/ud/accounts/a', 'linux')).toEqual({
      PATH: '/bin',
      CLAUDE_CONFIG_DIR: '/ud/accounts/a'
    })
    expect(accountEnv({ PATH: '/bin' }, '/ud/accounts/a', 'linux')).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/ud/accounts/a' })
  })

  it('Windows: no deja dos variables que solo difieren en mayúsculas', () => {
    const env = accountEnv({ Path: 'C:\\x', Claude_Config_Dir: 'C:\\old' }, 'C:\\ud\\accounts\\a', 'win32')
    expect(env).toEqual({ Path: 'C:\\x', CLAUDE_CONFIG_DIR: 'C:\\ud\\accounts\\a' })
  })
})

describe('inheritedConfigDir', () => {
  it('CLAUDE_CONFIG_DIR del entorno o ~/.claude', () => {
    expect(inheritedConfigDir({ CLAUDE_CONFIG_DIR: '/cfg' }, '/home/u', 'linux')).toBe('/cfg')
    expect(inheritedConfigDir({ CLAUDE_CONFIG_DIR: '  ' }, '/home/u', 'linux')).toBe(join('/home/u', '.claude'))
    expect(inheritedConfigDir({}, '/home/u', 'linux')).toBe(join('/home/u', '.claude'))
    expect(inheritedConfigDir({ claude_config_dir: 'C:\\cfg' }, 'C:\\Users\\u', 'win32')).toBe('C:\\cfg')
  })
})

describe('authOverrides', () => {
  it('solo los nombres de las variables que ganan a cualquier sesión, y no vacías', () => {
    expect(authOverrides({ ANTHROPIC_API_KEY: 'sk-x', ANTHROPIC_AUTH_TOKEN: '', PATH: '/bin' }, 'linux')).toEqual(['ANTHROPIC_API_KEY'])
    expect(authOverrides({ claude_code_oauth_token: 't', ANTHROPIC_AUTH_TOKEN: 'a' }, 'win32')).toEqual([
      'ANTHROPIC_AUTH_TOKEN',
      'CLAUDE_CODE_OAUTH_TOKEN'
    ])
    expect(authOverrides({ PATH: '/bin' }, 'linux')).toEqual([])
  })
})

describe('versión mínima en macOS', () => {
  it('parsea la versión de `claude --version`', () => {
    expect(parseClaudeVersion('2.1.337 (Claude Code)')).toEqual([2, 1, 337])
    expect(parseClaudeVersion(null)).toBeNull()
    expect(parseClaudeVersion('sin versión')).toBeNull()
  })

  it('aviso solo en macOS con una versión menor que 2.1.326', () => {
    expect(multiAccountVersionWarning('darwin', '2.1.325 (Claude Code)')).toMatch(/2\.1\.326 o posterior.*2\.1\.325/)
    expect(multiAccountVersionWarning('darwin', '2.0.999')).not.toBeNull()
    expect(multiAccountVersionWarning('darwin', '2.1.326 (Claude Code)')).toBeNull()
    expect(multiAccountVersionWarning('darwin', '3.0.0')).toBeNull()
    expect(multiAccountVersionWarning('darwin', null)).toBeNull()
    expect(multiAccountVersionWarning('win32', '2.1.1')).toBeNull()
    expect(multiAccountVersionWarning('linux', '2.1.1')).toBeNull()
  })
})
