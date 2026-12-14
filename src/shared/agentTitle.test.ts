import { describe, expect, it } from 'vitest'
import {
  AUTO_TITLE_MAX_UPDATES,
  compressTitle,
  isDefaultAgentTitle,
  launchTitleSource,
  nextAutoTitle,
  titleSourceOf
} from './agentTitle'

describe('compressTitle', () => {
  it('se queda con 2-3 palabras con contenido, en su orden y la primera en mayúscula', () => {
    expect(compressTitle('Cambios de UI en Foco y Terminales')).toBe('Cambios UI Foco')
    expect(compressTitle('Añadir login con GitHub y revisar ciberseguridad')).toBe('Login GitHub ciberseguridad')
    expect(compressTitle('Fix the login bug in GitHub OAuth flow')).toBe('Login bug GitHub')
    expect(compressTitle('Refactor auth middleware')).toBe('Auth middleware')
  })

  it('conserva siglas y nombres propios tal cual', () => {
    expect(compressTitle('revisar la API de Supabase')).toBe('API Supabase')
    expect(compressTitle('Set up CI for Node.js e2e tests')).toBe('CI Node.js e2e')
  })

  it('con una sola palabra con contenido, la completa con el verbo que haya', () => {
    expect(compressTitle('Arreglar el login')).toBe('Arreglar login')
    expect(compressTitle('Fix tests')).toBe('Fix tests')
  })

  it('nunca más de 3 palabras; sin tema, null', () => {
    expect(compressTitle('Dashboard métricas usuarios ventas región')?.split(' ')).toHaveLength(3)
    expect(compressTitle('hola')).toBeNull()
    expect(compressTitle('y de la con')).toBeNull()
    expect(compressTitle('')).toBeNull()
  })
})

describe('origen del título', () => {
  it('«Agente N» es automático; lo demás, del usuario (migración de registros sin titleSource)', () => {
    expect(isDefaultAgentTitle('Agente 3')).toBe(true)
    expect(isDefaultAgentTitle('Agente 3b')).toBe(false)
    expect(titleSourceOf({ title: 'Agente 12' })).toBe('auto')
    expect(titleSourceOf({ title: 'Mi agente' })).toBe('user')
    expect(titleSourceOf({ title: 'Agente 1', titleSource: 'user' })).toBe('user')
    expect(titleSourceOf({ title: 'login-github', titleSource: 'auto' })).toBe('auto')
  })

  it('al lanzar: automático si lo pide la app o es «Agente N»', () => {
    expect(launchTitleSource({ title: 'login-github', autoTitle: true })).toBe('auto')
    expect(launchTitleSource({ title: 'Agente 2' })).toBe('auto')
    expect(launchTitleSource({ title: 'Revisión home' })).toBe('user')
    expect(launchTitleSource({ title: 'Revisión home', autoTitle: false })).toBe('user')
  })
})

describe('nextAutoTitle', () => {
  it('fija el primer título y lo refina una vez tras el segundo mensaje; después, fijo', () => {
    const first = nextAutoTitle({ title: 'Agente 1' }, 'Cambios de UI en Foco', false)
    expect(first).toEqual({ title: 'Cambios UI Foco', autoTitleCount: 1 })
    const state = { title: 'Cambios UI Foco', titleSource: 'auto' as const, autoTitleCount: 1 }
    expect(nextAutoTitle(state, 'Rediseño de Ajustes', false)).toBeNull()
    const second = nextAutoTitle(state, 'Rediseño de Ajustes', true)
    expect(second).toEqual({ title: 'Rediseño Ajustes', autoTitleCount: AUTO_TITLE_MAX_UPDATES })
    expect(nextAutoTitle({ ...state, ...second }, 'Otra cosa distinta', true)).toBeNull()
  })

  it('nunca toca un nombre del usuario', () => {
    expect(nextAutoTitle({ title: 'Mi agente' }, 'Cambios de UI', false)).toBeNull()
    expect(nextAutoTitle({ title: 'Agente 1', titleSource: 'user' }, 'Cambios de UI', false)).toBeNull()
  })

  it('sin tema o con el mismo título no gasta el cambio', () => {
    expect(nextAutoTitle({ title: 'Agente 1' }, 'hola', false)).toBeNull()
    expect(nextAutoTitle({ title: 'Cambios UI', titleSource: 'auto' }, 'Cambios de UI', false)).toBeNull()
  })
})
