import { describe, expect, it } from 'vitest'
import { GROK_HOOK_EVENTS, grokHookUrl, grokToolSummary, hooksFileContent, mapGrokHook } from './grokHooks'

const MAIN = 'aaaaaaaa-2222-4333-8444-555555555555'
const SUB = 'bbbbbbbb-2222-4333-8444-555555555555'
const PROMPT = 'cccccccc-2222-4333-8444-555555555555'

/** Lo común de todos los eventos, con cada campo en las dos grafías (fase 0). */
function payload(event: string, session: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const snake = event.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()
  return {
    hookEventName: snake,
    hook_event_name: event,
    sessionId: session,
    session_id: session,
    permissionMode: 'default',
    permission_mode: 'default',
    transcriptPath: `C:\\grok\\sessions\\${session}.jsonl`,
    transcript_path: `C:\\grok\\sessions\\${session}.jsonl`,
    cwd: 'C:\\repo',
    workspaceRoot: 'C:\\repo',
    timestamp: '2026-12-13T10:00:00Z',
    ...extra
  }
}

describe('archivo de hooks de Grok', () => {
  it('un hook http por evento, con el token y el agente en la URL (variables, nunca valores)', () => {
    const file = JSON.parse(hooksFileContent()) as { hooks: Record<string, { hooks: { type: string; url: string; timeout: number }[] }[]> }
    expect(Object.keys(file.hooks)).toEqual([...GROK_HOOK_EVENTS])
    const stop = file.hooks['Stop']?.[0]?.hooks[0]
    expect(stop).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:${ORQUESTA_PORT}/hook/${ORQUESTA_TOKEN}/${ORQUESTA_AGENT_ID}/Stop',
      timeout: 5
    })
    expect(grokHookUrl('Notification')).toMatch(/\/Notification$/)
    // Grok no admite cabeceras: no se mandan.
    expect(hooksFileContent()).not.toContain('headers')
    expect(GROK_HOOK_EVENTS).not.toContain('PermissionRequest')
  })
})

describe('mapGrokHook (payloads de la fase 0)', () => {
  it('UserPromptSubmit del principal → trabajando, con el prompt', () => {
    const action = mapGrokHook('UserPromptSubmit', payload('UserPromptSubmit', MAIN, { prompt: 'hola', promptId: PROMPT, prompt_id: PROMPT }), MAIN)
    expect(action).toMatchObject({ kind: 'hook', hook: { event: 'UserPromptSubmit', sessionId: MAIN, agentId: null, prompt: 'hola' } })
  })

  it('el UserPromptSubmit de un subagente no lleva subagentType: se reconoce por la sesión y se ignora', () => {
    expect(mapGrokHook('UserPromptSubmit', payload('UserPromptSubmit', SUB, { prompt: 'tarea', promptId: PROMPT }), MAIN)).toEqual({ kind: 'ignore' })
  })

  it('PreToolUse y PostToolUse del principal: herramienta con su resumen', () => {
    const body = payload('PreToolUse', MAIN, {
      toolName: 'write',
      tool_name: 'write',
      toolUseId: 't1',
      tool_use_id: 't1',
      toolInput: { path: 'C:\\repo\\hola.txt', content: 'hola' },
      tool_input: { path: 'C:\\repo\\hola.txt', content: 'hola' }
    })
    expect(mapGrokHook('PreToolUse', body, MAIN)).toMatchObject({
      kind: 'hook',
      hook: { event: 'PreToolUse', agentId: null, toolName: 'write', toolUseId: 't1', toolSummary: 'write hola.txt' }
    })
    const post = mapGrokHook('PostToolUse', { ...body, toolResult: 'ok', durationMs: 4 }, MAIN)
    expect(post).toMatchObject({ kind: 'hook', hook: { event: 'PostToolUse', agentId: null } })
    expect(mapGrokHook('PostToolUseFailure', body, MAIN)).toMatchObject({ kind: 'hook', hook: { event: 'PostToolUse' } })
  })

  it('herramienta dentro de un subagente: del subagente, sin cambiar la sesión del agente', () => {
    const body = payload('PreToolUse', SUB, {
      tool_name: 'run_terminal_command',
      tool_input: { command: 'npm test\nmás' },
      subagentType: 'explore',
      subagent_type: 'explore'
    })
    expect(mapGrokHook('PreToolUse', body, MAIN)).toMatchObject({
      kind: 'hook',
      hook: { event: 'PreToolUse', sessionId: null, agentId: SUB, agentType: 'explore', toolSummary: 'run_terminal_command npm test' }
    })
  })

  it('Notification: permission_prompt → te necesita (también el de un subagente, que llega con la sesión principal)', () => {
    const body = payload('Notification', MAIN, {
      notificationType: 'permission_prompt',
      notification_type: 'permission_prompt',
      message: 'Tool permission requested',
      level: 'info'
    })
    expect(mapGrokHook('Notification', body, MAIN)).toMatchObject({
      kind: 'hook',
      hook: { event: 'Notification', notificationType: 'permission_prompt', agentId: null }
    })
  })

  it('Notification idle_prompt (~60 s después de Stop) se ignora', () => {
    const body = payload('Notification', MAIN, { notificationType: 'idle_prompt', notification_type: 'idle_prompt', message: 'Waiting for your next prompt' })
    expect(mapGrokHook('Notification', body, MAIN)).toEqual({ kind: 'ignore' })
  })

  it('Stop de fin de turno → listo, con el último mensaje (para el resumen)', () => {
    const body = payload('Stop', MAIN, {
      reason: 'end_turn',
      promptId: PROMPT,
      prompt_id: PROMPT,
      lastAssistantMessage: 'Hecho.\n\nResumen: creé hola.txt',
      last_assistant_message: 'Hecho.\n\nResumen: creé hola.txt',
      stopHookActive: false,
      backgroundTasks: [],
      background_tasks: [],
      sessionCrons: []
    })
    expect(mapGrokHook('Stop', body, MAIN)).toMatchObject({
      kind: 'hook',
      hook: { event: 'Stop', agentId: null, lastAssistantMessage: 'Hecho.\n\nResumen: creé hola.txt', backgroundTasks: [] }
    })
  })

  it('Stop falso al salir (reason shutdown o sin promptId): se ignora', () => {
    expect(mapGrokHook('Stop', payload('Stop', MAIN, { reason: 'shutdown' }), MAIN)).toEqual({ kind: 'ignore' })
    expect(mapGrokHook('Stop', payload('Stop', MAIN, { reason: 'end_turn', last_assistant_message: 'x' }), MAIN)).toEqual({ kind: 'ignore' })
  })

  it('StopCancelled → interrumpido; PermissionDenied → interrumpido si esperaba al usuario', () => {
    const cancelled = payload('StopCancelled', MAIN, {
      reason: 'permission_rejected',
      cancelledBy: 'user',
      reasonDetails: 'x',
      last_assistant_message: ''
    })
    expect(mapGrokHook('StopCancelled', cancelled, MAIN)).toEqual({ kind: 'interrupted' })
    const denied = payload('PermissionDenied', MAIN, { toolName: 'write', tool_name: 'write', toolUseId: 't2' })
    expect(mapGrokHook('PermissionDenied', denied, MAIN)).toEqual({ kind: 'denied' })
  })

  it('StopFailure → error', () => {
    expect(mapGrokHook('StopFailure', payload('StopFailure', MAIN, { reason: 'rate_limit' }), MAIN)).toMatchObject({
      kind: 'hook',
      hook: { event: 'StopFailure' }
    })
  })

  it('SubagentStart y SubagentStop: el subagente con su tipo y su último mensaje', () => {
    const start = payload('SubagentStart', MAIN, { subagentId: SUB, subagent_id: SUB, subagentType: 'explore', description: 'Buscar' })
    expect(mapGrokHook('SubagentStart', start, MAIN)).toMatchObject({
      kind: 'hook',
      hook: { event: 'SubagentStart', agentId: SUB, agentType: 'explore', sessionId: null }
    })
    const stop = payload('SubagentStop', SUB, {
      subagentId: SUB,
      subagentType: 'explore',
      phase: 'gate',
      last_assistant_message: 'Encontrado'
    })
    expect(mapGrokHook('SubagentStop', stop, MAIN)).toMatchObject({
      kind: 'hook',
      hook: { event: 'SubagentStop', agentId: SUB, lastAssistantMessage: 'Encontrado' }
    })
  })

  it('SessionEnd: el del principal → salida (sin cambiar la actividad); el de un subagente se ignora', () => {
    expect(mapGrokHook('SessionEnd', payload('SessionEnd', MAIN, { reason: 'shutdown' }), MAIN)).toMatchObject({
      kind: 'hook',
      hook: { event: 'SessionEnd', reason: 'shutdown' }
    })
    expect(mapGrokHook('SessionEnd', payload('SessionEnd', SUB, { reason: 'shutdown', subagentType: 'explore' }), MAIN)).toEqual({
      kind: 'ignore'
    })
  })

  it('SessionStart: la misma sesión (arranque o reanudación) nada; otra sin subagentType es un /clear', () => {
    expect(mapGrokHook('SessionStart', payload('SessionStart', MAIN, { source: 'new' }), MAIN)).toEqual({ kind: 'ignore' })
    expect(mapGrokHook('SessionStart', payload('SessionStart', MAIN, { source: 'load' }), MAIN)).toEqual({ kind: 'ignore' })
    expect(mapGrokHook('SessionStart', payload('SessionStart', SUB, { source: 'new' }), MAIN)).toMatchObject({
      kind: 'hook',
      hook: { event: 'SessionEnd', reason: 'clear', sessionId: SUB }
    })
  })

  it('cuerpo raro o evento desconocido: se ignora sin lanzar', () => {
    expect(mapGrokHook('PreCompact', payload('PreCompact', MAIN), MAIN)).toEqual({ kind: 'ignore' })
    expect(mapGrokHook('Stop', null, MAIN)).toEqual({ kind: 'ignore' })
    expect(mapGrokHook('UserPromptSubmit', 'texto', MAIN)).toMatchObject({ kind: 'hook' })
  })

  it('grokToolSummary', () => {
    expect(grokToolSummary('spawn_subagent', { description: 'Revisar tests' })).toBe('spawn_subagent Revisar tests')
    expect(grokToolSummary('read_file', { file_path: '/a/b/c.ts' })).toBe('read_file c.ts')
    expect(grokToolSummary('todo', null)).toBe('todo')
  })
})

describe('resumen del turno desde los hooks de Grok', () => {
  const turnOf = (event: string, body: Record<string, unknown>): unknown => {
    const action = mapGrokHook(event, body, MAIN)
    return action.kind === 'hook' ? (action.hook.turn ?? null) : null
  }

  it('UserPromptSubmit: el prompt y su promptId', () => {
    expect(turnOf('UserPromptSubmit', payload('UserPromptSubmit', MAIN, { prompt: 'Haz X', promptId: PROMPT }))).toEqual({
      type: 'prompt',
      promptId: PROMPT,
      text: 'Haz X'
    })
  })

  it('PreToolUse del principal → tool-start; el de un subagente no entra en «Hizo»', () => {
    const input = { command: 'npm test' }
    expect(turnOf('PreToolUse', payload('PreToolUse', MAIN, { toolName: 'run_terminal_command', toolUseId: 't1', toolInput: input }))).toEqual({
      type: 'tool-start',
      toolUseId: 't1',
      tool: { kind: 'command', command: 'npm test' },
      summary: 'run_terminal_command npm test'
    })
    expect(turnOf('PreToolUse', payload('PreToolUse', SUB, { toolName: 'run_terminal_command', toolInput: input }))).toBeNull()
  })

  it('PostToolUse de run_terminal_command: exit_code y salida', () => {
    const body = payload('PostToolUse', MAIN, {
      toolName: 'run_terminal_command',
      toolUseId: 't1',
      toolInput: { command: 'npm test' },
      toolResult: { type: 'Bash', command: 'npm test', exit_code: 1, output_for_prompt: 'Tests  1 failed (1)' }
    })
    expect(turnOf('PostToolUse', body)).toMatchObject({ type: 'tool-end', outcome: 'failed', exitCode: 1, output: 'Tests  1 failed (1)' })
    const ok = payload('PostToolUse', MAIN, {
      toolName: 'run_terminal_command',
      toolInput: { command: 'ls' },
      toolResult: { type: 'Bash', exit_code: 0, output_for_prompt: 'a' }
    })
    expect(turnOf('PostToolUse', ok)).toMatchObject({ outcome: 'ok', exitCode: 0 })
  })

  it('write y search_replace: archivo (sin saber si se creó) y sin líneas', () => {
    const w = payload('PostToolUse', MAIN, { toolName: 'write', toolInput: { path: 'C:\\repo\\hola.txt', content: 'x' }, toolResult: {} })
    expect(turnOf('PostToolUse', w)).toMatchObject({ tool: { kind: 'write', path: 'C:\\repo\\hola.txt' }, fileChange: 'unknown', lines: null })
    const e = payload('PostToolUse', MAIN, { toolName: 'search_replace', toolInput: { file_path: 'a.ts' }, toolResult: {} })
    expect(turnOf('PostToolUse', e)).toMatchObject({ tool: { kind: 'edit', path: 'a.ts' }, outcome: 'ok' })
  })

  it('PostToolUseFailure: fallo al despachar', () => {
    const body = payload('PostToolUseFailure', MAIN, { toolName: 'use_tool', toolInput: { server: 'linear' }, error: 'MCP error' })
    expect(turnOf('PostToolUseFailure', body)).toMatchObject({ outcome: 'failed', tool: { kind: 'mcp', target: 'linear' } })
  })

  it('StopFailure: el tipo de error', () => {
    expect(turnOf('StopFailure', payload('StopFailure', MAIN, { reason: 'rate_limit' }))).toEqual({
      type: 'failure',
      failure: { kind: 'api', text: 'rate_limit', detail: null }
    })
  })
})
