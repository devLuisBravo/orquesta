import { describe, expect, it } from 'vitest'
import { resolveAccount } from './accounts'
import type { CascadeAccount } from './accounts'

const P = 'p0000000-0000-4000-8000-000000000000' // cuenta 1
const A = 'a0000000-0000-4000-8000-000000000000'
const B = 'b0000000-0000-4000-8000-000000000000'
const C = 'c0000000-0000-4000-8000-000000000000'

const accounts = (states: Record<string, boolean | null>): CascadeAccount[] =>
  Object.entries(states).map(([id, loggedIn]) => ({ id, loggedIn }))

describe('resolveAccount', () => {
  it('elegida con sesión: manda sobre repo, space y global', () => {
    const list = accounts({ [P]: true, [A]: true, [B]: true, [C]: true })
    expect(resolveAccount({ accounts: list, chosen: A, repo: B, space: C, global: P })).toEqual({ accountId: A, source: 'chosen' })
  })

  it('repo > space > global', () => {
    const list = accounts({ [P]: true, [A]: true, [B]: true })
    expect(resolveAccount({ accounts: list, repo: A, space: B, global: P })).toEqual({ accountId: A, source: 'repo' })
    expect(resolveAccount({ accounts: list, space: B, global: P })).toEqual({ accountId: B, source: 'space' })
    expect(resolveAccount({ accounts: list, global: A })).toEqual({ accountId: A, source: 'global' })
  })

  it('elegida sin sesión: sigue con la siguiente de la cadena y la avisa como `wanted`', () => {
    const list = accounts({ [P]: true, [A]: false, [B]: true })
    expect(resolveAccount({ accounts: list, chosen: A, repo: B, global: P })).toEqual({
      accountId: B,
      source: 'repo',
      wanted: { accountId: A, source: 'chosen' }
    })
  })

  it('repo y space sin sesión: la global', () => {
    const list = accounts({ [P]: true, [A]: false, [B]: false })
    expect(resolveAccount({ accounts: list, repo: A, space: B, global: P })).toEqual({
      accountId: P,
      source: 'global',
      wanted: { accountId: A, source: 'repo' }
    })
  })

  it('ninguna de la cadena con sesión: la primera de la lista con sesión (fallback)', () => {
    const list = accounts({ [P]: false, [A]: false, [B]: true, [C]: true })
    expect(resolveAccount({ accounts: list, space: A, global: P })).toEqual({
      accountId: B,
      source: 'fallback',
      wanted: { accountId: A, source: 'space' }
    })
    // Sin nada fijado (ni siquiera la global): fallback sin `wanted`.
    expect(resolveAccount({ accounts: list })).toEqual({ accountId: B, source: 'fallback' })
  })

  it('ninguna con sesión: null', () => {
    expect(resolveAccount({ accounts: accounts({ [P]: false, [A]: false }), global: P })).toBeNull()
    expect(resolveAccount({ accounts: [] })).toBeNull()
  })

  it('sin sesión confirmada en ninguna: la de la cadena que no se pudo comprobar, marcada `unverified`', () => {
    const list = accounts({ [P]: null, [A]: false, [B]: null })
    expect(resolveAccount({ accounts: list, repo: A, space: B, global: P })).toEqual({
      accountId: B,
      source: 'space',
      wanted: { accountId: A, source: 'repo' },
      unverified: true
    })
    expect(resolveAccount({ accounts: accounts({ [P]: false, [A]: null }), global: P })).toEqual({
      accountId: A,
      source: 'fallback',
      wanted: { accountId: P, source: 'global' },
      unverified: true
    })
  })

  it('una sesión confirmada gana a una sin comprobar aunque esta vaya antes en la cadena', () => {
    const list = accounts({ [P]: true, [A]: null })
    expect(resolveAccount({ accounts: list, chosen: A, global: P })).toEqual({
      accountId: P,
      source: 'global',
      wanted: { accountId: A, source: 'chosen' }
    })
  })

  it('ids que no existen se ignoran; la misma cuenta repetida vale por su primera aparición', () => {
    const list = accounts({ [P]: true, [A]: true })
    expect(resolveAccount({ accounts: list, chosen: C, repo: A, space: A, global: P })).toEqual({ accountId: A, source: 'repo' })
  })
})
