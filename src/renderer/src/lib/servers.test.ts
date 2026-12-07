import { describe, expect, it } from 'vitest'
import { isServerActive, projectServerState, serverUnreachableText } from './servers'

describe('projectServerState', () => {
  it('nada sin servidores o con todos parados', () => {
    expect(projectServerState([])).toBeNull()
    expect(projectServerState(['stopped', 'stopping'])).toBeNull()
  })

  it('rojo > azul > verde', () => {
    expect(projectServerState(['up', 'error', 'starting'])).toBe('error')
    expect(projectServerState(['up', 'starting'])).toBe('starting')
    expect(projectServerState(['stopped', 'up'])).toBe('up')
  })

  it('activo = hay proceso', () => {
    expect(isServerActive('up')).toBe(true)
    expect(isServerActive('stopping')).toBe(true)
    expect(isServerActive('error')).toBe(false)
  })
})

describe('serverUnreachableText', () => {
  it('dice la máquina, la URL y cómo arrancarlo para que se vea desde fuera', () => {
    const text = serverUnreachableText('vps', 'http://vps.tail1234.ts.net:5173')
    expect(text).toContain('http://vps.tail1234.ts.net:5173')
    expect(text).toContain('escucha solo en localhost de «vps»')
    expect(text).toContain('--host 0.0.0.0')
  })
})
