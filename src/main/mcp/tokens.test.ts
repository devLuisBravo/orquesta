import { describe, expect, it } from 'vitest'
import { McpTokens } from './tokens'

describe('McpTokens', () => {
  it('issues a 256-bit base64url token per agent and resolves it', () => {
    const tokens = new McpTokens()
    const t = tokens.issue('a1')
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(tokens.resolve(t)).toBe('a1')
    expect(tokens.caller(t)).toEqual({ agentId: 'a1' })
    expect(tokens.resolve('nope')).toBeNull()
    expect(tokens.resolve('')).toBeNull()
  })

  it('reissuing revokes the previous token of that agent', () => {
    const tokens = new McpTokens()
    const first = tokens.issue('a1')
    const second = tokens.issue('a1')
    expect(first).not.toBe(second)
    expect(tokens.resolve(first)).toBeNull()
    expect(tokens.resolve(second)).toBe('a1')
    expect(tokens.size).toBe(1)
  })

  it('revoke forgets only that agent', () => {
    const tokens = new McpTokens()
    const a = tokens.issue('a1')
    const b = tokens.issue('b2')
    tokens.revoke('a1')
    expect(tokens.resolve(a)).toBeNull()
    expect(tokens.resolve(b)).toBe('b2')
  })

  it('marks the global scope (Assist)', () => {
    const tokens = new McpTokens()
    const t = tokens.issue('assist', { global: true })
    expect(tokens.caller(t)).toEqual({ agentId: 'assist', global: true })
  })

  it('never keeps the token in clear', () => {
    const tokens = new McpTokens()
    const t = tokens.issue('a1')
    expect(JSON.stringify([...(tokens as unknown as { entries: Map<string, unknown> }).entries])).not.toContain(t)
  })
})
