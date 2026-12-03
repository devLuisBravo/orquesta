import { describe, expect, it } from 'vitest'
import { extractSummary, MAX_SUMMARY_LINE, parseHookPayload } from './payload'

describe('extractSummary', () => {
  it('línea «Resumen:» sin el prefijo', () => {
    expect(extractSummary('He cambiado el login.\n\nResumen: login listo; revisa el PR.')).toBe('login listo; revisa el PR.')
  })

  it('sin distinguir mayúsculas, y también Summary y TL;DR', () => {
    expect(extractSummary('RESUMEN: hecho')).toBe('hecho')
    expect(extractSummary('texto\nsummary: done')).toBe('done')
    expect(extractSummary('texto\nTL;DR: corto')).toBe('corto')
    expect(extractSummary('texto\ntldr: corto')).toBe('corto')
  })

  it('markdown y viñetas', () => {
    expect(extractSummary('x\n**Resumen:** tests en verde.')).toBe('tests en verde.')
    expect(extractSummary('x\n**Resumen**: tests en verde.')).toBe('tests en verde.')
    expect(extractSummary('x\n**Resumen: tests en verde.**')).toBe('tests en verde.')
    expect(extractSummary('x\n- Resumen: con viñeta')).toBe('con viñeta')
    expect(extractSummary('x\n* **Resumen:** con viñeta y negrita')).toBe('con viñeta y negrita')
    expect(extractSummary('x\r\n  Resumen:   con espacios  \r\n')).toBe('con espacios')
  })

  it('si hay varias, la última', () => {
    expect(extractSummary('Resumen: primera\nmás texto\nResumen: última')).toBe('última')
  })

  it('null sin línea, vacía o con la palabra en medio de una frase', () => {
    expect(extractSummary(null)).toBeNull()
    expect(extractSummary('')).toBeNull()
    expect(extractSummary('Nada que resumir.')).toBeNull()
    expect(extractSummary('Resumen:   ')).toBeNull()
    expect(extractSummary('En resumen: no cuenta')).toBeNull()
    expect(extractSummary('Resumenes: no cuenta')).toBeNull()
  })

  it('recortada a 300 caracteres', () => {
    const s = extractSummary(`Resumen: ${'a'.repeat(1000)}`)
    expect(s).toHaveLength(MAX_SUMMARY_LINE)
    expect(s?.endsWith('…')).toBe(true)
  })
})

describe('parseHookPayload: last_assistant_message', () => {
  it('de Stop, recortado a 8000 caracteres; si no es texto, null', () => {
    expect(parseHookPayload({ last_assistant_message: 'Hecho.\nResumen: ok' }).lastAssistantMessage).toBe('Hecho.\nResumen: ok')
    expect(parseHookPayload({ last_assistant_message: 'x'.repeat(20_000) }).lastAssistantMessage).toHaveLength(8000)
    expect(parseHookPayload({ last_assistant_message: 42 }).lastAssistantMessage).toBeNull()
    expect(parseHookPayload({ last_assistant_message: '   ' }).lastAssistantMessage).toBeNull()
  })
})
