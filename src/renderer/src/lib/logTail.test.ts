import { describe, expect, it } from 'vitest'
import { appendLog, cleanLine, EMPTY_TAIL, stripAnsi, visibleLines } from './logTail'

describe('stripAnsi y cleanLine', () => {
  it('quita colores, OSC y controles', () => {
    expect(stripAnsi('\x1b[32mready\x1b[0m in 300ms')).toBe('ready in 300ms')
    expect(stripAnsi('\x1b]0;title\x07hola')).toBe('hola')
    expect(cleanLine('a\tb\x07  ')).toBe('a  b')
  })

  it('con \\r se queda lo último pintado', () => {
    expect(cleanLine('10%\r50%\r100%')).toBe('100%')
    expect(cleanLine('línea\r')).toBe('línea')
  })
})

describe('appendLog', () => {
  it('trocea en líneas, acepta CRLF y descarta vacías', () => {
    const tail = appendLog(EMPTY_TAIL, 'uno\r\n\r\ndos\nmedia')
    expect(tail.lines).toEqual(['uno', 'dos'])
    expect(tail.partial).toBe('media')
    expect(visibleLines(tail)).toEqual(['uno', 'dos', 'media'])
  })

  it('une la línea a medias con el siguiente trozo (también un ANSI cortado)', () => {
    let tail = appendLog(EMPTY_TAIL, 'Local: \x1b[3')
    tail = appendLog(tail, '6mhttp://localhost:3000\x1b[0m\n')
    expect(tail.lines).toEqual(['Local: http://localhost:3000'])
    expect(tail.partial).toBe('')
  })

  it('se queda con las últimas 6', () => {
    const text = Array.from({ length: 10 }, (_, i) => `l${i}`).join('\n') + '\n'
    expect(appendLog(EMPTY_TAIL, text).lines).toEqual(['l4', 'l5', 'l6', 'l7', 'l8', 'l9'])
    expect(visibleLines(appendLog(EMPTY_TAIL, text + 'x'))).toEqual(['l5', 'l6', 'l7', 'l8', 'l9', 'x'])
  })

  it('la línea a medias no crece sin límite', () => {
    expect(appendLog(EMPTY_TAIL, 'x'.repeat(10_000)).partial.length).toBe(4000)
  })
})

describe('appendLog con ConPTY', () => {
  it('un salto por posición del cursor separa las líneas', () => {
    const t = appendLog({ lines: [], partial: '' }, '> node server.js\x1b[3;1H[server] arrancando…\n')
    expect(t.lines).toEqual(['> node server.js', '[server] arrancando…'])
  })
})
