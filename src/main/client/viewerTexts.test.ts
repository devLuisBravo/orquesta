import { describe, expect, it } from 'vitest'
import { backgroundNoticeText, liveWorkSummary, restartPromptText, stopMachineText } from './viewerTexts'

describe('textos del visor', () => {
  it('resumen del trabajo vivo', () => {
    expect(liveWorkSummary({ agents: 2, servers: 1 })).toBe('2 agentes y 1 servidor')
    expect(liveWorkSummary({ agents: 1, servers: 0 })).toBe('1 agente')
    expect(liveWorkSummary({ agents: 0, servers: 3 })).toBe('3 servidores')
    expect(liveWorkSummary({ agents: 0, servers: 0 })).toBe('')
  })

  it('«Parar este equipo» dice cuántos agentes y servidores se cierran', () => {
    expect(stopMachineText({ agents: 3, servers: 2 }).message).toBe('Se cerrarán 3 agentes y 2 servidores de este equipo.')
  })

  it('aviso al cerrar con trabajo vivo', () => {
    const one = backgroundNoticeText({ agents: 1, servers: 0 })
    expect(one.message).toBe('Tus agentes siguen trabajando en segundo plano')
    expect(one.detail).toMatch(/^1 agente sigue en marcha\./)
    expect(backgroundNoticeText({ agents: 2, servers: 1 }).detail).toMatch(/^2 agentes y 1 servidor siguen en marcha\./)
  })

  it('anfitrión de otra versión: «Más tarde» solo si se le puede hablar', () => {
    const later = restartPromptText({ incompatible: false, liveWork: { agents: 2, servers: 0 } })
    expect(later.message).toBe('El anfitrión de este equipo es de otra versión')
    expect(later.detail).toContain('Tiene 2 agentes en marcha.')
    expect(later.buttons).toEqual(['Reiniciarlo ahora', 'Más tarde'])
    expect(later.choices).toEqual(['restart', 'later'])
    expect(restartPromptText({ incompatible: false, liveWork: null }).detail).toContain('No se pudo saber')
    const incompatible = restartPromptText({ incompatible: true, liveWork: null })
    expect(incompatible.buttons).toEqual(['Reiniciarlo ahora', 'Salir'])
    expect(incompatible.choices).toEqual(['restart', 'quit'])
  })
})
