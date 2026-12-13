import { describe, expect, it } from 'vitest'
import { parseWelcomeProviders } from './protocolSchemas'

describe('parseWelcomeProviders', () => {
  it('sin el campo (anfitrión anterior a los proveedores): null', () => {
    expect(parseWelcomeProviders(undefined)).toBeNull()
  })

  it('lista válida, también con proveedores que este visor no conoce; sin campos de más', () => {
    expect(
      parseWelcomeProviders([
        { id: 'claude', version: '2.1.337 (Claude Code)', path: '/bin/claude' },
        { id: 'grok', version: null }
      ])
    ).toEqual([
      { id: 'claude', version: '2.1.337 (Claude Code)' },
      { id: 'grok', version: null }
    ])
  })

  it('los elementos mal formados se ignoran; lo que no es una lista, null', () => {
    expect(parseWelcomeProviders([{ id: '', version: null }, { id: 'claude' }, 'claude', { id: 'claude', version: '1' }])).toEqual([
      { id: 'claude', version: '1' }
    ])
    expect(parseWelcomeProviders('claude')).toBeNull()
    expect(parseWelcomeProviders(null)).toBeNull()
    expect(parseWelcomeProviders(Array.from({ length: 33 }, () => ({ id: 'x', version: null })))).toBeNull()
  })
})
