import { describe, expect, it } from 'vitest'
import { doneSummary, stripMarkdown, summaryText, truncateText } from './summary'

describe('stripMarkdown', () => {
  it('quita encabezados, listas, énfasis, código y enlaces', () => {
    const md = '## Hecho\n\n- **Arreglado** el `build`\n- Ver [el PR](https://x.y/1)\n\n> nota _importante_'
    expect(stripMarkdown(md)).toBe('Hecho Arreglado el build Ver el PR nota importante')
  })

  it('deja el contenido de los bloques de código y no rompe snake_case', () => {
    expect(stripMarkdown('```ts\nconst a_b = 1\n```')).toBe('const a_b = 1')
    expect(stripMarkdown('usa my_var_name y 2*3*4')).toBe('usa my_var_name y 2*3*4')
  })
})

describe('truncateText', () => {
  it('no toca lo corto y recorta por palabra con …', () => {
    expect(truncateText('hola', 10)).toBe('hola')
    expect(truncateText('uno dos tres cuatro', 11)).toBe('uno dos…')
  })
})

describe('summaryText', () => {
  it('prefiere summary', () => {
    expect(summaryText({ summary: ' Hecho, **revisa** el PR ', lastMessage: 'largo' })).toBe('Hecho, revisa el PR')
  })

  it('si no, ~200 letras de lastMessage sin markdown', () => {
    const long = `# Título\n${'palabra '.repeat(60)}`
    const text = summaryText({ summary: null, lastMessage: long })
    expect(text?.startsWith('Título palabra')).toBe(true)
    expect(text?.endsWith('…')).toBe(true)
    expect((text ?? '').length).toBeLessThanOrEqual(201)
  })

  it('null sin nada', () => {
    expect(summaryText({ summary: null, lastMessage: null })).toBeNull()
    expect(summaryText({ summary: '  ', lastMessage: '  ' })).toBeNull()
  })
})

describe('doneSummary', () => {
  it('solo terminado', () => {
    const runtime = { summary: 'ok', lastMessage: null, status: 'running' as const }
    expect(doneSummary({ ...runtime, activity: 'done' })).toBe('ok')
    expect(doneSummary({ ...runtime, activity: 'working' })).toBeNull()
    expect(doneSummary({ ...runtime, activity: 'waiting' })).toBeNull()
    expect(doneSummary({ ...runtime, status: 'closed', activity: 'done' })).toBeNull()
  })
})
