import { describe, expect, it } from 'vitest'
import { joinFrontmatter, splitFrontmatter } from './frontmatter'

describe('splitFrontmatter', () => {
  it('separa YAML y cuerpo', () => {
    expect(splitFrontmatter('---\nname: a\ndescription: b\n---\n\nCuerpo\n')).toEqual({
      yaml: 'name: a\ndescription: b',
      body: '\nCuerpo\n',
      eol: '\n'
    })
  })

  it('sin frontmatter: todo es cuerpo', () => {
    expect(splitFrontmatter('# Título\n---\nx: 1\n---\n')).toEqual({ yaml: null, body: '# Título\n---\nx: 1\n---\n', eol: '\n' })
  })

  it('frontmatter vacío, CRLF, BOM y archivo sin salto final', () => {
    expect(splitFrontmatter('---\n---\nhola')).toEqual({ yaml: '', body: 'hola', eol: '\n' })
    expect(splitFrontmatter('\uFEFF---\r\nname: a\r\n---\r\nhola\r\n')).toEqual({ yaml: 'name: a', body: 'hola\r\n', eol: '\r\n' })
    expect(splitFrontmatter('---\nname: a\n---')).toEqual({ yaml: 'name: a', body: '', eol: '\n' })
  })

  it('ida y vuelta conserva el archivo', () => {
    for (const text of ['---\nname: a\n# comentario\n---\n\nCuerpo\n', '---\r\nname: a\r\n---\r\nB\r\n']) {
      const s = splitFrontmatter(text)
      expect(joinFrontmatter(s.yaml ?? '', s.body, s.eol)).toBe(text)
    }
  })
})
