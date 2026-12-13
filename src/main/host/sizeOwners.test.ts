import { describe, expect, it } from 'vitest'
import { SizeOwners } from './sizeOwners'

describe('SizeOwners', () => {
  it('sin nadie que lo haya marcado, `none` para todos', () => {
    const owners = new SizeOwners<string>()
    expect(owners.ownerFor('agent:a', 'torre')).toBe('none')
  })

  it('la conexión que marca el tamaño lo ve como suyo y las demás como de otro', () => {
    const owners = new SizeOwners<string>()
    owners.claim('agent:a', 'torre')
    expect(owners.ownerFor('agent:a', 'torre')).toBe('you')
    expect(owners.ownerFor('agent:a', 'portatil')).toBe('other')
    // Cada terminal tiene su dueño.
    expect(owners.ownerFor('agent:b', 'torre')).toBe('none')
  })

  it('manda la última que lo marcó', () => {
    const owners = new SizeOwners<string>()
    owners.claim('agent:a', 'torre')
    owners.claim('agent:a', 'portatil')
    expect(owners.ownerFor('agent:a', 'torre')).toBe('other')
    expect(owners.ownerFor('agent:a', 'portatil')).toBe('you')
  })

  it('al volver a arrancar el PTY, ya no es de nadie hasta que otra conexión lo marque', () => {
    const owners = new SizeOwners<string>()
    owners.claim('agent:a', 'torre')
    owners.claim('agent:b', 'torre')
    owners.clear('agent:a')
    expect(owners.ownerFor('agent:a', 'torre')).toBe('none')
    expect(owners.ownerFor('agent:b', 'torre')).toBe('you')
    owners.claim('agent:a', 'portatil')
    expect(owners.ownerFor('agent:a', 'torre')).toBe('other')
  })

  it('una conexión cerrada suelta sus terminales y las demás quedan como estaban', () => {
    const owners = new SizeOwners<string>()
    owners.claim('agent:a', 'torre')
    owners.claim('proc:s', 'torre')
    owners.claim('agent:b', 'portatil')
    expect(owners.release('torre').sort()).toEqual(['agent:a', 'proc:s'])
    expect(owners.ownerFor('agent:a', 'portatil')).toBe('none')
    expect(owners.ownerFor('proc:s', 'portatil')).toBe('none')
    expect(owners.ownerFor('agent:b', 'portatil')).toBe('you')
    expect(owners.release('torre')).toEqual([])
  })
})
