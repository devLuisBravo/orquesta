import { describe, expect, it } from 'vitest'
import { accountName, accountTooltip, planLabel } from './account'

describe('planLabel', () => {
  it('capitaliza y quita el prefijo «claude»', () => {
    expect(planLabel('team')).toBe('Team')
    expect(planLabel('MAX')).toBe('Max')
    expect(planLabel('claude_max')).toBe('Max')
    expect(planLabel('enterprise-plus')).toBe('Enterprise Plus')
  })

  it('sin plan', () => {
    expect(planLabel(null)).toBeNull()
    expect(planLabel('  ')).toBeNull()
    expect(planLabel('claude')).toBeNull()
  })
})

describe('accountName', () => {
  it('«Claude» y el plan si lo hay', () => {
    expect(accountName({ plan: 'team' })).toBe('Claude Team')
    expect(accountName({ plan: 'pro' })).toBe('Claude Pro')
    expect(accountName({ plan: null })).toBe('Claude')
  })
})

describe('accountTooltip', () => {
  it('email, organización, método y plan', () => {
    expect(
      accountTooltip({ loggedIn: true, email: 'a@b.c', orgName: 'Acme', method: 'claude.ai', plan: 'team' })
    ).toBe('a@b.c\nOrganización: Acme\nMétodo: claude.ai\nPlan: team')
  })

  it('sin datos opcionales', () => {
    expect(accountTooltip({ loggedIn: true, email: null, orgName: null, method: null, plan: null })).toBe(
      'Cuenta sin email'
    )
  })
})
