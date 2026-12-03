import { describe, expect, it } from 'vitest'
import type { AgentActivity, AgentStatus } from '@shared/types'
import {
  formatElapsed,
  mostUrgentState,
  needsInputCount,
  stateLabel,
  visibleState,
  waitingDetail
} from './agentState'
import { accountLabel, errorBanner, formatTokens, installCommand, visibleTokens } from './format'

const rt = (status: AgentStatus, activity: AgentActivity = 'idle') => ({ status, activity })

describe('visibleState', () => {
  it('el proceso manda sobre la actividad', () => {
    expect(visibleState(rt('closed', 'working'))).toBe('closed')
    expect(visibleState(rt('closing', 'needs-input'))).toBe('closing')
    expect(visibleState(rt('error', 'done'))).toBe('failed')
  })

  it('vivo: se pinta la actividad', () => {
    for (const a of ['idle', 'working', 'waiting', 'needs-input', 'done', 'failed'] as const) {
      expect(visibleState(rt('running', a))).toBe(a)
    }
  })
})

describe('mostUrgentState', () => {
  it('naranja > rojo > azul > verde > gris', () => {
    expect(mostUrgentState(['done', 'working', 'needs-input', 'failed', 'idle'])).toBe('needs-input')
    expect(mostUrgentState(['done', 'working', 'failed'])).toBe('failed')
    expect(mostUrgentState(['done', 'idle', 'working'])).toBe('working')
    expect(mostUrgentState(['idle', 'done'])).toBe('done')
  })

  it('esperando (azul hueco) va entre trabajando y terminado', () => {
    expect(mostUrgentState(['waiting', 'working'])).toBe('working')
    expect(mostUrgentState(['done', 'waiting', 'idle'])).toBe('waiting')
    expect(mostUrgentState(['waiting', 'failed'])).toBe('failed')
  })

  it('null si no hay ninguno encendido', () => {
    expect(mostUrgentState([])).toBeNull()
    expect(mostUrgentState(['closed', 'closing'])).toBeNull()
  })
})

describe('needsInputCount', () => {
  it('solo cuenta vivos en naranja', () => {
    expect(
      needsInputCount([rt('running', 'needs-input'), rt('running', 'needs-input'), rt('closing', 'needs-input'), rt('running', 'working')])
    ).toBe(2)
  })
})

describe('formatElapsed / stateLabel', () => {
  const t0 = Date.parse('2026-12-03T10:00:00.000Z')
  it('formatea minutos y horas', () => {
    expect(formatElapsed('2026-12-03T10:00:00.000Z', t0 + 30_000)).toBe('<1m')
    expect(formatElapsed('2026-12-03T10:00:00.000Z', t0 + 4 * 60_000)).toBe('4m')
    expect(formatElapsed('2026-12-03T10:00:00.000Z', t0 + 65 * 60_000)).toBe('1h 05m')
    expect(formatElapsed('no-es-fecha', t0)).toBeNull()
  })

  it('solo "trabajando" lleva el tiempo', () => {
    const since = { activitySince: '2026-12-03T10:00:00.000Z' }
    expect(stateLabel('working', since, t0 + 4 * 60_000)).toBe('trabajando · 4m')
    expect(stateLabel('needs-input', since, t0 + 4 * 60_000)).toBe('te necesita')
  })

  it('"esperando" lleva lo que espera, si se sabe', () => {
    const since = { activitySince: '2026-12-03T10:00:00.000Z' }
    const waiting = { tasks: [{ type: 'subagent', description: null }, { type: 'subagent', description: 'x' }], crons: 0, goal: false }
    expect(stateLabel('waiting', { ...since, waiting }, t0)).toBe('esperando · 2 subagentes')
    expect(stateLabel('waiting', { ...since, waiting: null }, t0)).toBe('esperando')
    expect(stateLabel('waiting', since, t0)).toBe('esperando')
  })
})

describe('waitingDetail', () => {
  const task = (type: string) => ({ type, description: null })
  it('un solo tipo: cantidad y nombre con plural', () => {
    expect(waitingDetail({ tasks: [task('subagent')], crons: 0, goal: false })).toBe('1 subagente')
    expect(waitingDetail({ tasks: [task('shell')], crons: 0, goal: false })).toBe('1 comando')
    expect(waitingDetail({ tasks: [task('shell'), task('shell')], crons: 0, goal: false })).toBe('2 comandos')
    expect(waitingDetail({ tasks: [task('monitor'), task('monitor')], crons: 0, goal: false })).toBe('2 monitores')
  })

  it('tipos mezclados o desconocidos: tareas', () => {
    expect(waitingDetail({ tasks: [task('subagent'), task('shell'), task('monitor')], crons: 0, goal: false })).toBe(
      '3 tareas'
    )
    expect(waitingDetail({ tasks: [task('raro')], crons: 0, goal: false })).toBe('1 tarea')
  })

  it('programado y objetivo, solos o juntos', () => {
    expect(waitingDetail({ tasks: [], crons: 2, goal: false })).toBe('programado')
    expect(waitingDetail({ tasks: [], crons: 0, goal: true })).toBe('objetivo')
    expect(waitingDetail({ tasks: [task('subagent')], crons: 1, goal: true })).toBe('1 subagente, programado, objetivo')
  })

  it('null sin nada que contar', () => {
    expect(waitingDetail(null)).toBeNull()
    expect(waitingDetail(undefined)).toBeNull()
    expect(waitingDetail({ tasks: [], crons: 0, goal: false })).toBeNull()
  })
})

describe('tokens', () => {
  it('visibles = entrada + caché escrita + salida (sin caché leída)', () => {
    expect(visibleTokens({ input: 100, output: 50, cacheCreation: 1000, cacheRead: 99_999 })).toBe(1150)
  })

  it('formatos en español', () => {
    expect(formatTokens(999)).toBe('999 t')
    expect(formatTokens(12_345)).toBe('12,3k t')
    expect(formatTokens(2_500_000)).toBe('2,5M t')
  })
})

describe('errorBanner', () => {
  it('usa el mensaje de main sin repetir el código ni duplicar el punto', () => {
    expect(errorBanner(-1, 'claude terminó con código -1.')).toBe('El agente terminó con error: claude terminó con código -1.')
    expect(errorBanner(2, null)).toBe('El agente terminó con error (código 2).')
    expect(errorBanner(null, '  ')).toBe('El agente terminó con error.')
  })
})

describe('cuenta e instalación', () => {
  it('accountLabel', () => {
    const base = { email: null, plan: null, orgName: null, method: null }
    expect(accountLabel({ ...base, email: 'a@b.es', plan: 'max' })).toBe('a@b.es · max')
    expect(accountLabel({ ...base, method: 'api_key' })).toBe('api_key')
  })

  it('installCommand según plataforma', () => {
    expect(installCommand('win32')).toBe('irm https://claude.ai/install.ps1 | iex')
    expect(installCommand('darwin')).toBe('curl -fsSL https://claude.ai/install.sh | bash')
  })
})
