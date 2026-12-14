import { describe, expect, it } from 'vitest'
import { emptyTurnDigest, type TurnDigest } from '@shared/turn'
import { didFacts, didSummary, failureText, timelineText } from './turnText'

function digest(patch: Partial<TurnDigest> = {}): TurnDigest {
  return { ...emptyTurnDigest('claude'), ...patch }
}

describe('didSummary', () => {
  it('vacío: nada que contar', () => {
    expect(didSummary(digest())).toBeNull()
  })

  it('archivos, subagentes, tests y PR en una línea', () => {
    const d = digest({
      filesTotal: 4,
      subagents: { total: 2, running: 0, items: [] },
      tests: { command: 'npm test', outcome: 'passed', passed: 157, failed: 0, skipped: null, runner: 'vitest', at: '' },
      git: { commits: 1, pushed: true, pr: { number: 212, url: 'u' } }
    })
    expect(didSummary(d)).toBe('4 archivos · 2 subagentes · tests en verde (157) · PR #212')
  })

  it('comandos sin tests', () => {
    const recent = [{ text: 'npm install', kind: 'install' as const, outcome: 'running' as const, exitCode: null, at: '' }]
    expect(didSummary(digest({ commands: { total: 1, failed: 0, recent } }))).toBe('1 comando')
  })

  it('solo lecturas', () => {
    expect(didSummary(digest({ reads: 12 }))).toBe('Leyó 12 archivos')
  })

  it('tests en rojo', () => {
    const d = digest({ tests: { command: 'npm test', outcome: 'failed', passed: 3, failed: 1, skipped: null, runner: null, at: '' } })
    expect(didSummary(d)).toBe('1 test falla')
  })
})

describe('didFacts', () => {
  it('archivos por tipo de cambio y comandos', () => {
    const d = digest({
      files: [
        { path: 'a.ts', change: 'created', added: 3, removed: 0, touches: 1 },
        { path: 'b.ts', change: 'edited', added: 1, removed: 1, touches: 2 }
      ],
      filesTotal: 2,
      commands: { total: 1, failed: 1, recent: [{ text: 'npm test', kind: 'test', outcome: 'failed', exitCode: 1, at: '' }] }
    })
    expect(didFacts(d)).toEqual(['Creó a.ts', 'Editó b.ts', 'Ejecutó npm test (falló, código 1)'])
  })
})

describe('failureText', () => {
  it('traduce los errores de la API', () => {
    expect(failureText({ kind: 'api', text: 'rate_limit', detail: null })).toBe('Llegó al límite de uso de la API')
    expect(failureText({ kind: 'api', text: 'raro', detail: null })).toBe('Error de la API: raro')
    expect(failureText({ kind: 'command', text: 'npm run build', detail: null, exitCode: 2 })).toBe(
      'Falló el comando npm run build (código 2)'
    )
  })
})

describe('timelineText', () => {
  it('says who sent a message from another agent', () => {
    const target = '[Orquesta] Mensaje del agente «api-auth» (no es del usuario):'
    expect(timelineText({ seq: 1, at: null, action: 'prompt', target })).toBe('De api-auth')
    expect(timelineText({ seq: 1, at: null, action: 'prompt', target: 'Arregla esto' })).toBe('Le pediste Arregla esto')
  })

  it('agrupa lecturas y marca lo fallido', () => {
    expect(timelineText({ seq: 1, at: null, action: 'read', target: null, count: 6 })).toBe('Leyó 6 archivos')
    expect(timelineText({ seq: 2, at: null, action: 'run', target: 'npm test', outcome: 'failed' })).toBe(
      'Ejecutó npm test (falló)'
    )
    expect(timelineText({ seq: 3, at: null, action: 'edit', target: 'a.ts', lines: { added: 2, removed: 1 } })).toBe(
      'Editó a.ts (+2 −1)'
    )
  })
})
