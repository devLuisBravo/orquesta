// Transcripts sintéticos con la estructura de §1.2 del diseño y contenido inventado.

import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseTurnTimeline } from '@shared/turnSchemas'
import { findTurnStart, rebuildTurn } from '../agents/turnTimeline'
import type { TurnContext } from '../agents/turnDigest'
import { createClaudeAdapter } from '../providers/claude/claudeAdapter'
import { ClaudeTurnParser, claudePromptMarker, createClaudeTurnReader } from './claudeTurnReader'

const AGENT = '00000000-0000-4000-8000-0000000000aa'
const CWD = 'C:/repo'
let dir: string
let file: string
let n = 0

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orq-turn-'))
  file = join(dir, 's.jsonl')
  n = 0
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const ts = (): string => `2026-12-14T10:00:${String(n++ % 60).padStart(2, '0')}.000Z`
const base = (promptId: string) => ({ uuid: `u${n}`, parentUuid: null, timestamp: ts(), sessionId: 's', cwd: CWD, isSidechain: false, promptId })
const prompt = (promptId: string, text: string) => JSON.stringify({ type: 'user', ...base(promptId), message: { role: 'user', content: text } })
const say = (promptId: string, id: string, text: string) =>
  JSON.stringify({
    type: 'assistant',
    ...base(promptId),
    message: { id, role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 2 } }
  })
const toolUse = (promptId: string, id: string, name: string, input: Record<string, unknown>) =>
  JSON.stringify({
    type: 'assistant',
    ...base(promptId),
    message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'thinking', thinking: 'SECRETO' }, { type: 'tool_use', id, name, input }] }
  })
const toolResult = (promptId: string, id: string, content: string, isError: boolean, toolUseResult: unknown) =>
  JSON.stringify({
    type: 'user',
    ...base(promptId),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
    toolUseResult
  })
const end = () => JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 1000, timestamp: ts(), isSidechain: false })
const noise = () => JSON.stringify({ type: 'api-request-blob', data: 'x'.repeat(100) })

function turnLines(promptId: string, text: string): string[] {
  return [
    prompt(promptId, text),
    noise(),
    say(promptId, 'm1', 'Voy a mirar.\nDetalle'),
    toolUse(promptId, 'r1', 'Read', { file_path: `${CWD}/src/a.ts` }),
    toolResult(promptId, 'r1', 'contenido', false, { file: { filePath: `${CWD}/src/a.ts`, content: 'NO' } }),
    toolUse(promptId, 'r2', 'Read', { file_path: `${CWD}/src/b.ts` }),
    toolResult(promptId, 'r2', 'contenido', false, {}),
    toolUse(promptId, 'e1', 'Edit', { file_path: `${CWD}/src/a.ts`, old_string: 'OLD', new_string: 'NEW' }),
    toolResult(promptId, 'e1', 'ok', false, { filePath: `${CWD}/src/a.ts`, structuredPatch: [{ lines: [' x', '-a', '+b', '+c'] }], originalFile: 'NO' }),
    toolUse(promptId, 'w1', 'Write', { file_path: `${CWD}/src/n.ts`, content: 'NO' }),
    toolResult(promptId, 'w1', 'ok', false, { type: 'create', filePath: `${CWD}/src/n.ts`, structuredPatch: [{ lines: ['+1'] }] }),
    toolUse(promptId, 'b1', 'Bash', { command: 'npm test' }),
    toolResult(promptId, 'b1', 'Exit code 1\nFAIL a.test.ts\n      Tests  1 failed | 2 passed (3)', true, 'Error: Exit code 1'),
    toolUse(promptId, 'a1', 'Agent', { subagent_type: 'Explore', description: 'Busca', prompt: 'x' }),
    toolResult(promptId, 'a1', 'hecho', false, { agentId: 'sub1', status: 'completed' }),
    end()
  ]
}

async function write(lines: string[]): Promise<void> {
  await fs.writeFile(file, `${lines.join('\n')}\n`)
}

const ctx: TurnContext = { provider: 'claude', cwd: CWD, caseInsensitive: true, unavailable: [], now: '2026-12-14T11:00:00.000Z' }

describe('ClaudeTurnReader', () => {
  it('un turno a mitad de archivo: entradas, agrupado, resultados y tokens; nada de thinking ni contenido', async () => {
    await write([...turnLines('p1', 'Primero'), ...turnLines('p2', 'Arregla el login'), ...turnLines('p3', 'Último')])
    const reader = createClaudeTurnReader(file, 'win32')
    const t = await reader.timeline(AGENT, 'p2', { turn: 'current' })
    expect(parseTurnTimeline(t)).not.toBeNull()
    expect(t.promptId).toBe('p2')
    expect(t.source).toBe('transcript')
    const actions = t.entries.map((e) => e.action)
    expect(actions).toEqual(['prompt', 'say', 'read', 'edit', 'create', 'test', 'subagent-start', 'subagent-end', 'end'])
    expect(t.entries[0]?.target).toBe('Arregla el login')
    expect(t.entries[2]).toMatchObject({ action: 'read', count: 2, target: 'a.ts, b.ts' })
    expect(t.entries[3]).toMatchObject({ target: 'src/a.ts', lines: { added: 2, removed: 1 }, outcome: 'ok' })
    expect(t.entries[4]).toMatchObject({ target: 'src/n.ts', action: 'create' })
    expect(t.entries[5]).toMatchObject({ target: 'npm test', outcome: 'failed' })
    expect(t.entries[5]?.detail).toContain('1 failed')
    expect(t.entries[6]).toMatchObject({ subagentId: 'sub1', outcome: 'ok' })
    expect(t.tokens).toEqual({ input: 12, output: 5 })
    const json = JSON.stringify(t)
    expect(json).not.toContain('SECRETO')
    expect(json).not.toContain('NO"')
    expect(json).not.toContain('OLD')
  })

  it('el turno anterior y el actual sin promptId (sesión antigua)', async () => {
    await write([...turnLines('p1', 'Primero'), ...turnLines('p2', 'Segundo')])
    const reader = createClaudeTurnReader(file, 'win32')
    expect((await reader.timeline(AGENT, null, { turn: 'current' })).entries[0]?.target).toBe('Segundo')
    expect((await reader.timeline(AGENT, null, { turn: 'previous' })).entries[0]?.target).toBe('Primero')
    const fresh = createClaudeTurnReader(file, 'win32')
    expect((await fresh.timeline(AGENT, 'p2', { turn: 'previous' })).entries[0]?.target).toBe('Primero')
  })

  it('incremental: lo nuevo con afterSeq y epoch; lo que cambió vuelve con su seq', async () => {
    const lines = turnLines('p1', 'Hola').slice(0, 12)
    await write(lines)
    const reader = createClaudeTurnReader(file, 'win32')
    const first = await reader.timeline(AGENT, 'p1', { turn: 'current' })
    const test = first.entries.find((e) => e.action === 'test')
    expect(test?.outcome).toBe('running')
    await fs.appendFile(file, `${toolResult('p1', 'b1', 'ok', false, { stdout: 'Tests  3 passed (3)' })}\n${end()}\n`)
    const next = await reader.timeline(AGENT, 'p1', { turn: 'current', afterSeq: first.lastSeq, epoch: first.epoch })
    expect(next.epoch).toBe(first.epoch)
    expect(next.entries.map((e) => e.action)).toEqual(['test', 'end'])
    expect(next.entries[0]).toMatchObject({ seq: test?.seq, outcome: 'ok' })
  })

  it('archivo que encoge: otra época', async () => {
    await write(turnLines('p1', 'Uno'))
    const reader = createClaudeTurnReader(file, 'win32')
    const a = await reader.timeline(AGENT, 'p1', { turn: 'current' })
    await write(turnLines('p9', 'Otro').slice(0, 3))
    const b = await reader.timeline(AGENT, 'p9', { turn: 'current', afterSeq: a.lastSeq, epoch: a.epoch })
    expect(b.epoch).not.toBe(a.epoch)
    expect(b.entries[0]?.target).toBe('Otro')
  })

  it('línea de 300 KB: no se parsea, pero su resultado se casa por bytes', async () => {
    const big = toolResult('p1', 'b1', `Exit code 2\n${'y'.repeat(300 * 1024)}`, true, 'Error')
    await write([prompt('p1', 'x'), toolUse('p1', 'b1', 'Bash', { command: 'npm run build' }), big, end()])
    const t = await createClaudeTurnReader(file, 'win32').timeline(AGENT, 'p1', { turn: 'current' })
    expect(t.entries.find((e) => e.action === 'run')).toMatchObject({ outcome: 'failed' })
    expect(JSON.stringify(t)).not.toContain('yyyy')
  })

  it('mensajes que no son encargos e interrupción', async () => {
    await write([
      prompt('p1', 'Haz algo'),
      prompt('p1', '<system-reminder>no</system-reminder>'),
      JSON.stringify({ type: 'user', ...base('p1'), isMeta: true, message: { content: 'meta' } }),
      prompt('p1', 'y también esto'),
      toolUse('p1', 'b1', 'Bash', { command: 'sleep 10' }),
      prompt('p1', '[Request interrupted by user]')
    ])
    const t = await createClaudeTurnReader(file, 'win32').timeline(AGENT, 'p1', { turn: 'current' })
    expect(t.entries.map((e) => e.action)).toEqual(['prompt', 'prompt', 'run', 'interrupt'])
    expect(t.entries[2]?.outcome).toBe('interrupted')
  })

  it('búsqueda hacia atrás: el principio del turno sin parsear y con tope', async () => {
    const lines = [...turnLines('p1', 'Uno'), ...turnLines('p2', 'Dos')]
    await write(lines)
    const start = await findTurnStart(file, claudePromptMarker('p2'))
    const content = await fs.readFile(file, 'utf8')
    expect(content.slice(start ?? 0).startsWith(prompt('p2', 'Dos').slice(0, 20))).toBe(true)
    expect(await findTurnStart(file, claudePromptMarker('nada'))).toBeNull()
    // Más allá del tope no se busca.
    await fs.writeFile(file, `${prompt('px', 'lejos')}\n${noise().repeat(1)}\n${'z'.repeat(5 * 1024 * 1024)}\n`)
    expect(await findTurnStart(file, claudePromptMarker('px'))).toBeNull()
  })

  it('reconstrucción del digest: completo o parcial', () => {
    const parser = new ClaudeTurnParser(0, true)
    for (const l of turnLines('p1', 'Arregla')) parser.line(Buffer.from(l))
    const full = rebuildTurn(parser.segments[0]!, ctx, 1)
    expect(full.digest).toMatchObject({ turn: 1, phase: 'done', partial: false, promptId: 'p1' })
    expect(full.digest.asked?.text).toBe('Arregla')
    expect(full.digest.files.map((f) => f.path)).toEqual(['src/n.ts', 'src/a.ts'])
    expect(full.digest.tests).toMatchObject({ outcome: 'failed', failed: 1, passed: 2 })
    expect(full.digest.failure).toMatchObject({ kind: 'command', exitCode: 1 })
    expect(full.digest.tokens).toEqual({ input: 12, output: 5 })

    const mid = new ClaudeTurnParser(0, true)
    for (const l of turnLines('p1', 'Arregla').slice(3, 9)) mid.line(Buffer.from(l))
    const partial = rebuildTurn(mid.segments[0]!, ctx, 3)
    expect(partial.digest).toMatchObject({ turn: 3, phase: 'working', partial: true, asked: null })
    expect(partial.digest.unavailable).toContain('asked')
    expect(partial.digest.files).toHaveLength(1)
  })

  it('el adaptador solo abre un transcript dentro de projects de la cuenta', async () => {
    const projects = join(dir, 'projects', 'C--repo')
    await fs.mkdir(projects, { recursive: true })
    const inside = join(projects, 's.jsonl')
    await fs.writeFile(inside, `${prompt('p1', 'x')}\n`)
    await write([prompt('p1', 'x')])
    const adapter = createClaudeAdapter()
    const env = { CLAUDE_CONFIG_DIR: dir }
    const ok = await adapter.turnReader?.({ env, sessionId: 's', transcriptPath: inside, cwd: CWD, platform: process.platform })
    expect(ok?.file).toBe(await fs.realpath(inside))
    expect(await adapter.turnReader?.({ env, sessionId: 's', transcriptPath: file, cwd: CWD, platform: process.platform })).toBeNull()
    expect(await adapter.turnReader?.({ env, sessionId: 's', transcriptPath: null, cwd: CWD, platform: process.platform })).toBeNull()
  })
})
