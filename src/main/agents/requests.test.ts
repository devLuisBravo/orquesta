import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildRequest,
  decide,
  describePermission,
  displayPath,
  MAX_REQUEST_DETAIL,
  MAX_REQUEST_PLAN,
  requestMatchKey,
  USER_DENIED_MESSAGE,
  RequestQueue
} from './requests'
import type { PermissionHookOutput, RequestInput } from './requests'

const NOW = '2026-12-07T10:00:00.000Z'
const ID = '11111111-2222-4333-8444-555555555555'

const input = (toolName: string, toolInput: Record<string, unknown> | null, extra: Partial<RequestInput> = {}): RequestInput => ({
  toolName,
  toolInput,
  agentId: null,
  permissionSuggestions: null,
  cwd: null,
  ...extra
})

const QUESTION = {
  questions: [
    {
      question: '¿Prefieres A o B?',
      header: 'Elección',
      options: [
        { label: 'A', description: 'Elegir la opción A' },
        { label: 'B', description: 'Elegir la opción B' }
      ],
      multiSelect: false
    }
  ]
}

const out = (decision: PermissionHookOutput['hookSpecificOutput']['decision']): PermissionHookOutput => ({
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision }
})

describe('displayPath', () => {
  it('relativa al cwd si está dentro (Windows sin mayúsculas); si no, tal cual', () => {
    expect(displayPath('C:\\Repo\\src\\a.ts', 'c:\\repo')).toBe('src/a.ts')
    expect(displayPath('/home/u/repo/src/a.ts', '/home/u/repo/')).toBe('src/a.ts')
    expect(displayPath('/home/u/other/a.ts', '/home/u/repo')).toBe('/home/u/other/a.ts')
    expect(displayPath('/home/u/repo2/a.ts', '/home/u/repo')).toBe('/home/u/repo2/a.ts')
    expect(displayPath('a.ts', null)).toBe('a.ts')
    expect(displayPath('  ', '/x')).toBeNull()
    expect(displayPath(3, '/x')).toBeNull()
  })
})

describe('describePermission', () => {
  it.each<[string, Record<string, unknown>, string, string | null]>([
    ['Write', { file_path: '/r/src/a.ts', content: 'hola\n' }, 'Crear src/a.ts', 'hola'],
    ['Edit', { file_path: '/r/b.ts', old_string: 'x = 1', new_string: 'x = 2' }, 'Editar b.ts', '- x = 1\n+ x = 2'],
    ['Read', { file_path: '/fuera/c.md' }, 'Leer /fuera/c.md', null],
    ['Bash', { command: 'npm test\nnpm run lint', description: 'Tests' }, 'Ejecutar: npm test', 'npm test\nnpm run lint'],
    ['PowerShell', { command: 'Get-ChildItem' }, 'Ejecutar en PowerShell: Get-ChildItem', 'Get-ChildItem'],
    ['WebFetch', { url: 'https://example.com/x', prompt: 'Resume' }, 'Abrir https://example.com/x', 'https://example.com/x\n\nResume'],
    ['WebSearch', { query: 'node 22' }, 'Buscar en la web: node 22', null],
    ['Grep', { pattern: 'TODO' }, 'Buscar: TODO', null],
    ['Agent', { description: 'Revisar tests', prompt: 'Mira los tests' }, 'Lanzar subagente: Revisar tests', 'Mira los tests'],
    ['mcp__github__create_issue', { title: 'Bug' }, 'Usar create_issue (MCP github)', '{\n  "title": "Bug"\n}'],
    ['RaraTool', {}, 'Usar RaraTool', null]
  ])('%s', (tool, toolInput, title, detail) => {
    expect(describePermission(tool, toolInput, '/r')).toEqual({ title, detail })
  })

  it('sin tool_input útil: «Usar <herramienta>»; detalle recortado', () => {
    expect(describePermission('Write', null, null)).toEqual({ title: 'Usar Write', detail: null })
    const big = describePermission('Write', { file_path: 'a', content: 'x'.repeat(MAX_REQUEST_DETAIL + 50) }, null)
    expect(big.detail).toHaveLength(MAX_REQUEST_DETAIL)
    expect(big.detail?.endsWith('…')).toBe(true)
  })

  it('MultiEdit: un bloque por edición', () => {
    const r = describePermission('MultiEdit', { file_path: 'a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] }, null)
    expect(r).toEqual({ title: 'Editar a.ts', detail: '- a\n+ b\n\n- c\n+ d' })
  })
})

describe('buildRequest', () => {
  it('permiso: kind, título, detalle y subagente', () => {
    const built = buildRequest(ID, input('Bash', { command: 'npm test' }, { agentId: 'sub-1' }), NOW)
    expect(built?.request).toEqual({
      id: ID,
      kind: 'permission',
      toolName: 'Bash',
      subagentId: 'sub-1',
      title: 'Ejecutar: npm test',
      detail: 'npm test',
      questions: [],
      plan: null,
      createdAt: NOW,
      state: 'pending'
    })
  })

  it('pregunta: preguntas saneadas y título con su texto', () => {
    const built = buildRequest(ID, input('AskUserQuestion', QUESTION), NOW)
    expect(built?.request).toMatchObject({
      kind: 'question',
      title: '¿Prefieres A o B?',
      detail: null,
      plan: null,
      questions: [
        {
          question: '¿Prefieres A o B?',
          header: 'Elección',
          options: [
            { label: 'A', description: 'Elegir la opción A' },
            { label: 'B', description: 'Elegir la opción B' }
          ],
          multiSelect: false
        }
      ]
    })
    const two = buildRequest(ID, input('AskUserQuestion', { questions: [...QUESTION.questions, { question: 'Color', options: [] }] }), NOW)
    expect(two?.request.title).toBe('2 preguntas: ¿Prefieres A o B?')
    expect(two?.request.questions[1]).toEqual({ question: 'Color', header: null, options: [], multiSelect: false })
  })

  it('pregunta que no se entiende: null (no se retiene)', () => {
    expect(buildRequest(ID, input('AskUserQuestion', null), NOW)).toBeNull()
    expect(buildRequest(ID, input('AskUserQuestion', { questions: [] }), NOW)).toBeNull()
    expect(buildRequest(ID, input('AskUserQuestion', { questions: [{ header: 'x' }] }), NOW)).toBeNull()
    expect(buildRequest(ID, input('AskUserQuestion', { questions: [QUESTION.questions[0], 'x'] }), NOW)).toBeNull()
  })

  it('plan: Markdown recortado y título de su primera línea; sin tool_input, null', () => {
    const plan = `# Plan: refactor\n\n1. Paso\n${'x'.repeat(MAX_REQUEST_PLAN)}`
    const built = buildRequest(ID, input('ExitPlanMode', { plan, planFilePath: '/p.md' }), NOW)
    expect(built?.request).toMatchObject({ kind: 'plan', title: 'Plan: refactor', detail: null, questions: [] })
    expect(built?.request.plan).toHaveLength(MAX_REQUEST_PLAN)
    expect(buildRequest(ID, input('ExitPlanMode', {}), NOW)?.request).toMatchObject({ title: 'Revisar el plan', plan: null })
    expect(buildRequest(ID, input('ExitPlanMode', null), NOW)).toBeNull()
  })
})

describe('decide', () => {
  const permission = buildRequest(ID, input('Write', { file_path: 'a', content: 'b' }), NOW)!
  const plan = buildRequest(ID, input('ExitPlanMode', { plan: '# P', planFilePath: '/p.md' }), NOW)!
  const question = buildRequest(ID, input('AskUserQuestion', QUESTION), NOW)!

  it('permiso: allow; deny con o sin mensaje; answer no', () => {
    expect(decide(permission, {}, { decision: 'allow' })).toEqual(out({ behavior: 'allow' }))
    expect(decide(permission, {}, { decision: 'deny', message: null })).toEqual(
      out({ behavior: 'deny', message: USER_DENIED_MESSAGE })
    )
    expect(decide(permission, {}, { decision: 'deny', message: '  ' })).toEqual(
      out({ behavior: 'deny', message: USER_DENIED_MESSAGE })
    )
    expect(decide(permission, {}, { decision: 'deny', message: 'usa otra ruta' })).toEqual(
      out({ behavior: 'deny', message: 'usa otra ruta' })
    )
    expect(() => decide(permission, {}, { decision: 'answer', answers: [['A']] })).toThrow(/permiso/)
  })

  it('plan: aprobar devuelve el mismo tool_input; pedir cambios exige mensaje', () => {
    const toolInput = { plan: '# P', planFilePath: '/p.md' }
    expect(decide(plan, toolInput, { decision: 'allow' })).toEqual(out({ behavior: 'allow', updatedInput: toolInput }))
    expect(decide(plan, toolInput, { decision: 'deny', message: 'Añade tests' })).toEqual(
      out({ behavior: 'deny', message: 'Añade tests' })
    )
    expect(() => decide(plan, toolInput, { decision: 'deny', message: null })).toThrow(/cambiar del plan/)
    expect(() => decide(plan, toolInput, { decision: 'deny', message: ' ' })).toThrow(/cambiar del plan/)
    expect(() => decide(plan, toolInput, { decision: 'answer', answers: [['x']] })).toThrow()
  })

  it('pregunta: answers por texto de la pregunta, etiquetas unidas por ", " y texto libre', () => {
    expect(decide(question, QUESTION, { decision: 'answer', answers: [['B']] })).toEqual(
      out({ behavior: 'allow', updatedInput: { ...QUESTION, answers: { '¿Prefieres A o B?': 'B' } } })
    )
    const multi = { questions: [{ ...QUESTION.questions[0], question: 'Colores', multiSelect: true }, { question: 'Fruta', options: [] }] }
    const built = buildRequest(ID, input('AskUserQuestion', multi), NOW)!
    expect(decide(built, multi, { decision: 'answer', answers: [['A', 'B'], ['Mango']] })).toEqual(
      out({ behavior: 'allow', updatedInput: { ...multi, answers: { Colores: 'A, B', Fruta: 'Mango' } } })
    )
  })

  it('pregunta: la clave es el texto original aunque se recorte, y la etiqueta original', () => {
    const long = 'P'.repeat(3000)
    const label = 'L'.repeat(300)
    const toolInput = { questions: [{ question: long, options: [{ label }] }] }
    const built = buildRequest(ID, input('AskUserQuestion', toolInput), NOW)!
    const shown = built.request.questions[0]!
    expect(shown.question.length).toBeLessThan(long.length)
    const result = decide(built, toolInput, { decision: 'answer', answers: [[shown.options[0]!.label]] })
    expect(result.hookSpecificOutput.decision).toEqual({ behavior: 'allow', updatedInput: { ...toolInput, answers: { [long]: label } } })
  })

  it('pregunta: número de respuestas, una sola en selección simple, allow/deny no', () => {
    expect(() => decide(question, QUESTION, { decision: 'answer', answers: [['A'], ['B']] })).toThrow(/Responde a la pregunta/)
    expect(() => decide(question, QUESTION, { decision: 'answer', answers: [['A', 'B']] })).toThrow(/una sola respuesta/)
    expect(() => decide(question, QUESTION, { decision: 'answer', answers: [[' ']] })).toThrow(/Falta la respuesta/)
    expect(() => decide(question, QUESTION, { decision: 'allow' })).toThrow(/pregunta/)
    expect(() => decide(question, QUESTION, { decision: 'deny', message: 'no' })).toThrow(/pregunta/)
  })
})

describe('requestMatchKey', () => {
  it('mismo origen, herramienta y tool_input (orden de claves indiferente); AskUserQuestion sin answers', () => {
    expect(requestMatchKey('Write', { a: 1, b: { c: 2, d: 3 } }, null)).toBe(requestMatchKey('Write', { b: { d: 3, c: 2 }, a: 1 }, null))
    expect(requestMatchKey('Write', { a: 1 }, null)).not.toBe(requestMatchKey('Write', { a: 2 }, null))
    expect(requestMatchKey('Write', { a: 1 }, null)).not.toBe(requestMatchKey('Write', { a: 1 }, 'sub-1'))
    expect(requestMatchKey('Write', { a: 1 }, null)).not.toBe(requestMatchKey('Edit', { a: 1 }, null))
    expect(requestMatchKey('AskUserQuestion', { ...QUESTION, answers: { x: 'A' } }, null)).toBe(
      requestMatchKey('AskUserQuestion', QUESTION, null)
    )
  })
})

describe('RequestQueue', () => {
  let n = 0
  let expired = 0
  let closed = 0
  const ids = ['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000003']
  const queue = (): RequestQueue =>
    new RequestQueue({
      expireMs: 590_000,
      newId: () => ids[n++] as string,
      now: () => new Date(NOW),
      onExpired: () => expired++,
      onClosed: () => closed++
    })

  beforeEach(() => {
    vi.useFakeTimers()
    n = 0
    expired = 0
    closed = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('en orden de llegada; se ve la más antigua y al responderla aparece la siguiente', async () => {
    const q = queue()
    const a = q.open(input('Write', { file_path: 'a' }), new AbortController().signal)!
    const b = q.open(input('Bash', { command: 'ls' }), new AbortController().signal)!
    expect(q.size).toBe(2)
    expect(q.current()?.id).toBe(ids[0])
    expect(q.respond(ids[0] as string, { decision: 'allow' })).toBe(true)
    await expect(a).resolves.toEqual(out({ behavior: 'allow' }))
    expect(q.current()?.id).toBe(ids[1])
    expect(q.respond(ids[0] as string, { decision: 'allow' })).toBe(false)
    expect(q.respond(ids[1] as string, { decision: 'deny', message: 'no' })).toBe(true)
    await expect(b).resolves.toEqual(out({ behavior: 'deny', message: 'no' }))
    expect(q.current()).toBeNull()
  })

  it('respuesta que no encaja: lanza y la petición sigue abierta', () => {
    const q = queue()
    q.open(input('ExitPlanMode', { plan: '# P' }), new AbortController().signal)
    expect(() => q.respond(ids[0] as string, { decision: 'deny', message: null })).toThrow()
    expect(q.current()?.state).toBe('pending')
  })

  it('pregunta o plan que no se pueden responder, o señal ya abortada: null (no se retiene)', () => {
    const q = queue()
    expect(q.open(input('AskUserQuestion', { questions: 'x' }), new AbortController().signal)).toBeNull()
    const aborted = new AbortController()
    aborted.abort()
    expect(q.open(input('Write', {}), aborted.signal)).toBeNull()
    expect(q.size).toBe(0)
  })

  it('Claude cierra la conexión: se quita y avisa (rechazo en la terminal)', async () => {
    const q = queue()
    const c = new AbortController()
    const p = q.open(input('Write', { file_path: 'a' }), c.signal)!
    c.abort()
    await expect(p).resolves.toBeNull()
    expect(q.size).toBe(0)
    expect(closed).toBe(1)
  })

  it('vence: 204, queda «expired» y no se puede responder; después, un cierre no cuenta como rechazo', async () => {
    const q = queue()
    const c = new AbortController()
    const p = q.open(input('Write', { file_path: 'a' }), c.signal)!
    vi.advanceTimersByTime(589_999)
    expect(q.current()?.state).toBe('pending')
    vi.advanceTimersByTime(1)
    await expect(p).resolves.toBeNull()
    expect(expired).toBe(1)
    expect(q.current()?.state).toBe('expired')
    expect(q.hasPending()).toBe(false)
    expect(q.respond(ids[0] as string, { decision: 'allow' })).toBe(false)
    c.abort()
    expect(closed).toBe(0)
    expect(q.size).toBe(1)
  })

  it('se ve antes una pendiente que una vencida más antigua', () => {
    const q = queue()
    q.open(input('Write', { file_path: 'a' }), new AbortController().signal)
    vi.advanceTimersByTime(590_000)
    q.open(input('Bash', { command: 'ls' }), new AbortController().signal)
    expect(q.current()).toMatchObject({ id: ids[1], state: 'pending' })
  })

  it('PostToolUse que casa: aprobada en la terminal → 204 y se quita', async () => {
    const q = queue()
    const p = q.open(input('Write', { file_path: 'a', content: 'x' }), new AbortController().signal)!
    expect(q.approvedInTerminal('Write', { file_path: 'a', content: 'y' }, null)).toBe(false)
    expect(q.approvedInTerminal('Write', { file_path: 'a', content: 'x' }, 'sub-1')).toBe(false)
    expect(q.approvedInTerminal('Write', { content: 'x', file_path: 'a' }, null)).toBe(true)
    await expect(p).resolves.toBeNull()
    expect(q.size).toBe(0)
  })

  it('PostToolUse de una pregunta o un plan casa por herramienta y origen', async () => {
    const q = queue()
    const p = q.open(input('ExitPlanMode', { plan: '# P' }), new AbortController().signal)!
    expect(q.approvedInTerminal('ExitPlanMode', { plan: '# P', planFilePath: '/otro' }, null)).toBe(true)
    await expect(p).resolves.toBeNull()
  })

  it('dropExpired solo quita las vencidas de ese origen; releaseOrigin y releaseAll responden 204', async () => {
    const q = queue()
    q.open(input('Write', { file_path: 'a' }), new AbortController().signal)
    q.open(input('Write', { file_path: 'b' }, { agentId: 'sub-1' }), new AbortController().signal)
    vi.advanceTimersByTime(590_000)
    const c = q.open(input('Bash', { command: 'ls' }), new AbortController().signal)!
    expect(q.dropExpired('sub-1')).toBe(true)
    expect(q.size).toBe(2)
    expect(q.dropExpired('main')).toBe(true)
    expect(q.size).toBe(1)
    expect(q.releaseOrigin('sub-1')).toBe(false)
    expect(q.releaseAll()).toBe(true)
    await expect(c).resolves.toBeNull()
    expect(q.releaseAll()).toBe(false)
    expect(closed).toBe(0)
  })
})
