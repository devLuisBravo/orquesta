import { describe, expect, it } from 'vitest'
import type { AgentActivity, AgentStatus } from '@shared/types'
import {
  displayState,
  STATE_STYLE,
  formatElapsed,
  markSeen,
  mostUrgentState,
  seenAfterChange,
  stateLabel,
  visibleState,
  waitingDetail,
  workTime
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
  it('naranja > rojo > verde sin ver > azul > azul hueco > gris visto > gris en espera', () => {
    expect(mostUrgentState(['done', 'working', 'needs-input', 'failed', 'idle'])).toBe('needs-input')
    expect(mostUrgentState(['done', 'working', 'failed'])).toBe('failed')
    expect(mostUrgentState(['done', 'idle', 'working'])).toBe('done')
    expect(mostUrgentState(['seen', 'idle', 'working'])).toBe('working')
    expect(mostUrgentState(['idle', 'done'])).toBe('done')
    expect(mostUrgentState(['idle', 'seen'])).toBe('seen')
  })

  it('esperando (azul hueco) va entre trabajando y visto', () => {
    expect(mostUrgentState(['waiting', 'working'])).toBe('working')
    expect(mostUrgentState(['seen', 'waiting', 'idle'])).toBe('waiting')
    expect(mostUrgentState(['done', 'waiting'])).toBe('done')
    expect(mostUrgentState(['waiting', 'failed'])).toBe('failed')
  })

  it('null si no hay ninguno encendido', () => {
    expect(mostUrgentState([])).toBeNull()
    expect(mostUrgentState(['closed', 'closing'])).toBeNull()
  })
})

describe('STATE_STYLE (vocabulario único)', () => {
  it('las seis palabras: Te necesita, Error, Listo, Trabajando, Visto (y Dormido en los dormidos)', () => {
    expect(STATE_STYLE['needs-input'].label).toBe('Te necesita')
    expect(STATE_STYLE.failed.label).toBe('Error')
    expect(STATE_STYLE.done.label).toBe('Listo')
    expect(STATE_STYLE.working.label).toBe('Trabajando')
    expect(STATE_STYLE.seen.label).toBe('Visto')
  })

  it('los que no encajan conservan su nombre', () => {
    expect(STATE_STYLE.waiting.label).toBe('Esperando')
    expect(STATE_STYLE.idle.label).toBe('En espera')
    expect(STATE_STYLE.closing.label).toBe('Cerrando…')
    expect(STATE_STYLE.closed.label).toBe('Cerrado')
  })

  it('contorno de color solo en te necesita, error y listo', () => {
    const outlined = (Object.keys(STATE_STYLE) as (keyof typeof STATE_STYLE)[]).filter((s) => STATE_STYLE[s].outline)
    expect(outlined.sort()).toEqual(['done', 'failed', 'needs-input'])
  })

  it('visto es gris, no verde', () => {
    expect(STATE_STYLE.seen.dot).toBe('bg-status-idle')
    expect(STATE_STYLE.seen.tone).toBe('seen')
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

  const since = { activitySince: '2026-12-03T10:05:00.000Z' }
  const open = { ...since, workStartedAt: '2026-12-03T10:00:00.000Z', workEndedAt: null }
  const ended = { ...since, workStartedAt: '2026-12-03T10:00:00.000Z', workEndedAt: '2026-12-03T10:12:00.000Z' }

  it('trabajando lleva el tiempo del encargo, no el del último cambio de actividad', () => {
    expect(stateLabel('working', open, t0 + 12 * 60_000)).toBe('Trabajando · 12m')
    expect(stateLabel('working', since, t0)).toBe('Trabajando')
  })

  it('te necesita lleva lo que lleva esperándote', () => {
    expect(stateLabel('needs-input', open, t0 + 8 * 60_000)).toBe('Te necesita · 3m')
  })

  it('listo, visto y error llevan lo que tardó, sin seguir corriendo', () => {
    const later = t0 + 3 * 3_600_000
    expect(stateLabel('done', ended, later)).toBe('Listo · 12m')
    expect(stateLabel('seen', ended, later)).toBe('Visto · 12m')
    expect(stateLabel('failed', ended, later)).toBe('Error · 12m')
    expect(stateLabel('failed', open, later)).toBe('Error')
    expect(stateLabel('done', since, later)).toBe('Listo')
  })

  it('en espera, cerrando y cerrado no llevan tiempo', () => {
    expect(stateLabel('idle', ended, t0)).toBe('En espera')
    expect(stateLabel('closed', ended, t0)).toBe('Cerrado')
  })

  it('"esperando" lleva lo que espera, si se sabe, y el tiempo del encargo', () => {
    const waiting = { tasks: [{ type: 'subagent', description: null }, { type: 'subagent', description: 'x' }], crons: 0, goal: false }
    expect(stateLabel('waiting', { ...open, waiting }, t0 + 12 * 60_000)).toBe('Esperando · 2 subagentes · 12m')
    expect(stateLabel('waiting', { ...since, waiting }, t0)).toBe('Esperando · 2 subagentes')
    expect(stateLabel('waiting', { ...since, waiting: null }, t0)).toBe('Esperando')
    expect(stateLabel('waiting', open, t0 + 65 * 60_000)).toBe('Esperando · 1h 05m')
  })
})

describe('workTime', () => {
  const t0 = Date.parse('2026-12-03T10:00:00.000Z')
  it('en curso: desde el inicio; terminado: fin - inicio; sin encargo: null', () => {
    expect(workTime({ workStartedAt: '2026-12-03T10:00:00.000Z', workEndedAt: null }, t0 + 4 * 60_000)).toBe('4m')
    expect(workTime({ workStartedAt: '2026-12-03T10:00:00.000Z', workEndedAt: '2026-12-03T10:00:20.000Z' }, t0 + 1e7)).toBe('<1m')
    expect(workTime({ workStartedAt: null, workEndedAt: null }, t0)).toBeNull()
    expect(workTime({}, t0)).toBeNull()
    expect(workTime({ workStartedAt: '2026-12-03T10:00:00.000Z', workEndedAt: 'x' }, t0)).toBeNull()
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

const T1 = '2026-01-01T10:00:00.000Z'
const T2 = '2026-01-01T11:00:00.000Z'
/** Clave del agente `id` de la máquina de prueba. */
const k = (id: string, machineId = 'm'): string => `${machineId}|${id}`
const ag = (id: string, activity: AgentActivity, activitySince = T1, status: AgentStatus = 'running', machineId = 'm') => ({
  machineId,
  record: { id },
  runtime: { status, activity, activitySince }
})

describe('displayState (terminado sin ver y visto)', () => {
  it('terminado sin marca: sin ver (done)', () => {
    expect(displayState(ag('a', 'done'), {})).toBe('done')
  })

  it('visto solo si la marca es de ese mismo terminado', () => {
    expect(displayState(ag('a', 'done', T1), { [k('a')]: T1 })).toBe('seen')
    expect(displayState(ag('a', 'done', T2), { [k('a')]: T1 })).toBe('done')
  })

  it('la marca no afecta a otros estados', () => {
    expect(displayState(ag('a', 'working', T1), { [k('a')]: T1 })).toBe('working')
    expect(displayState(ag('a', 'done', T1, 'closed'), { [k('a')]: T1 })).toBe('closed')
  })
})

describe('markSeen', () => {
  it('marca el terminado actual y devuelve el mismo objeto si no cambia', () => {
    const seen = markSeen({}, ag('a', 'done', T1))
    expect(seen).toEqual({ [k('a')]: T1 })
    expect(markSeen(seen, ag('a', 'done', T1))).toBe(seen)
  })

  it('no marca si no está terminado', () => {
    const empty = {}
    expect(markSeen(empty, ag('a', 'working'))).toBe(empty)
    expect(markSeen(empty, undefined)).toBe(empty)
  })
})

describe('seenAfterChange', () => {
  it('recibir el foco marca como visto (aunque la ventana no tenga el foco)', () => {
    const agents = [ag('a', 'done'), ag('b', 'done')]
    expect(seenAfterChange({}, { activeAgentId: k('b'), agents }, { activeAgentId: k('a'), agents }, false)).toEqual({ [k('a')]: T1 })
  })

  it('terminar con el foco y la ventana enfocada: visto', () => {
    const prev = { activeAgentId: k('a'), agents: [ag('a', 'working')] }
    const next = { activeAgentId: k('a'), agents: [ag('a', 'done', T2)] }
    expect(seenAfterChange({}, prev, next, true)).toEqual({ [k('a')]: T2 })
  })

  it('terminar con la ventana en segundo plano o en otro panel: sin ver', () => {
    const prev = { activeAgentId: k('a'), agents: [ag('a', 'working'), ag('b', 'working')] }
    const next = { activeAgentId: k('a'), agents: [ag('a', 'done', T2), ag('b', 'done', T2)] }
    expect(seenAfterChange({}, prev, next, false)).toEqual({})
    expect(seenAfterChange({}, { ...prev, activeAgentId: k('a') }, next, true)).toEqual({ [k('a')]: T2 })
  })

  it('un cambio cualquiera con un terminado ya en foco no lo marca (terminó en segundo plano)', () => {
    const prev = { activeAgentId: k('a'), agents: [ag('a', 'done', T1)] }
    const next = { activeAgentId: k('a'), agents: [ag('a', 'done', T1), ag('b', 'idle')] }
    expect(seenAfterChange({}, prev, next, true)).toEqual({})
  })

  it('el mismo id en dos máquinas son dos agentes', () => {
    const seen = markSeen({}, ag('a', 'done', T1, 'running', 'm1'))
    expect(seen).toEqual({ [k('a', 'm1')]: T1 })
    expect(displayState(ag('a', 'done', T1, 'running', 'm1'), seen)).toBe('seen')
    expect(displayState(ag('a', 'done', T1, 'running', 'm2'), seen)).toBe('done')
  })

  it('un terminado nuevo vuelve a estar sin ver', () => {
    const seen = { [k('a')]: T1 }
    expect(displayState(ag('a', 'done', T2), seen)).toBe('done')
  })
})
