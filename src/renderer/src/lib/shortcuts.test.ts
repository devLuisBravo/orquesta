import { describe, expect, it } from 'vitest'
import { matchShortcut, type KeyLike } from './shortcuts'

function key(k: string, code: string, mods: Partial<KeyLike> = {}): KeyLike {
  return { key: k, code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods }
}

describe('matchShortcut en Windows y Linux', () => {
  const ctrl = { ctrlKey: true }
  const ctrlShift = { ctrlKey: true, shiftKey: true }

  it('Ctrl+Mayús+N, W y D', () => {
    expect(matchShortcut(key('N', 'KeyN', ctrlShift), false)).toEqual({ type: 'new-agent' })
    expect(matchShortcut(key('W', 'KeyW', ctrlShift), false)).toEqual({ type: 'close-agent' })
    expect(matchShortcut(key('D', 'KeyD', ctrlShift), false)).toEqual({ type: 'open-beside' })
  })

  it('deja Ctrl+N, Ctrl+W y Ctrl+D a la terminal', () => {
    expect(matchShortcut(key('n', 'KeyN', ctrl), false)).toBeNull()
    expect(matchShortcut(key('w', 'KeyW', ctrl), false)).toBeNull()
    expect(matchShortcut(key('d', 'KeyD', ctrl), false)).toBeNull()
  })

  it('Ctrl+1…9 sin Mayús', () => {
    expect(matchShortcut(key('1', 'Digit1', ctrl), false)).toEqual({ type: 'agent-n', index: 0 })
    expect(matchShortcut(key('9', 'Digit9', ctrl), false)).toEqual({ type: 'agent-n', index: 8 })
    expect(matchShortcut(key('!', 'Digit1', ctrlShift), false)).toBeNull()
    expect(matchShortcut(key('0', 'Digit0', ctrl), false)).toBeNull()
  })

  it('Ctrl+, abre los ajustes', () => {
    expect(matchShortcut(key(',', 'Comma', ctrl), false)).toEqual({ type: 'project-settings' })
  })

  it('sin Ctrl, con Alt o con Cmd no es atajo', () => {
    expect(matchShortcut(key('N', 'KeyN', { shiftKey: true }), false)).toBeNull()
    expect(matchShortcut(key('N', 'KeyN', { ...ctrlShift, altKey: true }), false)).toBeNull()
    expect(matchShortcut(key('1', 'Digit1', { metaKey: true }), false)).toBeNull()
  })

  it('Ctrl+C y Ctrl+V siguen siendo de la terminal', () => {
    expect(matchShortcut(key('c', 'KeyC', ctrl), false)).toBeNull()
    expect(matchShortcut(key('v', 'KeyV', ctrl), false)).toBeNull()
  })
})

describe('matchShortcut en macOS', () => {
  const cmd = { metaKey: true }

  it('Cmd+N, W, D, 1 y ,', () => {
    expect(matchShortcut(key('n', 'KeyN', cmd), true)).toEqual({ type: 'new-agent' })
    expect(matchShortcut(key('w', 'KeyW', cmd), true)).toEqual({ type: 'close-agent' })
    expect(matchShortcut(key('d', 'KeyD', cmd), true)).toEqual({ type: 'open-beside' })
    expect(matchShortcut(key('2', 'Digit2', cmd), true)).toEqual({ type: 'agent-n', index: 1 })
    expect(matchShortcut(key(',', 'Comma', cmd), true)).toEqual({ type: 'project-settings' })
  })

  it('Ctrl no cuenta en macOS', () => {
    expect(matchShortcut(key('N', 'KeyN', { ctrlKey: true, shiftKey: true }), true)).toBeNull()
  })
})
