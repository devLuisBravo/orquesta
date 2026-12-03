import { describe, expect, it } from 'vitest'
import type { ProjectConfigOverview } from '@shared/config'
import { BOM, fromEditorText, insertAtSelection, parseJsonObject, toEditorText } from './text'
import { bodyForFile, parseMarkdownDoc } from './frontmatter'
import { changeActionLabel, diffRows, diffStats } from './diff'
import { mainClaudeMdFile, sectionOrDefault, sectionStatus } from './sections'

describe('texto del editor', () => {
  it('quita BOM y CRLF para editar y los devuelve al guardar', () => {
    const content = BOM + 'a\r\nb\r\n'
    const { text, meta } = toEditorText(content)
    expect(text).toBe('a\nb\n')
    expect(fromEditorText(text, meta)).toBe(content)
    expect(fromEditorText('x\ny', { eol: '\n', bom: false })).toBe('x\ny')
  })

  it('JSON: vacío = {}, inválido con error, no objeto con error', () => {
    expect(parseJsonObject('')).toEqual({ ok: true, value: {} })
    expect(parseJsonObject('{"a":1}')).toEqual({ ok: true, value: { a: 1 } })
    expect(parseJsonObject('{').ok).toBe(false)
    expect(parseJsonObject('[1]').ok).toBe(false)
  })

  it('inserta en la selección', () => {
    expect(insertAtSelection('abcd', 1, 3, '  ')).toEqual({ text: 'a  d', cursor: 3 })
  })
})

describe('frontmatter de formularios', () => {
  it('parsea frontmatter y cuerpo', () => {
    const doc = parseMarkdownDoc('---\r\nname: x\r\ntools: [Read]\r\n---\r\nHola\r\n')
    expect(doc).toEqual({ ok: true, data: { name: 'x', tools: ['Read'] }, body: 'Hola\n', meta: { eol: '\r\n', bom: false } })
    if (doc.ok) expect(bodyForFile(doc.body, doc.meta)).toBe('Hola\r\n')
  })

  it('sin frontmatter: datos vacíos', () => {
    expect(parseMarkdownDoc('solo cuerpo')).toMatchObject({ ok: true, data: {}, body: 'solo cuerpo' })
  })

  it('YAML inválido o que no es un mapa: error, sin romperse', () => {
    expect(parseMarkdownDoc('---\nname: [x\n---\n').ok).toBe(false)
    expect(parseMarkdownDoc('---\n- a\n---\n').ok).toBe(false)
  })
})

describe('diff', () => {
  const diff = [
    { type: 'skip' as const, count: 1 },
    { type: 'context' as const, text: 'a', oldLine: 2, newLine: 2 },
    { type: 'remove' as const, text: 'b', oldLine: 3, newLine: null },
    { type: 'add' as const, text: 'c', oldLine: null, newLine: 3 },
    { type: 'add' as const, text: 'd', oldLine: null, newLine: 4 },
    { type: 'skip' as const, count: 12 }
  ]

  it('filas con números, marcas y tramos sin cambios', () => {
    const rows = diffRows(diff)
    expect(rows[0]?.text).toBe('… 1 línea sin cambios')
    expect(rows[2]).toEqual({ kind: 'remove', oldLine: '3', newLine: '', marker: '-', text: 'b' })
    expect(rows[3]?.marker).toBe('+')
    expect(rows[5]?.text).toBe('… 12 líneas sin cambios')
    expect(diffStats(diff)).toEqual({ added: 2, removed: 1 })
    expect(changeActionLabel('create')).toBe('nuevo')
  })
})

describe('secciones', () => {
  const overview: ProjectConfigOverview = {
    projectPath: '/p',
    claudeMd: [
      { file: 'CLAUDE.md', exists: false },
      { file: '.claude/CLAUDE.md', exists: true },
      { file: 'CLAUDE.local.md', exists: false }
    ],
    settings: [
      { scope: 'shared', exists: true, error: null },
      { scope: 'local', exists: false, error: null }
    ],
    orchestrator: null,
    agents: [],
    skills: [],
    mcp: { exists: true, error: null, servers: [{ name: 'a', kind: 'stdio', summary: 'x', config: {} }] },
    hooks: [],
    disabledHooks: []
  }

  it('estado de cada sección', () => {
    expect(sectionStatus('claudeMd', overview).text).toBe('.claude/CLAUDE.md ✓')
    expect(sectionStatus('orchestrator', overview)).toEqual({ text: 'no existe', tone: 'empty' })
    expect(sectionStatus('mcp', overview).text).toBe('1 servidor')
    expect(sectionStatus('limits', overview).text).toBe('settings.json')
    expect(sectionStatus('agents', overview).text).toBe('ninguno')
  })

  it('CLAUDE.md principal y sección por defecto', () => {
    expect(mainClaudeMdFile(overview)).toBe('.claude/CLAUDE.md')
    expect(mainClaudeMdFile(null)).toBe('CLAUDE.md')
    expect(sectionOrDefault('nope')).toBe('claudeMd')
    expect(sectionOrDefault('mcp')).toBe('mcp')
  })
})
