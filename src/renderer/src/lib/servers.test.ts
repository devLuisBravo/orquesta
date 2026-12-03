import { describe, expect, it } from 'vitest'
import { isServerActive, projectServerState } from './servers'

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
