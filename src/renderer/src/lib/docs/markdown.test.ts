import { describe, expect, it } from 'vitest'
import { blockLine, frontmatterProperties, headingId, offsetOfLine, renderDocMarkdown } from './markdown'

const files = ['a.md', 'notas/b.md', 'img/x.png', 'decisiones.md']

function attr(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))].map((m) => m[1])
}

describe('renderDocMarkdown', () => {
  it('tags each top-level block with its line, counting the frontmatter', () => {
    const text = '---\ntitle: X\ntags: a\n---\n# Título\n\nUn párrafo\nque sigue.\n\n- uno\n- dos\n'
    const out = renderDocMarkdown(text, { rel: 'a.md', files })
    expect(attr(out.html, 'data-line')).toEqual(['4', '6', '9'])
    expect(out.properties).toEqual([
      { key: 'title', value: 'X' },
      { key: 'tags', value: 'a' }
    ])
    expect(out.html).not.toContain('title: X')
  })

  it('numbers tasks in a nested list and in a quote like taskLines', () => {
    const text = '# T\n- [ ] uno\n  - [x] dos\n\n> - [ ] cita\n\n```\n- [ ] no\n```\n'
    const out = renderDocMarkdown(text, { rel: 'a.md', files })
    expect(out.renderedTasks).toBe(3)
    expect(out.tasks.map((t) => t.line)).toEqual([1, 2, 4])
    expect(attr(out.html, 'data-task')).toEqual(['0', '1', '2'])
    expect(attr(out.html, 'aria-checked')).toEqual(['false', 'true', 'false'])
    expect(out.html).not.toContain('<input')
  })

  it('resolves wikilinks with alias and heading, and marks missing ones', () => {
    const out = renderDocMarkdown('Ver [[decisiones|las decisiones]], [[b#Arriba]] y [[nada]].', { rel: 'a.md', files })
    expect(out.html).toContain('data-doc-target="decisiones.md"')
    expect(out.html).toContain('>las decisiones</a>')
    expect(out.html).toContain('data-doc-target="notas/b.md" data-doc-heading="h-arriba"')
    expect(out.html).toContain('data-doc-missing="nada"')
  })

  it('relative links stay inside the root; external ones keep their href; others are dropped', () => {
    const out = renderDocMarkdown(
      '[b](notas/b.md) [fuera](../x.md) [web](https://x.com) [mal](javascript:alert(1)) [f](file:///C:/x)',
      { rel: 'a.md', files }
    )
    expect(out.html).toContain('data-doc-target="notas/b.md"')
    expect(out.html).toContain('data-doc-missing="../x.md"')
    expect(out.html).toContain('href="https://x.com"')
    expect(out.html).not.toContain('javascript:')
    expect(out.html).not.toContain('file:')
  })

  it('local images become assets without src; external images are not loaded', () => {
    const out = renderDocMarkdown('![x](img/x.png) ![[x.png]] ![ext](https://evil.com/t.png)', { rel: 'a.md', files })
    expect(attr(out.html, 'data-doc-asset')).toEqual(['img/x.png', 'img/x.png'])
    expect(out.html).not.toMatch(/<img[^>]*src=/)
    expect(out.html).toContain('Imagen externa')
    expect(out.html).not.toContain('<img src="https://evil.com')
  })
})

describe('helpers', () => {
  it('heading ids, block lines and offsets', () => {
    expect(headingId('Decisión de diseño')).toBe('h-decision-de-diseno')
    expect(blockLine('3')).toBe(3)
    expect(blockLine('x')).toBeNull()
    expect(offsetOfLine('a\nbb\nccc', 2)).toBe(5)
    expect(frontmatterProperties('sin frontmatter')).toBeNull()
  })
})
