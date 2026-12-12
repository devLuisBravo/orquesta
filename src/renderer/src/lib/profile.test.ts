import { describe, expect, it } from 'vitest'
import type { AccountInfo, ClaudeAuthStatus } from '@shared/types'
import { accountWord, aliasToSave } from './profile'

const auth = (loggedIn: boolean | null): ClaudeAuthStatus => ({
  loggedIn,
  method: 'claude.ai',
  email: 'ana@example.com',
  plan: 'max',
  orgName: null
})
const account = (patch: Partial<Pick<AccountInfo, 'auth' | 'login'>>): Pick<AccountInfo, 'auth' | 'login'> => ({
  auth: auth(true),
  login: null,
  ...patch
})

describe('accountWord', () => {
  it('una palabra por estado, con el detalle en el tooltip', () => {
    expect(accountWord(account({}))).toEqual({
      word: 'Conectada',
      tone: 'on',
      tip: 'Sesión iniciada\nClaude · plan Max · ana@example.com'
    })
    expect(accountWord(account({ auth: auth(false) }))).toMatchObject({ word: 'Desconectada', tone: 'off' })
    expect(accountWord(account({ auth: auth(null) }))).toMatchObject({ word: 'Desconocida', tone: 'unknown' })
    expect(accountWord(account({ auth: null }))).toMatchObject({ word: 'Comprobando…', tone: 'pending' })
    expect(
      accountWord(account({ auth: auth(false), login: { id: 'l', task: 'login', status: 'running', exitCode: null } }))
    ).toMatchObject({ word: 'Conectando…', tone: 'pending' })
  })
})

describe('aliasToSave', () => {
  it('recortado; vacío, sin alias', () => {
    expect(aliasToSave('  Luis ')).toBe('Luis')
    expect(aliasToSave('   ')).toBeNull()
  })
})
