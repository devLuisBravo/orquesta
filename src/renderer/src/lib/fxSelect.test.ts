import { describe, expect, it } from 'vitest'
import { edgeOption, stepOption, typeahead } from './fxSelect'

const opts = [{ label: 'Opus' }, { label: 'Sonnet', disabled: true }, { label: 'Haiku' }, { label: 'Ópera' }]

describe('stepOption y edgeOption', () => {
  it('salta las desactivadas y no da la vuelta', () => {
    expect(stepOption(opts, 0, 1)).toBe(2)
    expect(stepOption(opts, 2, -1)).toBe(0)
    expect(stepOption(opts, 3, 1)).toBe(3)
    expect(stepOption(opts, 0, -1)).toBe(0)
  })
  it('primera y última activables', () => {
    expect(edgeOption(opts, 'first')).toBe(0)
    expect(edgeOption(opts, 'last')).toBe(3)
    expect(edgeOption([{ label: 'x', disabled: true }], 'first')).toBe(-1)
  })
})

describe('typeahead', () => {
  it('salta a la que empieza por lo tecleado, sin tildes y sin las desactivadas', () => {
    expect(typeahead(opts, 'h', 0)).toBe(2)
    expect(typeahead(opts, 's', 0)).toBe(-1)
    expect(typeahead(opts, 'ope', 0)).toBe(3)
  })
  it('una letra repetida recorre las que empiezan por ella', () => {
    expect(typeahead(opts, 'o', 0)).toBe(3)
    expect(typeahead(opts, 'oo', 3)).toBe(0)
  })
  it('sin coincidencias, -1', () => {
    expect(typeahead(opts, 'zz', 0)).toBe(-1)
    expect(typeahead(opts, '', 0)).toBe(-1)
  })
})
