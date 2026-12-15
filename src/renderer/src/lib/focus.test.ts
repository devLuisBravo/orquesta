import { describe, expect, it } from 'vitest'
import type { AgentRequest, AgentRuntimeState } from '@shared/types'
import {
  addressText,
  askKind,
  askLabel,
  canSend,
  composerPlaceholder,
  deferKey,
  draftBlocks,
  focusQueue,
  focusShape,
  nextInQueue,
  pruneLater,
  quoteOf,
  sendLabel,
  shortWhat,
  slashItems,
  slashQuery,
  stateTone,
  titleFromTask,
  rowSummary,
  sinceText,
  waitText,
  type ComposerTarget
} from './focus'

function runtime(patch: Partial<AgentRuntimeState> = {}): AgentRuntimeState {
  return {
    status: 'running',
    pid: 1,
    exitCode: null,
    errorMessage: null,
    activity: 'working',
    activitySince: '2026-12-14T10:00:00.000Z',
    workStartedAt: null,
    workEndedAt: null,
    waiting: null,
    sessionId: 's',
    model: null,
    contextPercent: null,
    effort: null,
    costUsd: null,
    tokens: null,
    limitSharePercent: null,
    subagents: [],
    lastMessage: null,
    summary: null,
    request: null,
    ...patch
  }
}

function request(patch: Partial<AgentRequest> = {}): AgentRequest {
  return {
    id: 'r1',
    kind: 'permission',
    toolName: 'Bash',
    title: 'Ejecutar: npm install',
    detail: 'npm install',
    questions: [],
    plan: null,
    subagentId: null,
    state: 'pending',
    ...patch
  } as AgentRequest
}

describe('focusShape', () => {
  it('funde los estados en los seis de Foco', () => {
    expect(focusShape('needs-input')).toBe('needs')
    expect(focusShape('failed')).toBe('error')
    expect(focusShape('done')).toBe('done')
    expect(focusShape('waiting')).toBe('working')
    expect(focusShape('idle')).toBe('seen')
    expect(focusShape('closing')).toBe('asleep')
    expect(focusShape('closed')).toBe('asleep')
  })
})

describe('stateTone', () => {
  it('solo Te necesita, Error y Listo llevan color', () => {
    expect(stateTone('needs')).toBe('needs')
    expect(stateTone('error')).toBe('error')
    expect(stateTone('done')).toBe('done')
    expect(stateTone('working')).toBeNull()
    expect(stateTone('seen')).toBeNull()
    expect(stateTone('asleep')).toBeNull()
  })
})

describe('cola', () => {
  it('los de «Más tarde» van al final, en el orden en que se pasaron', () => {
    expect(focusQueue(['a', 'b', 'c', 'd'], ['b', 'a'])).toEqual(['c', 'd', 'b', 'a'])
  })

  it('un «Más tarde» que ya no está pendiente no cuenta', () => {
    expect(focusQueue(['a', 'c'], ['b'])).toEqual(['a', 'c'])
    expect(pruneLater(['b', 'a'], ['a'])).toEqual(['a'])
    const later = ['a']
    expect(pruneLater(later, ['a', 'b'])).toBe(later)
  })

  it('deferKey lo pone al final una sola vez', () => {
    expect(deferKey(['a', 'b'], 'a')).toEqual(['b', 'a'])
    expect(deferKey([], 'x')).toEqual(['x'])
  })

  it('nextInQueue salta el actual', () => {
    expect(nextInQueue(['a', 'b'], 'a')).toBe('b')
    expect(nextInQueue(['a', 'b'], 'z')).toBe('a')
    expect(nextInQueue(['a'], 'a')).toBeNull()
  })
})

describe('askKind', () => {
  it('dormido sin runtime; cerrado en la sesión', () => {
    expect(askKind({ runtime: null }, undefined)).toBe('asleep')
    expect(askKind({ runtime: runtime({ status: 'closed' }) }, undefined)).toBe('closed')
  })

  it('la petición manda; vencida, solo la terminal', () => {
    expect(askKind({ runtime: runtime({ activity: 'needs-input', request: request() }) }, undefined)).toBe('permission')
    expect(askKind({ runtime: runtime({ activity: 'needs-input', request: request({ kind: 'plan' }) }) }, undefined)).toBe(
      'plan'
    )
    expect(
      askKind({ runtime: runtime({ activity: 'needs-input', request: request({ state: 'expired' }) }) }, undefined)
    ).toBe('expired')
  })

  it('te necesita sin petición: en su terminal', () => {
    expect(askKind({ runtime: runtime({ activity: 'needs-input' }) }, undefined)).toBe('terminal')
  })

  it('listo visto pasa a visto', () => {
    const r = runtime({ activity: 'done' })
    expect(askKind({ runtime: r }, undefined)).toBe('done')
    expect(askKind({ runtime: r }, r.activitySince)).toBe('seen')
    expect(askKind({ runtime: runtime({ activity: 'failed' }) }, undefined)).toBe('error')
    expect(askKind({ runtime: runtime({ activity: 'waiting' }) }, undefined)).toBe('working')
  })

  it('etiquetas', () => {
    expect(askLabel('permission')).toBe('Pregunta')
    expect(askLabel('error')).toBe('Falló')
    expect(askLabel('done')).toBe('Ahora')
  })
})

describe('shortWhat', () => {
  it('la petición, en una línea', () => {
    expect(shortWhat('permission', request(), null)).toBe('Permiso: Ejecutar npm install')
    expect(shortWhat('plan', request({ kind: 'plan' }), null)).toBe('Plan para revisar')
  })
  it('listo: su resumen', () => {
    expect(shortWhat('done', null, '**3 archivos**  y tests')).toBe('3 archivos y tests')
    expect(shortWhat('done', null, null)).toBe('Terminó')
  })
})

describe('la caja', () => {
  const agent = (patch: Partial<Extract<ComposerTarget, { kind: 'agent' }>> = {}): ComposerTarget => ({
    kind: 'agent',
    name: 'api-auth',
    ask: 'permission',
    inQueue: true,
    questions: 0,
    ...patch
  })

  it('un borrador bloquea; un comando no', () => {
    expect(draftBlocks('  hola ')).toBe(true)
    expect(draftBlocks('   ')).toBe(false)
    expect(draftBlocks('/nuevo')).toBe(false)
  })

  it('el botón nombra al destinatario', () => {
    expect(sendLabel(agent())).toBe('Rechazar y enviar a api-auth')
    expect(sendLabel(agent({ ask: 'plan' }))).toBe('Pedir cambios a api-auth')
    expect(sendLabel(agent({ ask: 'spawn' }))).toBe('Rechazar y enviar a api-auth')
    expect(sendLabel(agent({ ask: 'done' }))).toBe('Nuevo encargo a api-auth')
    expect(sendLabel(agent({ ask: 'working', inQueue: false }))).toBe('Enviar a api-auth')
    expect(sendLabel(agent({ ask: 'asleep', inQueue: false }))).toBe('Reanudar y enviar a api-auth')
    expect(sendLabel({ kind: 'new', repo: 'web' })).toBe('Lanzar en web')
    expect(sendLabel({ kind: 'assist' })).toBe('Enviar a Assist')
  })

  it('a Assist solo activado; no a la terminal ni con varias preguntas', () => {
    expect(canSend(agent(), 'no')).toBe(true)
    expect(canSend({ kind: 'assist' }, 'hola')).toBe(false)
    expect(canSend({ kind: 'assist', ready: true }, 'hola')).toBe(true)
    expect(canSend({ kind: 'assist', ready: true }, ' ')).toBe(false)
    expect(canSend(agent({ ask: 'terminal' }), 'hola')).toBe(false)
    expect(canSend(agent({ ask: 'question', questions: 2 }), 'hola')).toBe(false)
    expect(canSend(agent({ ask: 'question', questions: 1 }), 'hola')).toBe(true)
    expect(canSend(agent(), '/ir')).toBe(false)
  })

  it('placeholder según lo que pide', () => {
    expect(composerPlaceholder(agent({ ask: 'plan' }))).toBe('Qué cambiarías del plan de api-auth…')
    expect(composerPlaceholder({ kind: 'none' })).toMatch(/escribe \//)
  })
})

describe('comandos con /', () => {
  it('se abren con «/» y lo que sigue sin espacios', () => {
    expect(slashQuery('/')).toBe('/')
    expect(slashQuery('/ir algo')).toBeNull()
    expect(slashQuery('hola')).toBeNull()
  })

  it('filtran por prefijo y se desactivan sin contexto', () => {
    const all = slashItems('/', { repo: 'web', agent: null })
    expect(all.map((i) => i.command)).toEqual(['/nuevo', '/ir', '/ajustes', '/dormir', '/terminal'])
    expect(all.find((i) => i.id === 'sleep')?.disabled).toBe(true)
    expect(slashItems('/a', { repo: 'web', agent: 'x' }).map((i) => i.id)).toEqual(['settings'])
    expect(slashItems('/zz', { repo: null, agent: null })).toEqual([])
  })
})

describe('textos', () => {
  it('waitText', () => {
    const since = '2026-12-14T10:00:00.000Z'
    const at = (min: number): number => Date.parse(since) + min * 60_000
    expect(waitText(since, at(0.5))).toBe('<1 min')
    expect(waitText(since, at(7))).toBe('7 min')
    expect(waitText(since, at(65))).toBe('1 h 05 min')
    expect(waitText('x', at(1))).toBeNull()
  })

  it('rowSummary: resumen, si no último mensaje, si no lo que pide', () => {
    expect(rowSummary('done', { summary: 'Hecho **todo**', lastMessage: 'x', request: null })).toBe('Hecho todo')
    expect(rowSummary('done', { summary: '  ', lastMessage: 'Último', request: null })).toBe('Último')
    expect(rowSummary('terminal', { summary: null, lastMessage: null, request: null })).toBe('Te necesita en su terminal')
    expect(rowSummary('error', null)).toBe('Falló su último paso')
  })

  it('sinceText dice qué es el tiempo según el estado', () => {
    const since = '2026-12-14T10:00:00.000Z'
    const at = (min: number): number => Date.parse(since) + min * 60_000
    expect(sinceText('needs', since, at(5))).toBe('espera 5 min')
    expect(sinceText('needs', since, at(0.5))).toBe('espera <1 min')
    expect(sinceText('error', since, at(5))).toBe('falló hace 5 min')
    expect(sinceText('error', since, at(0.5))).toBe('falló ahora')
    expect(sinceText('done', since, at(65))).toBe('terminó hace 1 h 05 min')
    expect(sinceText('done', since, at(0.5))).toBe('terminó ahora')
    expect(sinceText('working', since, at(5))).toBe('5 min')
    expect(sinceText('needs', 'x', at(5))).toBeNull()
  })

  it('addressText omite lo que no aplica', () => {
    expect(addressText({ machine: null, space: 'self', repo: 'orquesta' })).toBe('self › orquesta')
    expect(addressText({ machine: 'torre', space: null, repo: 'web' })).toBe('torre › web')
  })

  it('quoteOf recorta', () => {
    expect(quoteOf('hola   mundo')).toBe('«hola mundo»')
    expect(quoteOf('a'.repeat(70), 10)).toBe(`«${'a'.repeat(10)}…»`)
  })

  it('titleFromTask', () => {
    expect(titleFromTask('Arregla el login con GitHub en la web', [])).toBe('login-github')
    expect(titleFromTask('Arregla el login con GitHub', ['login-github'])).toBe('login-github-2')
    expect(titleFromTask('haz eso', [])).toBe('eso')
    expect(titleFromTask('¿?', [])).toBe('agente')
  })
})
