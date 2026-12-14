import { describe, expect, it } from 'vitest'
import { allowedWhileTyping, isTextField, matchShortcut, shortcutList, toggleCenterKeys, type KeyLike } from './shortcuts'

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

  it('Ctrl+1/2/3/4 cambian de vista; Ctrl+5…9 no son atajo', () => {
    expect(matchShortcut(key('1', 'Digit1', ctrl), false)).toEqual({ type: 'view', mode: 'focus' })
    expect(matchShortcut(key('2', 'Digit2', ctrl), false)).toEqual({ type: 'view', mode: 'agents' })
    expect(matchShortcut(key('3', 'Digit3', ctrl), false)).toEqual({ type: 'view', mode: 'terminals' })
    expect(matchShortcut(key('4', 'Digit4', ctrl), false)).toEqual({ type: 'view', mode: 'docs' })
    expect(matchShortcut(key('5', 'Digit5', ctrl), false)).toBeNull()
    expect(matchShortcut(key('0', 'Digit0', ctrl), false)).toBeNull()
  })

  it('Ctrl+Mayús+1…9 van al agente N (por el código de la tecla)', () => {
    expect(matchShortcut(key('!', 'Digit1', ctrlShift), false)).toEqual({ type: 'agent-n', index: 0 })
    expect(matchShortcut(key('(', 'Digit9', ctrlShift), false)).toEqual({ type: 'agent-n', index: 8 })
    expect(matchShortcut(key('=', 'Digit0', ctrlShift), false)).toBeNull()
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
    expect(matchShortcut(key('2', 'Digit2', cmd), true)).toEqual({ type: 'view', mode: 'agents' })
    expect(matchShortcut(key('2', 'Digit2', { metaKey: true, shiftKey: true }), true)).toEqual({ type: 'agent-n', index: 1 })
    expect(matchShortcut(key(',', 'Comma', cmd), true)).toEqual({ type: 'project-settings' })
  })

  it('Ctrl no cuenta en macOS', () => {
    expect(matchShortcut(key('N', 'KeyN', { ctrlKey: true, shiftKey: true }), true)).toBeNull()
  })
})

describe('isTextField y allowedWhileTyping', () => {
  const cls = (...names: string[]): { contains(name: string): boolean } => ({ contains: (n) => names.includes(n) })

  it('reconoce los campos de texto, pero no la terminal', () => {
    expect(isTextField({ tagName: 'INPUT', classList: cls() })).toBe(true)
    expect(isTextField({ tagName: 'textarea', classList: cls() })).toBe(true)
    expect(isTextField({ tagName: 'SELECT', classList: cls() })).toBe(true)
    expect(isTextField({ tagName: 'DIV', isContentEditable: true, classList: cls() })).toBe(true)
    expect(isTextField({ tagName: 'TEXTAREA', classList: cls('xterm-helper-textarea') })).toBe(false)
    expect(isTextField({ tagName: 'BUTTON', classList: cls() })).toBe(false)
    expect(isTextField(null)).toBe(false)
  })

  it('mientras se escribe solo vale Ctrl+,', () => {
    expect(allowedWhileTyping({ type: 'project-settings' })).toBe(true)
    expect(allowedWhileTyping({ type: 'new-agent' })).toBe(false)
    expect(allowedWhileTyping({ type: 'agent-n', index: 0 })).toBe(false)
    expect(allowedWhileTyping({ type: 'close-agent' })).toBe(false)
    expect(allowedWhileTyping({ type: 'open-beside' })).toBe(false)
  })
})

describe('atajo «siguiente que me necesita»', () => {
  it('Ctrl+Mayús+J en Windows y Linux; Ctrl+J sigue siendo de la terminal', () => {
    expect(matchShortcut(key('J', 'KeyJ', { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: 'next-pending' })
    expect(matchShortcut(key('j', 'KeyJ', { ctrlKey: true }), false)).toBeNull()
  })

  it('Cmd+J en macOS', () => {
    expect(matchShortcut(key('j', 'KeyJ', { metaKey: true }), true)).toEqual({ type: 'next-pending' })
  })

  it('sale en la ayuda de atajos', () => {
    expect(shortcutList(false).some((s) => s.keys === 'Ctrl+Mayús+J')).toBe(true)
    expect(shortcutList(true).some((s) => s.keys === '⌘J')).toBe(true)
  })
})

describe('atajo «Terminales | Agentes»', () => {
  it('Ctrl+Mayús+A en Windows y Linux; Ctrl+A sigue siendo de la terminal', () => {
    expect(matchShortcut(key('A', 'KeyA', { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: 'toggle-center' })
    expect(matchShortcut(key('a', 'KeyA', { ctrlKey: true }), false)).toBeNull()
  })

  it('Cmd+Mayús+A en macOS; Cmd+A (seleccionar todo) no', () => {
    expect(matchShortcut(key('a', 'KeyA', { metaKey: true, shiftKey: true }), true)).toEqual({ type: 'toggle-center' })
    expect(matchShortcut(key('a', 'KeyA', { metaKey: true }), true)).toBeNull()
  })

  it('vale también mientras se escribe en un campo', () => {
    expect(allowedWhileTyping({ type: 'toggle-center' })).toBe(true)
  })

  it('sale en la ayuda de atajos', () => {
    expect(toggleCenterKeys(false)).toBe('Ctrl+Mayús+A')
    expect(toggleCenterKeys(true)).toBe('⌘⇧A')
    expect(shortcutList(false).some((s) => s.keys === 'Ctrl+Mayús+A')).toBe(true)
    expect(shortcutList(true).some((s) => s.keys === '⌘⇧A')).toBe(true)
  })
})
