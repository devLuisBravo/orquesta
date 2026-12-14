import { describe, expect, it } from 'vitest'
import { claudeTurnEvent } from './claudeTurn'

describe('claudeTurnEvent', () => {
  it('UserPromptSubmit: prompt entero (hasta el tope) y prompt_id', () => {
    const long = 'a'.repeat(5000)
    const e = claudeTurnEvent('UserPromptSubmit', { prompt: long, prompt_id: 'p-1' })
    expect(e).toMatchObject({ type: 'prompt', promptId: 'p-1' })
    expect(e?.type === 'prompt' && e.text.length).toBe(4001)
    expect(claudeTurnEvent('UserPromptSubmit', {})).toBeNull()
  })

  it('PreToolUse: herramienta normalizada y su resumen', () => {
    expect(claudeTurnEvent('PreToolUse', { tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } })).toEqual({
      type: 'tool-start',
      toolUseId: 't1',
      tool: { kind: 'command', command: 'npm test' },
      summary: 'Bash npm test'
    })
    expect(claudeTurnEvent('PreToolUse', { tool_name: 'mcp__github__create_issue', tool_input: {} })).toMatchObject({
      tool: { kind: 'mcp', target: 'github' }
    })
    expect(claudeTurnEvent('PreToolUse', { tool_name: 'Grep', tool_input: { pattern: 'foo' } })).toMatchObject({
      tool: { kind: 'search', target: 'foo' }
    })
  })

  it('PostToolUse de Write: creado y líneas del parche, sin contenido', () => {
    const e = claudeTurnEvent('PostToolUse', {
      tool_name: 'Write',
      tool_use_id: 'w',
      tool_input: { file_path: 'C:/r/a.ts', content: 'x\ny' },
      tool_response: { type: 'create', filePath: 'C:/r/a.ts', structuredPatch: [{ lines: ['+x', '+y'] }] }
    })
    expect(e).toMatchObject({ type: 'tool-end', outcome: 'ok', fileChange: 'created', lines: { added: 2, removed: 0 }, output: null })
    expect(JSON.stringify(e)).not.toContain('"x\\ny"')
  })

  it('PostToolUse de Edit: líneas + y −', () => {
    const e = claudeTurnEvent('PostToolUse', {
      tool_name: 'Edit',
      tool_input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' },
      tool_response: { structuredPatch: [{ lines: [' ctx', '-a', '+b', '+c'] }] }
    })
    expect(e).toMatchObject({ tool: { kind: 'edit', path: 'a.ts' }, lines: { added: 2, removed: 1 } })
  })

  it('PostToolUse de Bash: final de stdout y stderr', () => {
    const e = claudeTurnEvent('PostToolUse', {
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      tool_response: { stdout: 'x'.repeat(10_000) + 'FIN', stderr: 'aviso' }
    })
    expect(e?.type === 'tool-end' && e.output?.endsWith('FIN\naviso')).toBe(true)
    expect(e?.type === 'tool-end' && e.output?.length).toBe(4096)
  })

  it('PostToolUseFailure: «Exit code N» y salida del error; is_interrupt → interrumpido', () => {
    const e = claudeTurnEvent('PostToolUseFailure', {
      tool_name: 'Bash',
      tool_use_id: 'b',
      tool_input: { command: 'exit 3' },
      error: 'Exit code 3\n\n\n(Bash returned no output)',
      is_interrupt: false
    })
    expect(e).toMatchObject({ type: 'tool-end', outcome: 'failed', exitCode: 3 })
    expect(e?.type === 'tool-end' && e.output).toContain('Exit code 3')
    expect(claudeTurnEvent('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'x' }, error: 'x', is_interrupt: true })).toMatchObject({
      outcome: 'interrupted',
      exitCode: null
    })
  })

  it('otros eventos: nada', () => {
    expect(claudeTurnEvent('Stop', { last_assistant_message: 'x' })).toBeNull()
  })
})
