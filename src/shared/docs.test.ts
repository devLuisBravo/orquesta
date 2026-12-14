import { describe, expect, it } from 'vitest'
import {
  docHrefKind,
  docRelInRepoDocs,
  docsAgentLine,
  frontmatterLineCount,
  normalizeDocRel,
  openTaskCount,
  parseWikilink,
  resolveDocLink,
  taskLines,
  toggleTaskLine,
  validDocName,
  validDocRel
} from './docs'

describe('taskLines', () => {
  it('finds tasks in nested lists, ordered lists and quotes, with [X]', () => {
    const text = ['# T', '- [ ] uno', '  - [x] dos', '1. [X] tres', '> - [ ] cita', '- no es tarea', '- [ ]'].join('\n')
    expect(taskLines(text).map((t) => [t.line, t.checked])).toEqual([
      [1, false],
      [2, true],
      [3, true],
      [4, false],
      [6, false]
    ])
  })

  it('skips fenced code and the frontmatter', () => {
    const text = ['---', 'a: "- [ ] no"', '---', '```md', '- [ ] code', '```', '~~~', '- [x] code', '~~~', '- [ ] sí'].join('\n')
    expect(frontmatterLineCount(text)).toBe(3)
    expect(taskLines(text).map((t) => t.line)).toEqual([9])
    expect(openTaskCount(text)).toBe(1)
  })

  it('handles BOM and CRLF', () => {
    const text = '\uFEFF- [ ] a\r\n- [x] b\r\n'
    const tasks = taskLines(text)
    expect(tasks).toHaveLength(2)
    expect(tasks[0].text).toBe('\uFEFF- [ ] a')
    expect(tasks[1].text).toBe('- [x] b')
  })
})

describe('toggleTaskLine', () => {
  it('changes only that line and keeps CRLF and BOM', () => {
    const text = '\uFEFF# T\r\n- [ ] a\r\n- [x] b\r\n'
    const r = toggleTaskLine(text, 1, '- [ ] a')
    expect(r).toEqual({ ok: true, text: '\uFEFF# T\r\n- [x] a\r\n- [x] b\r\n', line: 1, checked: true })
    const back = toggleTaskLine(text, 2, '- [x] b')
    expect(back.ok && back.text).toBe('\uFEFF# T\r\n- [ ] a\r\n- [ ] b\r\n')
  })

  it('unchecks [X]', () => {
    const r = toggleTaskLine('- [X] hecho', 0, '- [X] hecho')
    expect(r.ok && r.text).toBe('- [ ] hecho')
  })

  it('follows a moved line when it is unique', () => {
    const text = 'nuevo\notra\n- [ ] a\n'
    const r = toggleTaskLine(text, 0, '- [ ] a')
    expect(r.ok && r.line).toBe(2)
    expect(r.ok && r.text).toBe('nuevo\notra\n- [x] a\n')
  })

  it('refuses when ambiguous or gone', () => {
    expect(toggleTaskLine('- [ ] a\n- [ ] a\n', 5, '- [ ] a')).toEqual({ ok: false })
    expect(toggleTaskLine('- [ ] b\n', 0, '- [ ] a')).toEqual({ ok: false })
    // Una línea de código igual no cuenta como tarea.
    expect(toggleTaskLine('```\n- [ ] a\n```\n', 1, '- [ ] a')).toEqual({ ok: false })
  })
})

describe('links', () => {
  const files = ['a.md', 'notas/b.md', 'notas/sub/c.md', 'otra/b.md', 'img/x.png', 'Decisiones.md']

  it('parses wikilinks with alias and heading', () => {
    expect(parseWikilink('Nota')).toEqual({ target: 'Nota', heading: null, alias: null })
    expect(parseWikilink('carpeta/Nota#Arriba|ver')).toEqual({ target: 'carpeta/Nota', heading: 'Arriba', alias: 'ver' })
  })

  it('resolves by exact path, same folder, then shortest', () => {
    expect(resolveDocLink(files, 'x.md', 'notas/sub/c')).toBe('notas/sub/c.md')
    expect(resolveDocLink(files, 'otra/z.md', 'b')).toBe('otra/b.md')
    expect(resolveDocLink(files, 'a.md', 'b')).toBe('otra/b.md')
    expect(resolveDocLink(files, 'a.md', 'c')).toBe('notas/sub/c.md')
    expect(resolveDocLink(files, 'a.md', 'decisiones')).toBe('Decisiones.md')
    expect(resolveDocLink(files, 'a.md', 'sub/c')).toBe('notas/sub/c.md')
    expect(resolveDocLink(files, 'a.md', 'nada')).toBeNull()
  })

  it('resolves relative markdown links inside the root only', () => {
    expect(resolveDocLink(files, 'notas/sub/c.md', '../b.md', true)).toBe('notas/b.md')
    expect(resolveDocLink(files, 'notas/b.md', '../img/x.png', true)).toBe('img/x.png')
    expect(resolveDocLink(files, 'a.md', '../fuera.md', true)).toBeNull()
    expect(resolveDocLink(files, 'a.md', 'notas/b%2Emd', true)).toBe('notas/b.md')
  })

  it('classifies hrefs', () => {
    expect(docHrefKind('https://x.com')).toBe('external')
    expect(docHrefKind('mailto:a@b.c')).toBe('external')
    expect(docHrefKind('javascript:alert(1)')).toBe('ignored')
    expect(docHrefKind('file:///C:/x')).toBe('ignored')
    expect(docHrefKind('obsidian://open')).toBe('ignored')
    expect(docHrefKind('//evil.com/x')).toBe('ignored')
    expect(docHrefKind('#arriba')).toBe('anchor')
    expect(docHrefKind('otra.md')).toBe('doc')
  })
})

describe('names and paths', () => {
  it('accepts spaces and accents, one segment', () => {
    expect(validDocName('Decisión de diseño')).toBe(true)
    expect(validDocName('a/b')).toBe(false)
    expect(validDocName('..')).toBe(false)
    expect(validDocName('.obsidian')).toBe(false)
    expect(validDocName('nota.')).toBe(false)
    expect(validDocName(' x')).toBe(false)
    expect(validDocName('CON')).toBe(false)
    expect(validDocName('a:b')).toBe(false)
  })

  it('validates relative paths', () => {
    expect(validDocRel('notas/a.md')).toBe(true)
    expect(validDocRel('../a.md')).toBe(false)
    expect(validDocRel('C:/a.md')).toBe(false)
    expect(validDocRel('/a.md')).toBe(false)
    expect(validDocRel('a\\b.md')).toBe(false)
    expect(validDocRel('.obsidian/app.json')).toBe(false)
    expect(validDocRel('node_modules/x.md')).toBe(false)
    expect(normalizeDocRel('a/./b/../c.md')).toBe('a/c.md')
    expect(normalizeDocRel('../c.md')).toBeNull()
  })
})

describe('agent line', () => {
  it('is stable and ordered', () => {
    expect(docsAgentLine([])).toBeNull()
    expect(
      docsAgentLine([
        { kind: 'machine', path: 'D:\\Boveda' },
        { kind: 'repo', path: 'docs' },
        { kind: 'space', path: 'C:\\self\\docs' }
      ])
    ).toBe('Docs: repo docs/ · space C:\\self\\docs · equipo D:\\Boveda')
  })
})

describe('docRelInRepoDocs', () => {
  it('maps a touched file into the docs root', () => {
    expect(docRelInRepoDocs('docs/handoffs/x.md', 'docs')).toBe('handoffs/x.md')
    expect(docRelInRepoDocs('src/a.md', 'docs')).toBeNull()
    expect(docRelInRepoDocs('docs/a.ts', 'docs')).toBeNull()
    expect(docRelInRepoDocs('notas/a.md', '.')).toBe('notas/a.md')
  })
})
