import { describe, expect, it } from 'vitest'
import { containerOf, isPathInside, normalizePath, samePath } from './paths'

describe('rutas', () => {
  it('Windows: sin mayúsculas y con \\ igual que /', () => {
    expect(normalizePath('C:\\Users\\Luis\\Dev\\', true)).toBe('c:/users/luis/dev')
    expect(samePath('C:\\dev\\Repo', 'c:/DEV/repo', true)).toBe(true)
    expect(isPathInside('C:\\dev\\repo\\sub', 'c:/Dev', true)).toBe(true)
  })

  it('macOS/Linux: distingue mayúsculas', () => {
    expect(samePath('/home/a/Repo', '/home/a/repo', false)).toBe(false)
    expect(isPathInside('/home/a/repo', '/home/a/', false)).toBe(true)
  })

  it('un prefijo de nombre no cuenta como dentro', () => {
    expect(isPathInside('/dev/orquesta2', '/dev/orquesta', false)).toBe(false)
    expect(isPathInside('C:\\dev\\a', 'C:\\', true)).toBe(true)
  })

  it('containerOf elige el más interior', () => {
    const spaces = [{ path: '/dev' }, { path: '/dev/clientes' }, { path: '/otros' }]
    expect(containerOf(spaces, '/dev/clientes/web', false)?.path).toBe('/dev/clientes')
    expect(containerOf(spaces, '/dev/x', false)?.path).toBe('/dev')
    expect(containerOf(spaces, '/tmp/x', false)).toBeNull()
  })
})
