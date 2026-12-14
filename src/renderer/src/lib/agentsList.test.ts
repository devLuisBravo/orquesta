import { describe, expect, it } from 'vitest'
import {
  agentsLayout,
  filterActive,
  keepIds,
  matchesFilter,
  placeUnder,
  NO_FILTER,
  pruneFilter,
  rowTime,
  showFilters,
  shownText,
  splitByRepo,
  stateDetail,
  type FilterSubject
} from './agentsList'
import type { FieldGroup } from './agentsView'

describe('agentsLayout y showFilters', () => {
  it('tarjetas con menos de 6, lista desde 6; filtros desde 20', () => {
    expect(agentsLayout(0)).toBe('grid')
    expect(agentsLayout(5)).toBe('grid')
    expect(agentsLayout(6)).toBe('list')
    expect(showFilters(19)).toBe(false)
    expect(showFilters(20)).toBe(true)
  })
})

describe('splitByRepo', () => {
  const groups: FieldGroup[] = [
    { key: 'm|s1', machineId: 'm', name: 'taller', ids: ['a', 'b', 'c', 'd'] },
    { key: 'm|s2', machineId: 'm', name: 'lab', ids: ['e'] }
  ]
  const paths: Record<string, string> = {
    a: 'C:\\taller\\web',
    b: 'C:\\taller\\api',
    c: 'C:\\taller\\web',
    d: 'C:\\otra\\api',
    e: '/home/l/lab/panel'
  }

  it('reparte por repo, ordena los repos por nombre y conserva el orden del space dentro', () => {
    const [taller, lab] = splitByRepo(groups, (id) => paths[id])
    expect(taller.repos.map((r) => [r.name, r.ids])).toEqual([
      ['api', ['d']],
      ['api', ['b']],
      ['web', ['a', 'c']]
    ])
    // Dos repos con el mismo nombre no se mezclan (van por ruta).
    expect(taller.repos[0].key).not.toBe(taller.repos[1].key)
    expect(taller.ids).toEqual(['d', 'b', 'a', 'c'])
    expect(lab.repos).toEqual([{ key: '/home/l/lab/panel', name: 'panel', ids: ['e'] }])
  })

  it('con parentOf, los hijos van bajo su padre y sangrados', () => {
    const parents: Record<string, string> = { a: 'c' }
    const [taller] = splitByRepo([groups[0]], (id) => paths[id], (id) => parents[id] ?? null)
    expect(taller.repos.find((r) => r.name === 'web')).toEqual({
      key: 'C:\\taller\\web',
      name: 'web',
      ids: ['c', 'a'],
      depth: { a: 1 }
    })
    expect(taller.ids).toEqual(['d', 'b', 'c', 'a'])
  })

  it('un agente sin ruta no se pinta', () => {
    const [taller] = splitByRepo([groups[0]], (id) => (id === 'b' ? undefined : paths[id]))
    expect(taller.ids).toEqual(['d', 'a', 'c'])
  })

  it('keepIds deja solo los elegidos y quita repos y spaces vacíos', () => {
    const tree = splitByRepo(groups, (id) => paths[id])
    const kept = keepIds(tree, new Set(['c']))
    expect(kept).toHaveLength(1)
    expect(kept[0].repos).toEqual([{ key: 'C:\\taller\\web', name: 'web', ids: ['c'] }])
    expect(kept[0].ids).toEqual(['c'])
  })
})

describe('filtros y búsqueda', () => {
  const subject: FilterSubject = {
    shape: 'needs',
    machineId: 'm1',
    space: 'm1|s1',
    provider: 'claude',
    words: ['login-github', 'web', 'Taller', 'feat/autenticación', null]
  }

  it('sin filtros pasa todo', () => {
    expect(filterActive(NO_FILTER)).toBe(false)
    expect(matchesFilter(subject, NO_FILTER)).toBe(true)
  })

  it('cada filtro tiene que cumplirse', () => {
    expect(matchesFilter(subject, { ...NO_FILTER, shape: 'needs' })).toBe(true)
    expect(matchesFilter(subject, { ...NO_FILTER, shape: 'working' })).toBe(false)
    expect(matchesFilter(subject, { ...NO_FILTER, machineId: 'm2' })).toBe(false)
    expect(matchesFilter(subject, { ...NO_FILTER, space: 'm1|s1', provider: 'claude' })).toBe(true)
    expect(matchesFilter(subject, { ...NO_FILTER, provider: 'grok' })).toBe(false)
  })

  it('la búsqueda ignora mayúsculas y tildes y pide todas las palabras', () => {
    expect(filterActive({ ...NO_FILTER, query: '  ' })).toBe(false)
    expect(matchesFilter(subject, { ...NO_FILTER, query: 'taller AUTENTICACION' })).toBe(true)
    expect(matchesFilter(subject, { ...NO_FILTER, query: 'login docs' })).toBe(false)
  })

  it('pruneFilter quita lo que ya no existe y devuelve el mismo objeto si no cambia', () => {
    const filter = { ...NO_FILTER, machineId: 'm2', space: 'm1|s1', provider: 'grok' }
    expect(pruneFilter(filter, { machines: ['m1'], spaces: ['m1|s1'], providers: ['claude'] })).toEqual({
      ...NO_FILTER,
      space: 'm1|s1'
    })
    const same = { ...NO_FILTER, space: 'm1|s1' }
    expect(pruneFilter(same, { machines: [], spaces: ['m1|s1'], providers: [] })).toBe(same)
  })

  it('shownText solo con alguno fuera', () => {
    expect(shownText(12, 40)).toBe('12 de 40')
    expect(shownText(40, 40)).toBeNull()
  })
})

describe('rowTime y stateDetail', () => {
  const now = Date.parse('2026-12-14T12:00:00Z')
  const ago = (min: number): string => new Date(now - min * 60_000).toISOString()

  it('cada estado dice qué mide', () => {
    expect(rowTime('needs-input', ago(5), now)).toBe('espera 5 min')
    expect(rowTime('failed', ago(5), now)).toBe('falló hace 5 min')
    expect(rowTime('done', ago(5), now)).toBe('terminó hace 5 min')
    expect(rowTime('working', ago(46), now)).toBe('lleva 46 min')
    expect(rowTime('waiting', ago(0), now)).toBe('lleva <1 min')
    expect(rowTime('seen', ago(5), now)).toBe('terminó hace 5 min')
    expect(rowTime('seen', ago(0), now)).toBe('terminó ahora')
    expect(rowTime('idle', ago(5), now)).toBe('desde hace 5 min')
    expect(rowTime('closed', ago(5), now)).toBeNull()
    expect(rowTime('working', undefined, now)).toBeNull()
  })

  it('detalle de los estados que se funden', () => {
    expect(stateDetail('idle')).toBe('en espera')
    expect(stateDetail('closing')).toBe('cerrándose')
    expect(stateDetail('working')).toBeNull()
  })
})

describe('placeUnder', () => {
  const viewport = { width: 1000, height: 800 }
  const panel = { width: 400, height: 300 }
  const row = (top: number): { top: number; bottom: number; left: number; right: number } => ({
    top,
    bottom: top + 56,
    left: 100,
    right: 900
  })

  it('debajo de la fila y alineado a su derecha', () => {
    expect(placeUnder(row(100), panel, viewport, 10)).toEqual({ top: 161, left: 500 })
  })

  it('encima si abajo no cabe; si tampoco, sin salirse', () => {
    expect(placeUnder(row(600), panel, viewport, 10)).toEqual({ top: 295, left: 500 })
    expect(placeUnder(row(200), { width: 400, height: 700 }, viewport, 10)).toEqual({ top: 90, left: 500 })
  })
})
