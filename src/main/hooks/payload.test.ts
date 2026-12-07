import { describe, expect, it } from 'vitest'
import { extractSummary, MAX_BACKGROUND_TASKS, MAX_SUMMARY_LINE, MAX_TASK_DESCRIPTION, parseHookPayload } from './payload'

describe('extractSummary', () => {
  it('línea «Resumen:» sin el prefijo', () => {
    expect(extractSummary('He cambiado el login.\n\nResumen: login listo; revisa el PR.')).toBe('login listo; revisa el PR.')
  })

  it('sin distinguir mayúsculas, y también Summary y TL;DR', () => {
    expect(extractSummary('RESUMEN: hecho')).toBe('hecho')
    expect(extractSummary('texto\nsummary: done')).toBe('done')
    expect(extractSummary('texto\nTL;DR: corto')).toBe('corto')
    expect(extractSummary('texto\ntldr: corto')).toBe('corto')
  })

  it('markdown y viñetas', () => {
    expect(extractSummary('x\n**Resumen:** tests en verde.')).toBe('tests en verde.')
    expect(extractSummary('x\n**Resumen**: tests en verde.')).toBe('tests en verde.')
    expect(extractSummary('x\n**Resumen: tests en verde.**')).toBe('tests en verde.')
    expect(extractSummary('x\n- Resumen: con viñeta')).toBe('con viñeta')
    expect(extractSummary('x\n* **Resumen:** con viñeta y negrita')).toBe('con viñeta y negrita')
    expect(extractSummary('x\r\n  Resumen:   con espacios  \r\n')).toBe('con espacios')
  })

  it('si hay varias, la última', () => {
    expect(extractSummary('Resumen: primera\nmás texto\nResumen: última')).toBe('última')
  })

  it('null sin línea, vacía o con la palabra en medio de una frase', () => {
    expect(extractSummary(null)).toBeNull()
    expect(extractSummary('')).toBeNull()
    expect(extractSummary('Nada que resumir.')).toBeNull()
    expect(extractSummary('Resumen:   ')).toBeNull()
    expect(extractSummary('En resumen: no cuenta')).toBeNull()
    expect(extractSummary('Resumenes: no cuenta')).toBeNull()
  })

  it('recortada a 300 caracteres', () => {
    const s = extractSummary(`Resumen: ${'a'.repeat(1000)}`)
    expect(s).toHaveLength(MAX_SUMMARY_LINE)
    expect(s?.endsWith('…')).toBe(true)
  })
})

describe('parseHookPayload: last_assistant_message', () => {
  it('de Stop, recortado a 8000 caracteres; si no es texto, null', () => {
    expect(parseHookPayload({ last_assistant_message: 'Hecho.\nResumen: ok' }).lastAssistantMessage).toBe('Hecho.\nResumen: ok')
    expect(parseHookPayload({ last_assistant_message: 'x'.repeat(20_000) }).lastAssistantMessage).toHaveLength(8000)
    expect(parseHookPayload({ last_assistant_message: 42 }).lastAssistantMessage).toBeNull()
    expect(parseHookPayload({ last_assistant_message: '   ' }).lastAssistantMessage).toBeNull()
  })
})

describe('parseHookPayload: background_tasks y session_crons de Stop', () => {
  it('campo ausente (Claude Code antiguo) → null; arrays vacíos → [] y 0', () => {
    expect(parseHookPayload({}).backgroundTasks).toBeNull()
    expect(parseHookPayload({}).sessionCrons).toBeNull()
    expect(parseHookPayload({ background_tasks: 'x', session_crons: {} })).toMatchObject({ backgroundTasks: null, sessionCrons: null })
    expect(parseHookPayload({ background_tasks: [], session_crons: [] })).toMatchObject({ backgroundTasks: [], sessionCrons: 0 })
  })

  it('descarta las terminadas; un status desconocido o ausente cuenta como pendiente', () => {
    const tasks = parseHookPayload({
      background_tasks: [
        { type: 'shell', status: 'running', description: 'tail logs', command: 'tail -f x' },
        { type: 'shell', status: 'completed', description: 'npm test' },
        { type: 'subagent', status: 'Failed', description: 'falló' },
        { type: 'monitor', status: 'killed' },
        { type: 'workflow', status: 'pending', name: 'release' },
        { type: 'MCP task', status: 'algo-nuevo', tool: 'x' },
        { type: 'teammate' },
        'no es un objeto',
        null
      ]
    }).backgroundTasks
    expect(tasks).toEqual([
      { type: 'shell', description: 'tail logs' },
      { type: 'workflow', description: 'release' },
      { type: 'MCP task', description: null },
      { type: 'teammate', description: null }
    ])
  })

  it('descripción: description, o name, command o agent_type; primera línea recortada', () => {
    const [a, b, c] = parseHookPayload({
      background_tasks: [
        { type: 'shell', command: 'npm run dev\nsegunda' },
        { type: 'subagent', agent_type: 'Explore' },
        { type: 'shell', description: 'x'.repeat(500) }
      ]
    }).backgroundTasks ?? []
    expect(a).toEqual({ type: 'shell', description: 'npm run dev' })
    expect(b).toEqual({ type: 'subagent', description: 'Explore' })
    expect(c?.description).toHaveLength(MAX_TASK_DESCRIPTION)
    expect(c?.description?.endsWith('…')).toBe(true)
  })

  it('sin type → "task"; como mucho 10 tareas', () => {
    expect(parseHookPayload({ background_tasks: [{ status: 'running' }] }).backgroundTasks).toEqual([{ type: 'task', description: null }])
    const many = Array.from({ length: 25 }, (_, i) => ({ type: 'shell', description: `t${i}` }))
    expect(parseHookPayload({ background_tasks: many }).backgroundTasks).toHaveLength(MAX_BACKGROUND_TASKS)
  })

  it('session_crons: cuenta los objetos', () => {
    expect(parseHookPayload({ session_crons: [{ id: 'a' }, { id: 'b' }, 'x'] }).sessionCrons).toBe(2)
  })
})

describe('parseHookPayload: prompt de UserPromptSubmit', () => {
  it('recortado; vacío o no texto → null', () => {
    expect(parseHookPayload({ prompt: '/goal tests en verde' }).prompt).toBe('/goal tests en verde')
    expect(parseHookPayload({ prompt: 'x'.repeat(5000) }).prompt?.length).toBeLessThanOrEqual(200)
    expect(parseHookPayload({ prompt: '  ' }).prompt).toBeNull()
    expect(parseHookPayload({ prompt: 1 }).prompt).toBeNull()
  })
})

describe('parseHookPayload: PermissionRequest', () => {
  it('tool_input (el mismo objeto), permission_suggestions y cwd', () => {
    const input = { file_path: 'C:\\r\\a.txt', content: 'hola' }
    const suggestions = [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]
    const p = parseHookPayload({ tool_name: 'Write', tool_input: input, permission_suggestions: suggestions, cwd: 'C:\\r' })
    expect(p.toolInput).toBe(input)
    expect(p.permissionSuggestions).toEqual(suggestions)
    expect(p.cwd).toBe('C:\\r')
  })

  it('sin objeto o sin lista: null', () => {
    expect(parseHookPayload({ tool_input: 'x', permission_suggestions: {}, cwd: 3 })).toMatchObject({
      toolInput: null,
      permissionSuggestions: null,
      cwd: null
    })
    expect(parseHookPayload({ tool_input: [1] }).toolInput).toBeNull()
  })
})
