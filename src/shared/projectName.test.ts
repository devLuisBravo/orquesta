import { describe, expect, it } from 'vitest'
import { parseProjectName, SpaceSchema } from './schemas'

describe('parseProjectName', () => {
  it('acepta nombres normales y los recorta', () => {
    expect(parseProjectName('mi-proyecto')).toBe('mi-proyecto')
    expect(parseProjectName('  Web 2026  ')).toBe('Web 2026')
    expect(parseProjectName('año.v2')).toBe('año.v2')
    expect(parseProjectName('console')).toBe('console')
    expect(parseProjectName('com10')).toBe('com10')
  })

  it.each([
    ['', /Escribe un nombre/],
    ['   ', /Escribe un nombre/],
    ['a'.repeat(101), /demasiado largo/],
    ['a/b', /barras/],
    ['a\\b', /barras/],
    ['..', /punto/],
    ['.', /punto/],
    ['.oculto', /punto/],
    ['../fuera', /barras/],
    ['a:b', /caracteres/],
    ['a*b', /caracteres/],
    ['a?b', /caracteres/],
    ['a"b', /caracteres/],
    ['a<b>', /caracteres/],
    ['a|b', /caracteres/],
    ['a\nb', /control/],
    ['fin.', /terminar en punto/],
    ['CON', /reservado/],
    ['nul', /reservado/],
    ['aux.txt', /reservado/],
    ['COM1', /reservado/],
    ['lpt9', /reservado/],
    ['node_modules', /node_modules/]
  ])('rechaza %j', (name, message) => {
    expect(() => parseProjectName(name)).toThrow(message)
  })
})

describe('SpaceSchema', () => {
  const base = { id: '11111111-2222-4333-8444-555555555555', path: '/dev', name: 'dev', addedAt: '' }

  it('extraProjects es opcional (orquesta.json antiguos)', () => {
    expect(SpaceSchema.safeParse(base).success).toBe(true)
    expect(SpaceSchema.safeParse({ ...base, extraProjects: ['/otros/repo'] }).success).toBe(true)
  })

  it('extraProjects solo admite rutas válidas', () => {
    expect(SpaceSchema.safeParse({ ...base, extraProjects: [''] }).success).toBe(false)
    expect(SpaceSchema.safeParse({ ...base, extraProjects: ['/a\nb'] }).success).toBe(false)
    expect(SpaceSchema.safeParse({ ...base, extraProjects: '/a' }).success).toBe(false)
  })
})
