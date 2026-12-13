import { describe, expect, it } from 'vitest'
import { PROVIDERS } from '@shared/providers'
import { createClaudeAdapter } from './claude/claudeAdapter'
import { createGrokAdapter } from './grok/grokAdapter'
import {
  cliPathOf,
  cliVersionOf,
  createProviderRegistry,
  defaultProviderRegistry,
  getProviderAdapter,
  listProviderAdapters
} from './registry'

describe('registro de proveedores', () => {
  it('por defecto: un adaptador por proveedor, en el orden de PROVIDERS', () => {
    expect(listProviderAdapters().map((a) => a.id)).toEqual([...PROVIDERS])
    expect(getProviderAdapter('claude').id).toBe('claude')
    expect(defaultProviderRegistry().get('claude')).toBe(getProviderAdapter('claude'))
  })

  it('list devuelve una copia', () => {
    const list = listProviderAdapters()
    list.pop()
    expect(listProviderAdapters()).toHaveLength(PROVIDERS.length)
  })

  it('con adaptadores propios (los del anfitrión)', () => {
    const claude = createClaudeAdapter({ findClaude: async () => '/fake/claude' })
    const grok = createGrokAdapter()
    const registry = createProviderRegistry([grok, claude])
    expect(registry.get('claude')).toBe(claude)
    expect(registry.get('grok')).toBe(grok)
    // En el orden de PROVIDERS, no en el de la lista.
    expect(registry.list()).toEqual([claude, grok])
  })

  it('falta un proveedor o hay uno repetido: error', () => {
    expect(() => createProviderRegistry([])).toThrow('claude')
    expect(() => createProviderRegistry([createClaudeAdapter()])).toThrow('grok')
    expect(() => createProviderRegistry([createClaudeAdapter(), createClaudeAdapter()])).toThrow('duplicado')
  })
})

describe('cliPathOf y cliVersionOf', () => {
  it('con providers, lo detectado para ese proveedor', () => {
    const info = {
      claudePath: '/old/claude',
      claudeVersion: '1.0.0',
      providers: [{ id: 'claude', path: '/bin/claude', version: '2.1.337 (Claude Code)' }]
    }
    expect(cliPathOf(info, 'claude')).toBe('/bin/claude')
    expect(cliVersionOf(info, 'claude')).toBe('2.1.337 (Claude Code)')
  })

  it('sin providers (anterior a los proveedores), Claude sale de claudePath y claudeVersion', () => {
    expect(cliPathOf({ claudePath: '/bin/claude' }, 'claude')).toBe('/bin/claude')
    expect(cliVersionOf({ claudeVersion: '2.1.0' }, 'claude')).toBe('2.1.0')
    expect(cliPathOf({ claudePath: null }, 'claude')).toBeNull()
  })
})
