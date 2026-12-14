// `updates.jsonl` sintéticos con la estructura de §1.3 del diseño y contenido inventado.

import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseTurnTimeline } from '@shared/turnSchemas'
import { rebuildTurn } from '../../agents/turnTimeline'
import { createGrokAdapter } from './grokAdapter'
import { createGrokTurnReader, GrokTurnParser, resolveGrokUpdates } from './grokTurnReader'

const AGENT = '00000000-0000-4000-8000-0000000000bb'
const SESSION = 'cccccccc-2222-4333-8444-555555555555'
let home: string

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'orq-grok-'))
})
afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true })
})

const upd = (promptId: string, update: Record<string, unknown>) =>
  JSON.stringify({ method: 'session/update', params: { sessionId: SESSION, update, _meta: { promptId, turnStartMs: 1 } }, timestamp: '2026-12-14T10:00:00Z' })

function turn(promptId: string, text: string, cancelled = false): string[] {
  return [
    upd(promptId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: text.slice(0, 3) } }),
    upd(promptId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: text.slice(3) } }),
    upd(promptId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'PIENSO' } }),
    upd(promptId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Voy ' } }),
    upd(promptId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a ello' } }),
    upd(promptId, { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'read', rawInput: { path: 'C:\\repo\\a.ts' }, _meta: { 'x.ai/tool': { name: 'read_file', kind: 'read' } } }),
    upd(promptId, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', kind: 'read' }),
    upd(promptId, { sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'write', rawInput: { path: 'C:\\repo\\hola.txt', content: 'NO' }, _meta: { 'x.ai/tool': { name: 'write' } } }),
    upd(promptId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c2',
      status: 'completed',
      content: [{ type: 'diff', path: 'C:\\repo\\hola.txt', oldText: null, newText: 'uno\ndos' }]
    }),
    upd(promptId, { sessionUpdate: 'tool_call', toolCallId: 'c3', title: 'run', rawInput: { command: 'npm test' }, _meta: { 'x.ai/tool': { name: 'run_terminal_command' } } }),
    upd(promptId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c3',
      status: 'completed',
      rawOutput: { type: 'Bash', exit_code: 1, timed_out: false, truncated: false, output_for_prompt: 'Tests  1 failed | 4 passed (5)' }
    }),
    upd(promptId, { sessionUpdate: 'hook_execution', name: 'x' }),
    upd(promptId, { sessionUpdate: 'turn_completed', prompt_id: promptId, stop_reason: cancelled ? 'cancelled' : 'end_turn', elapsed_ms: 10, usage: { input_tokens: 100, output_tokens: 20 } })
  ]
}

async function sessionFile(lines: string[]): Promise<string> {
  const dir = join(home, 'sessions', 'C--repo', SESSION)
  await fs.mkdir(dir, { recursive: true })
  const file = join(dir, 'updates.jsonl')
  await fs.writeFile(file, `${lines.join('\n')}\n`)
  return file
}

describe('GrokTurnReader', () => {
  it('un turno: prompt por trozos, mensaje, lectura, escritura con líneas, test fallido y tokens', async () => {
    const file = await sessionFile([...turn('p1', 'Primero'), ...turn('p2', 'Haz el saludo')])
    const t = await createGrokTurnReader(file, 'C:\\repo', 'win32').timeline(AGENT, 'p2', { turn: 'current' })
    expect(parseTurnTimeline(t)).not.toBeNull()
    expect(t.source).toBe('session')
    expect(t.entries.map((e) => e.action)).toEqual(['prompt', 'say', 'read', 'create', 'test', 'end'])
    expect(t.entries[0]?.target).toBe('Haz el saludo')
    expect(t.entries[1]?.target).toBe('Voy a ello')
    expect(t.entries[3]).toMatchObject({ target: 'hola.txt', lines: { added: 2, removed: 0 } })
    expect(t.entries[4]).toMatchObject({ outcome: 'failed', target: 'npm test' })
    expect(t.tokens).toEqual({ input: 100, output: 20 })
    expect(JSON.stringify(t)).not.toContain('PIENSO')
    expect(JSON.stringify(t)).not.toContain('"NO"')
  })

  it('el turno anterior; uno cancelado queda interrumpido', async () => {
    const file = await sessionFile([...turn('p1', 'Primero', true), ...turn('p2', 'Segundo')])
    const reader = createGrokTurnReader(file, null, 'win32')
    const prev = await reader.timeline(AGENT, 'p2', { turn: 'previous' })
    expect(prev.entries[0]?.target).toBe('Primero')
    expect(prev.entries[prev.entries.length - 1]?.action).toBe('interrupt')
  })

  it('reconstrucción del digest con el mismo reductor', () => {
    const parser = new GrokTurnParser(0, 'C:\\repo', true)
    for (const l of turn('p1', 'Saluda')) parser.line(Buffer.from(l))
    const ctx = { provider: 'grok' as const, cwd: 'C:\\repo', caseInsensitive: true, unavailable: ['answerInApp' as const], now: 'x' }
    const d = rebuildTurn(parser.segments[0]!, ctx, 1).digest
    expect(d).toMatchObject({ provider: 'grok', phase: 'done', partial: false, asked: { text: 'Saluda' } })
    expect(d.files).toEqual([{ path: 'hola.txt', change: 'created', added: 2, removed: 0, touches: 1 }])
    expect(d.tests).toMatchObject({ outcome: 'failed', failed: 1, passed: 4 })
    expect(d.commands.recent[0]).toMatchObject({ exitCode: 1, outcome: 'failed' })
  })

  it('rutas: solo dentro de <GROK_HOME>/sessions y con un id de sesión válido', async () => {
    const file = await sessionFile(turn('p1', 'x'))
    expect(await resolveGrokUpdates(home, SESSION)).toBe(await fs.realpath(file))
    expect(await resolveGrokUpdates(home, '../config')).toBeNull()
    expect(await resolveGrokUpdates(home, 'nope')).toBeNull()
    expect(await resolveGrokUpdates(join(home, 'otra'), SESSION)).toBeNull()
    const adapter = createGrokAdapter()
    const reader = await adapter.turnReader?.({ env: { GROK_HOME: home }, sessionId: SESSION, transcriptPath: null, cwd: null, platform: 'win32' })
    expect(reader?.file).toBe(await fs.realpath(file))
    expect(await adapter.turnReader?.({ env: {}, sessionId: SESSION, transcriptPath: null, cwd: null, platform: 'win32' })).toBeNull()
  })
})
