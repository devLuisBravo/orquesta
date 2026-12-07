import { describe, expect, it } from 'vitest'
import type { AgentRequest, AgentRequestQuestion, SubagentSummary } from '@shared/types'
import {
  REQUEST_TEXT_MAX,
  answersResponse,
  denyResponse,
  emptyDrafts,
  pickOption,
  pickOther,
  planChangesResponse,
  questionAnswer,
  requestHeading,
  requestMessage,
  requestTileStatus,
  requestTileTitle,
  setOtherText,
  subagentNote,
  toolLabel,
  unansweredCount,
  type QuestionDraft
} from './agentRequest'

function question(overrides: Partial<AgentRequestQuestion> = {}): AgentRequestQuestion {
  return {
    question: '¿Qué base de datos?',
    header: 'Base de datos',
    options: [
      { label: 'Postgres', description: 'La de siempre' },
      { label: 'SQLite', description: null },
      { label: 'MySQL', description: null }
    ],
    multiSelect: false,
    ...overrides
  }
}

function request(overrides: Partial<AgentRequest> = {}): AgentRequest {
  return {
    id: 'r1',
    kind: 'permission',
    toolName: 'Bash',
    subagentId: null,
    title: 'Ejecutar: npm test',
    detail: 'npm test',
    questions: [],
    plan: null,
    createdAt: '2026-12-07T10:00:00.000Z',
    state: 'pending',
    ...overrides
  }
}

const empty: QuestionDraft = { picked: [], other: false, text: '' }

describe('preguntas de elección única', () => {
  const q = question()

  it('elegir una opción sustituye a la anterior y a «Otra respuesta»', () => {
    let draft = pickOption(q, empty, 0)
    expect(questionAnswer(q, draft)).toEqual(['Postgres'])
    draft = pickOption(q, draft, 2)
    expect(questionAnswer(q, draft)).toEqual(['MySQL'])
    draft = setOtherText(q, draft, 'DuckDB')
    expect(draft.picked).toEqual([])
    expect(questionAnswer(q, draft)).toEqual(['DuckDB'])
    draft = pickOption(q, draft, 1)
    // El texto se conserva, pero ya no cuenta.
    expect(draft.text).toBe('DuckDB')
    expect(questionAnswer(q, draft)).toEqual(['SQLite'])
  })

  it('«Otra respuesta» sin texto deja la pregunta sin responder', () => {
    const draft = pickOther(q, pickOption(q, empty, 0))
    expect(draft.other).toBe(true)
    expect(questionAnswer(q, draft)).toEqual([])
    expect(questionAnswer(q, setOtherText(q, draft, '   '))).toEqual([])
    expect(setOtherText(q, draft, '').other).toBe(true)
  })

  it('el texto libre se recorta', () => {
    expect(questionAnswer(q, setOtherText(q, empty, '  DuckDB  '))).toEqual(['DuckDB'])
    const long = 'x'.repeat(REQUEST_TEXT_MAX + 50)
    expect(questionAnswer(q, setOtherText(q, empty, long))[0]).toHaveLength(REQUEST_TEXT_MAX)
  })
})

describe('preguntas de elección múltiple', () => {
  const q = question({ multiSelect: true })

  it('alterna opciones y las devuelve en el orden de las opciones', () => {
    let draft = pickOption(q, empty, 2)
    draft = pickOption(q, draft, 0)
    expect(questionAnswer(q, draft)).toEqual(['Postgres', 'MySQL'])
    draft = pickOption(q, draft, 2)
    expect(questionAnswer(q, draft)).toEqual(['Postgres'])
  })

  it('suma el texto libre a las opciones; vaciarlo lo desmarca', () => {
    let draft = setOtherText(q, pickOption(q, empty, 1), 'Redis')
    expect(draft.other).toBe(true)
    expect(questionAnswer(q, draft)).toEqual(['SQLite', 'Redis'])
    draft = pickOther(q, draft)
    expect(questionAnswer(q, draft)).toEqual(['SQLite'])
    draft = setOtherText(q, pickOther(q, draft), '')
    expect(draft.other).toBe(false)
  })

  it('ignora índices fuera de rango', () => {
    expect(questionAnswer(q, { picked: [7, 1], other: false, text: '' })).toEqual(['SQLite'])
  })
})

describe('answersResponse', () => {
  const questions = [question(), question({ question: '¿Y la caché?', header: 'Caché', multiSelect: true })]

  it('null mientras falte alguna; luego un array por pregunta, en orden', () => {
    let drafts = emptyDrafts(questions)
    expect(answersResponse(questions, drafts)).toBeNull()
    expect(unansweredCount(questions, drafts)).toBe(2)
    drafts = [pickOption(questions[0], drafts[0], 1), drafts[1]]
    expect(answersResponse(questions, drafts)).toBeNull()
    expect(unansweredCount(questions, drafts)).toBe(1)
    drafts = [drafts[0], setOtherText(questions[1], pickOption(questions[1], drafts[1], 0), 'Redis')]
    expect(unansweredCount(questions, drafts)).toBe(0)
    expect(answersResponse(questions, drafts)).toEqual({
      decision: 'answer',
      answers: [['SQLite'], ['Postgres', 'Redis']]
    })
  })

  it('sin preguntas no hay respuesta', () => {
    expect(answersResponse([], [])).toBeNull()
  })
})

describe('rechazar y pedir cambios', () => {
  it('rechazar: mensaje recortado o null', () => {
    expect(denyResponse(null)).toEqual({ decision: 'deny', message: null })
    expect(denyResponse('  usa pnpm  ')).toEqual({ decision: 'deny', message: 'usa pnpm' })
    expect(denyResponse('   ')).toEqual({ decision: 'deny', message: null })
  })

  it('pedir cambios exige mensaje', () => {
    expect(planChangesResponse('  ')).toBeNull()
    expect(planChangesResponse('Sin migraciones')).toEqual({ decision: 'deny', message: 'Sin migraciones' })
  })

  it('requestMessage recorta al tope', () => {
    expect(requestMessage('a'.repeat(REQUEST_TEXT_MAX + 1))).toHaveLength(REQUEST_TEXT_MAX)
    expect(requestMessage('\n')).toBeNull()
  })
})

describe('textos', () => {
  it('tarjeta: permiso, preguntas y plan', () => {
    expect(requestTileStatus(request())).toEqual({ label: 'Permiso', detail: 'Ejecutar npm test' })
    expect(requestTileStatus(request({ title: 'Crear src/a.ts' }))).toEqual({ label: 'Permiso', detail: 'Crear src/a.ts' })
    expect(requestTileStatus(request({ title: ' ' }))).toEqual({ label: 'Permiso', detail: null })
    expect(requestTileStatus(request({ kind: 'question', questions: [question()] }))).toEqual({
      label: 'Pregunta',
      detail: 'Base de datos'
    })
    expect(requestTileStatus(request({ kind: 'question', questions: [question({ header: null })] }))).toEqual({
      label: 'Pregunta',
      detail: '¿Qué base de datos?'
    })
    expect(
      requestTileStatus(request({ kind: 'question', questions: [question(), question({ header: 'Caché' })] }))
    ).toEqual({ label: '2 preguntas', detail: 'Base de datos, Caché' })
    expect(requestTileStatus(request({ kind: 'plan', plan: '# Plan' }))).toEqual({
      label: 'Plan para revisar',
      detail: null
    })
  })

  it('tarjeta: vencida', () => {
    expect(requestTileStatus(request({ state: 'expired' }))).toEqual({ label: 'Permiso', detail: 'en la terminal' })
    expect(requestTileTitle(request({ state: 'expired' }))).toContain('responde en la terminal')
  })

  it('title de la tarjeta con el texto entero', () => {
    expect(requestTileTitle(request())).toBe('Pide permiso: Ejecutar: npm test')
    expect(requestTileTitle(request({ kind: 'question', questions: [question()] }))).toBe(
      'Te pregunta: ¿Qué base de datos?'
    )
  })

  it('encabezado del minimodal', () => {
    expect(requestHeading(request())).toBe('Pide permiso · Bash')
    expect(requestHeading(request({ toolName: 'mcp__github__create_issue' }))).toBe(
      'Pide permiso · github · create_issue'
    )
    expect(requestHeading(request({ kind: 'question', questions: [question()] }))).toBe('Te pregunta')
    expect(requestHeading(request({ kind: 'plan' }))).toBe('Plan para revisar')
  })

  it('toolLabel deja tal cual lo que no es MCP', () => {
    expect(toolLabel('Write')).toBe('Write')
  })

  it('nota del subagente', () => {
    const subagents = [{ id: 's1', type: 'Explore' } as SubagentSummary]
    expect(subagentNote(null, subagents)).toBeNull()
    expect(subagentNote('s1', subagents)).toBe('Lo pide un subagente (Explore)')
    expect(subagentNote('s2', subagents)).toBe('Lo pide un subagente')
  })
})
