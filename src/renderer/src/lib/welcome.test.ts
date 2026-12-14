import { describe, expect, it } from 'vitest'
import type { AccountInfo, AccountsState, ClaudeAuthStatus, HostInfo, SetupTaskInfo } from '@shared/types'
import { anyAiReady, welcomeAi, welcomeAis, welcomeAiText, welcomeStart } from './welcome'

const local = 'local-id'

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
const noGrok: HostInfo = { ...host, providers: [{ id: 'claude', version: '2.1', path: 'C:\\claude.exe' }, { id: 'grok', version: null, path: null }] }

const on: ClaudeAuthStatus = { loggedIn: true, method: 'claude.ai', email: 'luis@ejemplo.com', plan: 'max', orgName: null }
const off: ClaudeAuthStatus = { loggedIn: false, method: null, email: null, plan: null, orgName: null }
const running = { status: 'running' } as SetupTaskInfo

function account(id: string, over: Partial<AccountInfo> = {}): AccountInfo {
  return { id, name: id, provider: 'claude', primary: false, auth: off, limits: null, agents: 0, login: null, ...over }
}

function state(accounts: AccountInfo[]): AccountsState {
  return {
    accounts,
    defaultAccountId: accounts[0]?.id ?? '',
    spaceAccounts: {},
    repoAccounts: {},
    authOverrides: [],
    versionWarning: null
  }
}

const claudeOff = account('a1', { primary: true })
const claudeOn = account('a1', { primary: true, auth: on })

describe('welcomeAi', () => {
  it('sin la información del anfitrión o sin las cuentas, se está comprobando', () => {
    expect(welcomeAi('claude', null, state([claudeOn])).state).toBe('checking')
    expect(welcomeAi('claude', host, null).state).toBe('checking')
  })

  it('sin su CLI, no instalada (aunque tenga cuentas)', () => {
    expect(welcomeAi('grok', noGrok, state([claudeOn, account('g', { provider: 'grok', auth: on })]))).toEqual({
      provider: 'grok',
      state: 'missing',
      account: null
    })
  })

  it('Grok instalado sin cuentas: sin sesión y sin cuenta en la que iniciarla', () => {
    expect(welcomeAi('grok', host, state([claudeOn]))).toEqual({ provider: 'grok', state: 'signed-out', account: null })
  })

  it('con una cuenta con sesión, lista con esa cuenta', () => {
    const grok = account('g', { provider: 'grok', auth: on })
    expect(welcomeAi('grok', host, state([claudeOff, account('g0', { provider: 'grok' }), grok]))).toEqual({
      provider: 'grok',
      state: 'ready',
      account: grok
    })
  })

  it('iniciando sesión, comprobando, sin sesión y sin poder comprobarla', () => {
    expect(welcomeAi('claude', host, state([account('a1', { primary: true, login: running })])).state).toBe('logging-in')
    expect(welcomeAi('claude', host, state([account('a1', { primary: true, auth: null })])).state).toBe('checking')
    expect(welcomeAi('claude', host, state([claudeOff]))).toEqual({ provider: 'claude', state: 'signed-out', account: claudeOff })
    expect(welcomeAi('claude', host, state([account('a1', { auth: { ...off, loggedIn: null } })])).state).toBe('unknown')
  })

  it('una fila por proveedor, en orden', () => {
    expect(welcomeAis(host, state([claudeOn])).map((ai) => [ai.provider, ai.state])).toEqual([
      ['claude', 'ready'],
      ['grok', 'signed-out']
    ])
  })
})

describe('anyAiReady', () => {
  it('basta con una, la que sea', () => {
    expect(anyAiReady(welcomeAis(host, state([claudeOff])))).toBe(false)
    expect(anyAiReady(welcomeAis(host, state([claudeOn])))).toBe(true)
    expect(anyAiReady(welcomeAis(host, state([claudeOff, account('g', { provider: 'grok', auth: on })])))).toBe(true)
  })
})

describe('welcomeAiText', () => {
  it('con sesión: correo y plan, si se saben', () => {
    expect(welcomeAiText({ provider: 'claude', state: 'ready', account: claudeOn })).toBe(
      'Sesión iniciada · luis@ejemplo.com · plan Max'
    )
    expect(
      welcomeAiText({ provider: 'grok', state: 'ready', account: account('g', { provider: 'grok', auth: { ...off, loggedIn: true } }) })
    ).toBe('Sesión iniciada')
  })

  it('los demás estados', () => {
    expect(welcomeAiText({ provider: 'grok', state: 'missing', account: null })).toBe('No instalado')
    expect(welcomeAiText({ provider: 'grok', state: 'signed-out', account: null })).toBe('Instalado · sin sesión')
  })
})

describe('welcomeStart', () => {
  it('con una IA lista y un space de este equipo, se puede empezar', () => {
    expect(welcomeStart({ aiReady: true, spaceMachines: [local], localMachineId: local })).toEqual({
      canStart: true,
      missing: null
    })
  })

  it('dice lo que falta', () => {
    expect(welcomeStart({ aiReady: false, spaceMachines: [], localMachineId: local })).toEqual({
      canStart: false,
      missing: 'Faltan una IA con sesión y tu primer space'
    })
    expect(welcomeStart({ aiReady: true, spaceMachines: [], localMachineId: local }).missing).toBe('Falta tu primer space')
    expect(welcomeStart({ aiReady: false, spaceMachines: [local], localMachineId: local }).missing).toBe(
      'Falta una IA con sesión'
    )
  })

  it('un space de otra máquina basta, sin ninguna IA aquí', () => {
    expect(welcomeStart({ aiReady: false, spaceMachines: ['otra'], localMachineId: local })).toEqual({
      canStart: true,
      missing: null
    })
  })
})
