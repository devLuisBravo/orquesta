import { describe, expect, it } from 'vitest'
import { slugify, uniqueSlug, worktreeBranch } from './slug'

describe('slugify', () => {
  it.each([
    ['Revisión "UI" home', 'revision-ui-home'],
    ['ñandú & co', 'nandu-co'],
    ['100% "listo"', '100-listo'],
    ['  con   espacios  ', 'con-espacios'],
    ['Dos', 'dos'],
    ['Ça va / Über-Test', 'ca-va-uber-test'],
    ['---', 'agente'],
    ['🚀✨', 'agente'],
    ['', 'agente']
  ])('%j → %j', (title, expected) => {
    expect(slugify(title)).toBe(expected)
  })

  it('recorta a 40 caracteres sin dejar guion final', () => {
    const slug = slugify('a'.repeat(39) + ' bcd')
    expect(slug.length).toBeLessThanOrEqual(40)
    expect(slug.endsWith('-')).toBe(false)
    expect(slug).toBe('a'.repeat(39))
  })

  it('evita nombres reservados de Windows', () => {
    expect(slugify('CON')).toBe('con-1')
    expect(slugify('nul')).toBe('nul-1')
    expect(slugify('com1')).toBe('com1-1')
    expect(slugify('console')).toBe('console')
  })

  it('solo produce [a-z0-9-]', () => {
    for (const t of ['Ünïcödé ÅÉÎ', 'a_b.c/d\\e', 'tab\there', '日本語 test']) {
      expect(slugify(t)).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    }
  })
})

describe('uniqueSlug', () => {
  it('devuelve la base si está libre', () => {
    expect(uniqueSlug('dos', ['uno', 'tres'])).toBe('dos')
  })

  it('añade -2, -3… si está ocupada', () => {
    expect(uniqueSlug('dos', ['dos'])).toBe('dos-2')
    expect(uniqueSlug('dos', ['dos', 'dos-2', 'dos-3'])).toBe('dos-4')
  })

  it('no distingue mayúsculas', () => {
    expect(uniqueSlug('dos', ['DOS'])).toBe('dos-2')
  })

  it('respeta el tope de 40 caracteres con el sufijo', () => {
    const base = 'x'.repeat(40)
    const slug = uniqueSlug(base, [base])
    expect(slug.length).toBeLessThanOrEqual(40)
    expect(slug.endsWith('-2')).toBe(true)
  })
})

describe('worktreeBranch', () => {
  it('antepone worktree-', () => {
    expect(worktreeBranch('dos')).toBe('worktree-dos')
  })
})
