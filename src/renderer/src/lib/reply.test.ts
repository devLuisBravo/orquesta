import { describe, expect, it } from 'vitest'
import { replyInput, replyText } from './reply'

describe('replyText', () => {
  it('recorta y normaliza los saltos de línea', () => {
    expect(replyText('  hola  ')).toBe('hola')
    expect(replyText('a\r\nb\rc')).toBe('a\nb\nc')
  })

  it('quita los caracteres de control salvo salto y tabulador', () => {
    expect(replyText('a\x1b[31mb\x07c\x7f')).toBe('a[31mbc')
    expect(replyText('a\tb')).toBe('a\tb')
  })

  it('null si queda vacío', () => {
    expect(replyText('')).toBeNull()
    expect(replyText(' \n\t ')).toBeNull()
    expect(replyText('\x1b')).toBeNull()
  })
})

describe('replyInput', () => {
  it('una línea va tal cual', () => {
    expect(replyInput('Sí, adelante')).toBe('Sí, adelante')
  })

  it('con saltos de línea o tabuladores, como pegado', () => {
    expect(replyInput('uno\ndos')).toBe('\x1b[200~uno\ndos\x1b[201~')
    expect(replyInput('a\tb')).toBe('\x1b[200~a\tb\x1b[201~')
  })

  it('no deja colar un fin de pegado escrito a mano', () => {
    expect(replyInput('x\x1b[201~y\nz')).toBe('\x1b[200~x[201~y\nz\x1b[201~')
  })

  it('null si no hay nada', () => {
    expect(replyInput('   ')).toBeNull()
  })
})
