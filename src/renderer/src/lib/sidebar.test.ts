import { describe, expect, it } from 'vitest'
import {
  type Attention,
  attentionCount,
  attentionKey,
  attentionOf,
  attentionText,
  attentionTone,
  dotToneOf,
  NO_ATTENTION,
  parseAttentionKey,
  sumAttention
} from './sidebar'

describe('attentionOf', () => {
  it('solo cuentan «te necesita» y «error»', () => {
    expect(attentionOf(['needs-input', 'failed', 'needs-input'])).toEqual({ needs: 2, errors: 1, dot: 'error' })
    expect(attentionOf(['seen', 'idle', 'closing', 'closed'])).toBe(NO_ATTENTION)
    expect(attentionOf(['done', 'working'])).toEqual({ needs: 0, errors: 0, dot: 'done' })
    expect(attentionOf([])).toBe(NO_ATTENTION)
  })
})

describe('sumAttention y attentionCount', () => {
  it('suma los avisos de varios grupos', () => {
    const total = sumAttention([
      { needs: 1, errors: 0, dot: 'needs' },
      { needs: 0, errors: 2, dot: 'work' },
      NO_ATTENTION
    ])
    expect(total).toEqual({ needs: 1, errors: 2, dot: 'needs' })
    expect(attentionCount(total)).toBe(3)
    expect(sumAttention([NO_ATTENTION])).toBe(NO_ATTENTION)
    expect(sumAttention([attentionOf(['working']), attentionOf(['done'])]).dot).toBe('done')
  })
})

describe('attentionTone', () => {
  it('naranja si alguno te necesita; rojo si solo hay errores; nada si no hay avisos', () => {
    expect(attentionTone({ needs: 1, errors: 3, dot: 'error' })).toBe('needs')
    expect(attentionTone({ needs: 0, errors: 1, dot: 'error' })).toBe('error')
    expect(attentionTone(NO_ATTENTION)).toBeNull()
  })
})

describe('attentionText', () => {
  it('dice cuántos y de qué tipo', () => {
    expect(attentionText({ needs: 1, errors: 0, dot: null })).toBe('1 agente te necesita')
    expect(attentionText({ needs: 2, errors: 0, dot: null })).toBe('2 agentes te necesitan')
    expect(attentionText({ needs: 0, errors: 1, dot: null })).toBe('1 agente con error')
    expect(attentionText({ needs: 0, errors: 3, dot: null })).toBe('3 agentes con error')
    expect(attentionText({ needs: 1, errors: 2, dot: null })).toBe('1 te necesita · 2 con error')
    expect(attentionText({ needs: 2, errors: 1, dot: null })).toBe('2 te necesitan · 1 con error')
    expect(attentionText(NO_ATTENTION)).toBe('')
  })
})

describe('attentionKey', () => {
  it('va y vuelve', () => {
    const full: Attention = { needs: 2, errors: 1, dot: 'error' }
    expect(attentionKey(full)).toBe('2|1|error')
    expect(parseAttentionKey(attentionKey(full))).toEqual(full)
    expect(parseAttentionKey(attentionKey(attentionOf(['working'])))).toEqual({ needs: 0, errors: 0, dot: 'work' })
    expect(parseAttentionKey('0|0|nope')).toBe(NO_ATTENTION)
    expect(parseAttentionKey(attentionKey(NO_ATTENTION))).toBe(NO_ATTENTION)
    expect(parseAttentionKey(undefined)).toBe(NO_ATTENTION)
    expect(parseAttentionKey('x|y')).toBe(NO_ATTENTION)
  })
})

describe('dotToneOf', () => {
  it('manda el más prioritario: error, te necesita, listo, trabajando', () => {
    expect(dotToneOf(['working', 'done', 'needs-input', 'failed'])).toBe('error')
    expect(dotToneOf(['working', 'done', 'needs-input'])).toBe('needs')
    expect(dotToneOf(['working', 'done'])).toBe('done')
    expect(dotToneOf(['working', 'seen'])).toBe('work')
    expect(dotToneOf(['waiting', 'idle'])).toBe('wait')
    expect(dotToneOf(['working', 'waiting'])).toBe('work')
  })
  it('seen, idle y cerrados no encienden nada', () => {
    expect(dotToneOf(['seen', 'idle', 'closing', 'closed'])).toBeNull()
    expect(dotToneOf([])).toBeNull()
  })
})
