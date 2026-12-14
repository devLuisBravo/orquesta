import { describe, expect, it } from 'vitest'
import type { AccountInfo, AccountsState, ClaudeAuthStatus, HostInfo } from '@shared/types'
import { providerNotices, usesProvider } from './providerNotices'

const host: HostInfo = {
  platform: 'win32',
  appVersion: '1.4.0',
  claudePath: 'C:\\claude.exe',
  claudeVersion: '2.1',
  providers: [
    { id: 'claude', version: '2.1', path: 'C:\\claude.exe' },
    { id: 'grok', version: 'grok 1.0.112', path: 'C:\\grok.exe' }
  ]
}
const noClaude: HostInfo = {
  ...host,
  claudePath: null,
  providers: [{ id: 'claude', version: null, path: null }, host.providers![1]]
}
const noGrok: HostInfo = { ...host, providers: [host.providers![0], { id: 'grok', version: null, path: null }] }

const on: ClaudeAuthStatus = { loggedIn: true, method: null, email: null, plan: null, orgName: null }
const off: ClaudeAuthStatus = { loggedIn: false, method: null, email: null, plan: null, orgName: null }

function account(id: string, over: Partial<AccountInfo> = {}): AccountInfo {
  return { id, name: id, provider: 'claude', primary: false, auth: off, limits: null, agents: 0, login: null, ...over }
}

function state(accounts: AccountInfo[], defaultAccountId = accounts[0]?.id ?? ''): AccountsState {
  return { accounts, defaultAccountId, spaceAccounts: {}, repoAccounts: {}, authOverrides: [], versionWarning: null }
}

const primaryOff = account('a1', { primary: true })
const primaryOn = account('a1', { primary: true, auth: on })
const grokOn = account('g1', { provider: 'grok', auth: on })
const grokOff = account('g1', { provider: 'grok' })

describe('usesProvider', () => {
  it('la principal de Claude sola, sin sesión ni agentes, no cuenta', () => {
    expect(usesProvider(state([primaryOff]), 'claude')).toBe(false)
    expect(usesProvider(state([primaryOn]), 'claude')).toBe(true)
    expect(usesProvider(state([account('a1', { primary: true, agents: 2 })]), 'claude')).toBe(true)
  })

  it('una cuenta añadida cuenta, aunque no tenga sesión', () => {
    expect(usesProvider(state([primaryOff, grokOff]), 'grok')).toBe(true)
    expect(usesProvider(state([primaryOff]), 'grok')).toBe(false)
  })
})

describe('providerNotices', () => {
  it('sin el anfitrión o sin las cuentas, nada', () => {
    expect(providerNotices(null, state([primaryOff]))).toEqual([])
    expect(providerNotices(host, null)).toEqual([])
  })

  it('sin usar ninguna IA, avisa de Claude como antes', () => {
    expect(providerNotices(host, state([primaryOff]))).toEqual([
      { provider: 'claude', kind: 'signed-out', account: primaryOff, several: false }
    ])
    expect(providerNotices(noClaude, state([primaryOff]))).toEqual([{ provider: 'claude', kind: 'missing' }])
  })

  it('solo Grok con sesión: nada de Claude', () => {
    expect(providerNotices(noClaude, state([primaryOff, grokOn]))).toEqual([])
  })

  it('Grok sin su CLI o sin sesión, con su nombre', () => {
    expect(providerNotices(noGrok, state([primaryOn, grokOn]))).toEqual([{ provider: 'grok', kind: 'missing' }])
    expect(providerNotices(host, state([primaryOn, grokOff]))).toEqual([
      { provider: 'grok', kind: 'signed-out', account: grokOff, several: false }
    ])
  })

  it('una por IA: Claude y Grok a la vez', () => {
    const claudeUsed = account('a1', { primary: true, agents: 1 })
    expect(providerNotices(noGrok, state([claudeUsed, grokOff])).map((n) => [n.provider, n.kind])).toEqual([
      ['claude', 'signed-out'],
      ['grok', 'missing']
    ])
  })

  it('la global sin sesión con otra de la misma IA con sesión', () => {
    const work = account('a2', { auth: on })
    expect(providerNotices(host, state([primaryOff, work]))).toEqual([
      { provider: 'claude', kind: 'global-signed-out', account: primaryOff }
    ])
  })

  it('la global sin sesión en otra IA no avisa de la que tiene sesión', () => {
    expect(providerNotices(host, state([primaryOff, grokOn], 'a1'))).toEqual([])
  })
})
