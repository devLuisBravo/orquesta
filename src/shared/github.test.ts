import { describe, expect, it } from 'vitest'
import { GITHUB_DEVICE_URL, GITHUB_SETUP_TASKS, githubHttpsUrl, isGithubLogin, isGithubSetupTask } from './github'
import { GithubDeviceLoginSchema, GithubStatusSchema } from './githubSchemas'
import { HOST_INVOKE } from './ipc'
import { GithubStatusOptionsSchema, hostInvokeArgSchemas, ProfileAliasSchema } from './schemas'
import { SETUP_TASKS } from './types'

describe('githubHttpsUrl', () => {
  it('solo https de github.com, sin usuario ni puerto', () => {
    expect(githubHttpsUrl(GITHUB_DEVICE_URL)).toBe('https://github.com/login/device')
    expect(githubHttpsUrl('https://GitHub.com/login/device')).toBe('https://github.com/login/device')
    for (const bad of [
      'http://github.com/login/device',
      'https://github.com.evil.example/',
      'https://gist.github.com/',
      'https://evil.example/https://github.com/',
      'https://github.com@evil.example/',
      'https://a:b@github.com/',
      'https://github.com:444/',
      'javascript:alert(1)',
      'github.com/login/device',
      '',
      `https://github.com/${'x'.repeat(3000)}`,
      42,
      null
    ]) {
      expect(githubHttpsUrl(bad), String(bad)).toBeNull()
    }
  })
})

describe('isGithubLogin', () => {
  it('letras, números, guiones y _ (cuentas de empresa)', () => {
    for (const ok of ['octo-luis', 'a', 'Ana42', 'luis_corp', 'viejo-']) expect(isGithubLogin(ok), ok).toBe(true)
    for (const bad of ['', '-octo', 'a b', 'a/b', '<x>', 'x'.repeat(101), 3, null]) expect(isGithubLogin(bad), String(bad)).toBe(false)
  })
})

describe('esquemas', () => {
  it('GithubStatusSchema', () => {
    expect(
      GithubStatusSchema.safeParse({ installed: true, version: '2.106.1', loggedIn: true, login: 'octo-luis', host: 'github.com', source: 'keyring' })
        .success
    ).toBe(true)
    expect(GithubStatusSchema.safeParse({ installed: false, loggedIn: false, host: 'github.com', problem: 'not-installed', message: 'x' }).success).toBe(
      true
    )
    expect(GithubStatusSchema.safeParse({ installed: true, loggedIn: true, host: 'ghe.example.com' }).success).toBe(false)
    expect(GithubStatusSchema.safeParse({ installed: true, loggedIn: true, host: 'github.com', login: 'a b' }).success).toBe(false)
    expect(GithubStatusSchema.safeParse({ installed: true, loggedIn: true, host: 'github.com', problem: 'otro' }).success).toBe(false)
    expect(GithubStatusSchema.safeParse({ installed: true, loggedIn: true, host: 'github.com', message: 'x'.repeat(501) }).success).toBe(false)
  })

  it('GithubDeviceLoginSchema', () => {
    expect(GithubDeviceLoginSchema.safeParse({ code: 'ABCD-1234', url: GITHUB_DEVICE_URL }).success).toBe(true)
    expect(GithubDeviceLoginSchema.safeParse({ code: null, url: null }).success).toBe(true)
    expect(GithubDeviceLoginSchema.safeParse({ code: 'abcd-1234', url: null }).success).toBe(false)
    expect(GithubDeviceLoginSchema.safeParse({ code: null, url: 'https://evil.example/login/device' }).success).toBe(false)
  })

  it('opciones de `github:status`: solo `refresh`', () => {
    expect(GithubStatusOptionsSchema.safeParse({}).success).toBe(true)
    expect(GithubStatusOptionsSchema.safeParse({ refresh: false }).success).toBe(true)
    expect(GithubStatusOptionsSchema.safeParse({ refresh: 1 }).success).toBe(false)
    expect(GithubStatusOptionsSchema.safeParse({ refresh: true, cli: 'C:\\gh.exe' }).success).toBe(false)
  })

  it('alias del perfil: recortado, como mucho 40, en una línea; vacío es sin alias', () => {
    expect(ProfileAliasSchema.parse('  Ada Lovelace ')).toBe('Ada Lovelace')
    expect(ProfileAliasSchema.parse('')).toBeNull()
    expect(ProfileAliasSchema.parse(' \t ')).toBeNull()
    expect(ProfileAliasSchema.parse(null)).toBeNull()
    expect(ProfileAliasSchema.parse(`  ${'a'.repeat(40)}  `)).toBe('a'.repeat(40))
    expect(ProfileAliasSchema.safeParse('a'.repeat(41)).success).toBe(false)
    expect(ProfileAliasSchema.safeParse('Luis\u0000').success).toBe(false)
    expect(ProfileAliasSchema.safeParse('Luis\u202eBravo').success).toBe(true)
    expect(ProfileAliasSchema.safeParse(undefined).success).toBe(false)
  })
})

describe('tareas de GitHub', () => {
  it('son tareas de la bienvenida (por `setup:run`) y se reconocen', () => {
    expect([...GITHUB_SETUP_TASKS]).toEqual(['install-gh', 'gh-login'])
    for (const task of GITHUB_SETUP_TASKS) {
      expect(SETUP_TASKS).toContain(task)
      expect(hostInvokeArgSchemas[HOST_INVOKE.setupRun].parse([task, 80, 24])).toEqual([task, 80, 24])
      expect(isGithubSetupTask(task)).toBe(true)
    }
    expect(isGithubSetupTask('login')).toBe(false)
    expect(isGithubSetupTask('install-claude')).toBe(false)
  })
})
