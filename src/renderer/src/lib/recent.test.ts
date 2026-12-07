import { describe, expect, it } from 'vitest'
import type { AgentActivity, AgentStatus } from '@shared/types'
import {
  markUsed,
  MAX_USED_ENTRIES,
  projectToOpen,
  sortProjectsByUse,
  sortSpacesByUse,
  spaceUsedAt,
  trimUsedAt
} from './recent'

const p = (path: string): { path: string } => ({ path })
const agent = (projectPath: string, status: AgentStatus, activity: AgentActivity = 'idle') => ({
  machineId: 'm',
  record: { id: projectPath, projectPath },
  runtime: { status, activity, activitySince: '2026-01-01T00:00:00.000Z' }
})

describe('trimUsedAt', () => {
  it('descarta lo que no es una hora válida', () => {
    expect(trimUsedAt(null)).toEqual({})
    expect(trimUsedAt([1])).toEqual({})
    expect(trimUsedAt({ a: 5, b: 0, c: -1, d: 'x', e: Infinity, f: NaN, '': 3 })).toEqual({ a: 5 })
  })

  it('se queda con las más recientes', () => {
    const many: Record<string, number> = {}
    for (let i = 1; i <= MAX_USED_ENTRIES + 10; i++) many[`/p${i}`] = i
    const trimmed = trimUsedAt(many)
    expect(Object.keys(trimmed)).toHaveLength(MAX_USED_ENTRIES)
    expect(trimmed['/p1']).toBeUndefined()
    expect(trimmed[`/p${MAX_USED_ENTRIES + 10}`]).toBe(MAX_USED_ENTRIES + 10)
  })
})

describe('markUsed', () => {
  it('guarda con la ruta normalizada', () => {
    expect(markUsed({}, 'C:\\Dev\\Repo\\', true, 7)).toEqual({ 'c:/dev/repo': 7 })
  })
})

describe('sortProjectsByUse', () => {
  it('usados primero, del más reciente; los demás en su orden', () => {
    const projects = [p('/a'), p('/b'), p('/c'), p('/d')]
    const sorted = sortProjectsByUse(projects, { '/c': 10, '/b': 20 }, false)
    expect(sorted.map((x) => x.path)).toEqual(['/b', '/c', '/a', '/d'])
  })

  it('en Windows ignora mayúsculas y barras', () => {
    const sorted = sortProjectsByUse([p('C:\\a'), p('C:\\B')], { 'c:/b': 1 }, true)
    expect(sorted.map((x) => x.path)).toEqual(['C:\\B', 'C:\\a'])
  })

  it('no cambia el array de entrada', () => {
    const projects = [p('/a'), p('/b')]
    sortProjectsByUse(projects, { '/b': 1 }, false)
    expect(projects.map((x) => x.path)).toEqual(['/a', '/b'])
  })
})

describe('spaces', () => {
  const spaces = [
    { id: 'dev', path: '/dev' },
    { id: 'cli', path: '/dev/clientes' },
    { id: 'otros', path: '/otros' }
  ]

  it('la hora de un space es la máxima de sus proyectos (el space más interior)', () => {
    const usedAt = { '/dev/clientes/web': 30, '/dev/app': 10, '/dev/lib': 15, '/fuera/x': 99 }
    expect(spaceUsedAt(spaces[0], spaces, usedAt, false)).toBe(15)
    expect(spaceUsedAt(spaces[1], spaces, usedAt, false)).toBe(30)
    expect(spaceUsedAt(spaces[2], spaces, usedAt, false)).toBeNull()
  })

  it('ordena los spaces por uso', () => {
    const sorted = sortSpacesByUse(spaces, { '/otros/a': 5, '/dev/a': 9 }, false)
    expect(sorted.map((s) => s.id)).toEqual(['dev', 'otros', 'cli'])
  })
})

describe('projectToOpen', () => {
  const projects = [p('/s/a'), p('/s/b'), p('/s/c')]

  it('el usado más recientemente', () => {
    const agents = [agent('/s/c', 'running', 'needs-input')]
    expect(projectToOpen(projects, { '/s/b': 5, '/s/a': 2 }, agents, false)?.path).toBe('/s/b')
  })

  it('sin horas: el de agentes vivos más urgente', () => {
    const agents = [
      agent('/s/a', 'closed'),
      agent('/s/b', 'running', 'working'),
      agent('/s/c', 'running', 'needs-input')
    ]
    expect(projectToOpen(projects, { '/otro': 9 }, agents, false)?.path).toBe('/s/c')
  })

  it('sin horas y con empate: el primero con agentes vivos', () => {
    const agents = [agent('/s/c', 'running'), agent('/s/b', 'running')]
    expect(projectToOpen(projects, {}, agents, false)?.path).toBe('/s/b')
  })

  it('sin nada: el primero; sin proyectos, null', () => {
    expect(projectToOpen(projects, {}, [agent('/s/b', 'closed')], false)?.path).toBe('/s/a')
    expect(projectToOpen([], {}, [], false)).toBeNull()
  })
})
