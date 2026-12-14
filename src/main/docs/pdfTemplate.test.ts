import { describe, expect, it } from 'vitest'
import { DEFAULT_DOCS_FONT } from '@shared/docs'
import { PDF_CSP, pdfHtml, safeFileName, stripActive } from './pdfTemplate'

describe('pdf template', () => {
  it('loads nothing external: strict CSP and no active content', () => {
    const html = pdfHtml({
      title: 'Nota <x>',
      font: DEFAULT_DOCS_FONT,
      html:
        '<p onclick="x()">hola</p><script>alert(1)</script><img src="https://evil/x.png"><img src="data:image/png;base64,AAA">' +
        '<a href="javascript:alert(1)">a</a><a href="https://ok.com">b</a><iframe src="https://e"></iframe><link rel="stylesheet" href="https://e/x.css">'
    })
    expect(html).toContain(`content="${PDF_CSP}"`)
    expect(html).toContain("default-src 'none'")
    expect(html).not.toMatch(/<script|onclick|javascript:|<iframe|<link|https:\/\/evil|https:\/\/e\//)
    expect(html).toContain('src="data:image/png;base64,AAA"')
    expect(html).toContain('href="https://ok.com"')
    expect(html).toContain('<title>Nota &lt;x&gt;</title>')
  })

  it('keeps plain markup', () => {
    expect(stripActive('<h1 id="a">T</h1><ul><li>x</li></ul>')).toBe('<h1 id="a">T</h1><ul><li>x</li></ul>')
  })

  it('makes safe file names', () => {
    expect(safeFileName('a/b:c.md', 'pdf')).toBe('a_b_c.pdf')
    expect(safeFileName('', 'md')).toBe('nota.md')
  })
})
