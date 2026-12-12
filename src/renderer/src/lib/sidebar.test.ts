import { describe, expect, it } from 'vitest'
import {
  attentionCount,
  attentionKey,
  attentionOf,
  attentionText,
  attentionTone,
  NO_ATTENTION,
  parseAttentionKey,
  sumAttention
} from './sidebar'

describe('attentionOf', () => {
  it('solo cuentan «te necesita» y «error»', () => {
    expect(attentionOf(['needs-input', 'failed', 'needs-input'])).toEqual({ needs: 2, errors: 1 })
    expect(attentionOf(['done', 'working', 'waiting', 'seen', 'idle', 'closing', 'closed'])).toBe(NO_ATTENTION)
    expect(attentionOf([])).toBe(NO_ATTENTION)
  })
})

describe('sumAttention y attentionCount', () => {
  it('suma los avisos de varios grupos', () => {
    const total = sumAttention([
      { needs: 1, errors: 0 },
      { needs: 0, errors: 2 },
      NO_ATTENTION
    ])
    expect(total).toEqual({ needs: 1, errors: 2 })
    expect(attentionCount(total)).toBe(3)
    expect(sumAttention([NO_ATTENTION])).toBe(NO_ATTENTION)
  })
})

describe('attentionTone', () => {
  it('naranja si alguno te necesita; rojo si solo hay errores; nada si no hay avisos', () => {
    expect(attentionTone({ needs: 1, errors: 3 })).toBe('needs')
    expect(attentionTone({ needs: 0, errors: 1 })).toBe('error')
    expect(attentionTone(NO_ATTENTION)).toBeNull()
  })
})

describe('attentionText', () => {
  it('dice cuántos y de qué tipo', () => {
    expect(attentionText({ needs: 1, errors: 0 })).toBe('1 agente te necesita')
    expect(attentionText({ needs: 2, errors: 0 })).toBe('2 agentes te necesitan')
    expect(attentionText({ needs: 0, errors: 1 })).toBe('1 agente con error')
    expect(attentionText({ needs: 0, errors: 3 })).toBe('3 agentes con error')
    expect(attentionText({ needs: 1, errors: 2 })).toBe('1 te necesita · 2 con error')
    expect(attentionText({ needs: 2, errors: 1 })).toBe('2 te necesitan · 1 con error')
    expect(attentionText(NO_ATTENTION)).toBe('')
  })
})

describe('attentionKey', () => {
  it('va y vuelve', () => {
    expect(parseAttentionKey(attentionKey({ needs: 2, errors: 1 }))).toEqual({ needs: 2, errors: 1 })
    expect(parseAttentionKey(attentionKey(NO_ATTENTION))).toBe(NO_ATTENTION)
    expect(parseAttentionKey(undefined)).toBe(NO_ATTENTION)
    expect(parseAttentionKey('x|y')).toBe(NO_ATTENTION)
  })
})
