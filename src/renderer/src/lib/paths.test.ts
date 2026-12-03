import { describe, expect, it } from 'vitest'
import { belongsToSpace, containerOf, isPathInside, normalizePath, samePath, spaceOfProject } from './paths'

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

  it('proyectos externos: cuentan como del space que los tiene enganchados', () => {
    const spaces = [{ path: '/dev' }, { path: '/otros', extraProjects: ['/dev/a/b', '/tmp/ext'] }]
    expect(spaceOfProject(spaces, '/tmp/ext', false)?.path).toBe('/otros')
    expect(spaceOfProject(spaces, '/dev/a/b', false)?.path).toBe('/otros')
    expect(spaceOfProject(spaces, '/dev/x', false)?.path).toBe('/dev')
    expect(spaceOfProject(spaces, '/tmp/ext/sub', false)).toBeNull()
    expect(belongsToSpace('C:\\Tmp\\Ext', { path: 'D:\\', extraProjects: ['c:/tmp/ext'] }, true)).toBe(true)
    expect(belongsToSpace('/tmp/ext2', { path: '/otros', extraProjects: ['/tmp/ext'] }, false)).toBe(false)
  })
})
