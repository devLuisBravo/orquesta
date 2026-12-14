import { describe, expect, it } from 'vitest'
import { nextMounted, sameList } from './terminalMounts'

const all = (): boolean => true

describe('nextMounted', () => {
  it('monta las que se ven, en su orden', () => {
    expect(nextMounted([], ['agent:a', 'agent:b'], all)).toEqual(['agent:a', 'agent:b'])
  })

  it('las de antes quedan detrás, de la más reciente a la más vieja, como mucho max', () => {
    const before = ['agent:a', 'agent:b', 'agent:c', 'agent:d', 'agent:e']
    expect(nextMounted(before, ['agent:x'], all, 3)).toEqual(['agent:x', 'agent:a', 'agent:b', 'agent:c'])
  })

  it('una que se vuelve a ver sube arriba sin repetirse', () => {
    expect(nextMounted(['agent:a', 'agent:b', 'agent:c'], ['agent:c'], all)).toEqual(['agent:c', 'agent:a', 'agent:b'])
  })

  it('las que ya no existen salen, también de las que se ven', () => {
    const exists = (key: string): boolean => key !== 'agent:b' && key !== 'server:s'
    expect(nextMounted(['agent:a', 'agent:b'], ['server:s', 'agent:c'], exists)).toEqual(['agent:c', 'agent:a'])
  })

  it('las que se ven no cuentan para el máximo', () => {
    const shown = ['agent:1', 'agent:2', 'agent:3', 'agent:4', 'agent:5', 'agent:6']
    expect(nextMounted(['agent:x', 'agent:y'], shown, all, 1)).toEqual([...shown, 'agent:x'])
  })
})

describe('sameList', () => {
  it('compara orden y contenido', () => {
    expect(sameList(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameList(['a', 'b'], ['b', 'a'])).toBe(false)
    expect(sameList(['a'], ['a', 'b'])).toBe(false)
  })
})
