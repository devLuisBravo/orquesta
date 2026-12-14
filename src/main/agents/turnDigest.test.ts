import { describe, expect, it } from 'vitest'
import { MAX_DIGEST_BYTES, MAX_DIGEST_FILES, MAX_FOLLOW_UPS } from '@shared/turn'
import { parseTurnDigest } from '@shared/turnSchemas'
import { cleanPrompt, initialTurnState, reduceTurn, relativePath } from './turnDigest'
import type { NormalizedTool, TurnContext, TurnEvent, TurnState } from './turnDigest'

const CWD = 'C:/repo'

function ctx(patch: Partial<TurnContext> = {}): TurnContext {
  return { provider: 'claude', cwd: CWD, caseInsensitive: true, unavailable: [], now: '2026-12-14T10:00:00.000Z', ...patch }
}

function run(events: TurnEvent[], c: Partial<TurnContext> = {}, from?: TurnState): TurnState {
  let s = from ?? initialTurnState(c.provider ?? 'claude')
  events.forEach((e, i) => {
    s = reduceTurn(s, e, ctx({ now: `2026-12-14T10:00:${String(i).padStart(2, '0')}.000Z`, ...c }))
  })
  return s
}

const prompt = (text: string, promptId: string | null = 'p1'): TurnEvent => ({ type: 'prompt', promptId, text })
const start = (id: string, tool: NormalizedTool, summary = 'x'): TurnEvent => ({
  type: 'tool-start',
  toolUseId: id,
  tool,
  summary
})
const end = (
  id: string,
  tool: NormalizedTool,
  patch: Partial<Extract<TurnEvent, { type: 'tool-end' }>> = {}
): TurnEvent => ({ type: 'tool-end', toolUseId: id, tool, outcome: 'ok', exitCode: null, output: null, fileChange: null, lines: null, ...patch })

describe('reduceTurn', () => {
  it('un encargo de otro agente: «Le pidió …» y el texto sin la cabecera', () => {
    const s = run([prompt('[Orquesta] Mensaje del agente «api-auth» (no es del usuario):\nRevisa el login')])
    expect(s.digest.asked).toMatchObject({ text: 'Revisa el login', from: 'api-auth' })
    expect(run([prompt('Revisa el login')]).digest.asked?.from).toBeUndefined()
  })

  it('un turno completo: pediste, archivos, comandos, tests y fin', () => {
    const edit = { kind: 'edit' as const, path: 'C:\\repo\\src\\a.ts' }
    const write = { kind: 'write' as const, path: 'C:/repo/src/new.ts' }
    const test = { kind: 'command' as const, command: 'npm test' }
    const s = run([
      prompt('<pasted_content id="1">\nArregla el login\n</pasted_content>'),
      start('r1', { kind: 'read', target: 'a.ts' }, 'Read a.ts'),
      end('r1', { kind: 'read', target: 'a.ts' }),
      start('e1', edit, 'Edit a.ts'),
      end('e1', edit, { lines: { added: 3, removed: 1 } }),
      start('w1', write, 'Write new.ts'),
      end('w1', write, { fileChange: 'created', lines: { added: 10, removed: 0 } }),
      start('t1', test, 'Bash npm test'),
      end('t1', test, { output: '      Tests  12 passed (12)\n' }),
      { type: 'stop' }
    ])
    const d = s.digest
    expect(d.turn).toBe(1)
    expect(d.phase).toBe('done')
    expect(d.promptId).toBe('p1')
    expect(d.asked?.text).toBe('Arregla el login')
    expect(d.reads).toBe(1)
    expect(d.files).toEqual([
      { path: 'src/new.ts', change: 'created', added: 10, removed: 0, touches: 1 },
      { path: 'src/a.ts', change: 'edited', added: 3, removed: 1, touches: 1 }
    ])
    expect(d.filesTotal).toBe(2)
    expect(d.commands).toMatchObject({ total: 1, failed: 0 })
    expect(d.commands.recent[0]).toMatchObject({ text: 'npm test', kind: 'test', outcome: 'ok', exitCode: 0 })
    expect(d.tests).toMatchObject({ outcome: 'passed', passed: 12, runner: 'vitest' })
    expect(d.current).toBeNull()
    expect(d.failure).toBeNull()
    expect(d.endedAt).not.toBeNull()
    expect(parseTurnDigest(d)).not.toBeNull()
  })

  it('«Ahora»: la herramienta en curso del principal', () => {
    const s = run([prompt('hola'), start('b1', { kind: 'command', command: 'npm run build' }, 'Bash npm run build')])
    expect(s.digest.current).toBe('Bash npm run build')
    expect(s.digest.commands.recent[0]?.outcome).toBe('running')
  })

  it('correcciones a mitad de turno: el primer prompt y aparte las últimas', () => {
    const s = run([prompt('primero'), prompt('uno'), prompt('dos'), prompt('tres'), prompt('cuatro')])
    expect(s.digest.turn).toBe(1)
    expect(s.digest.asked?.text).toBe('primero')
    expect(s.digest.asked?.followUps).toEqual(['dos', 'tres', 'cuatro'])
    expect(s.digest.asked?.followUps).toHaveLength(MAX_FOLLOW_UPS)
  })

  it('needs-input → respuesta → sigue el mismo turno; tras `stop`, un prompt abre otro', () => {
    let s = run([prompt('a'), { type: 'needs-input', permission: 'run_terminal_command npm i' }])
    expect(s.digest.phase).toBe('needs-input')
    expect(s.digest.pendingPermission).toBe('run_terminal_command npm i')
    s = run([start('x', { kind: 'other', target: null }), { type: 'stop' }], {}, s)
    expect(s.digest.phase).toBe('done')
    expect(s.digest.pendingPermission).toBeNull()
    s = run([prompt('b', 'p2')], {}, s)
    expect(s.digest.turn).toBe(2)
    expect(s.digest.promptId).toBe('p2')
    expect(s.digest.asked?.followUps).toEqual([])
  })

  it('fallo de la API: fase failed con el código', () => {
    const s = run([prompt('a'), { type: 'failure', failure: { kind: 'api', text: 'rate_limit', detail: null } }])
    expect(s.digest.phase).toBe('failed')
    expect(s.digest.failure).toEqual({ kind: 'api', text: 'rate_limit', detail: null })
  })

  it('interrupción', () => {
    const s = run([prompt('a'), start('b', { kind: 'command', command: 'sleep 100' }), { type: 'interrupted' }])
    expect(s.digest.phase).toBe('interrupted')
    expect(s.digest.failure?.kind).toBe('interrupted')
    expect(s.digest.commands.recent[0]?.outcome).toBe('unknown')
  })

  it('comando fallido: detalle saneado y código; se olvida si luego sale bien', () => {
    const cmd = { kind: 'command' as const, command: 'npm test' }
    let s = run([
      prompt('a'),
      start('t1', cmd),
      end('t1', cmd, { outcome: 'failed', exitCode: 1, output: 'FAIL a.test.ts\ntoken=abcdefgh\n      Tests  1 failed | 3 passed (4)\n' })
    ])
    expect(s.digest.commands.failed).toBe(1)
    expect(s.digest.tests).toMatchObject({ outcome: 'failed', failed: 1, passed: 3 })
    expect(s.digest.failure).toMatchObject({ kind: 'command', text: 'npm test', exitCode: 1 })
    expect(s.digest.failure?.detail).toContain('token=•••')
    expect(s.digest.failure?.detail).not.toContain('abcdefgh')
    s = run([start('t2', cmd), end('t2', cmd, { output: '      Tests  4 passed (4)\n' })], {}, s)
    expect(s.digest.failure).toBeNull()
    expect(s.digest.tests).toMatchObject({ outcome: 'passed', passed: 4 })
    expect(s.digest.commands).toMatchObject({ total: 2, failed: 1 })
  })

  it('archivos repetidos: se suman cambios y líneas; con rutas sin mayúsculas en Windows', () => {
    const a = { kind: 'edit' as const, path: 'C:/repo/src/A.ts' }
    const b = { kind: 'edit' as const, path: 'c:\\REPO\\src\\a.ts' }
    const s = run([prompt('x'), end('1', a, { lines: { added: 2, removed: 1 } }), end('2', b, { lines: { added: 1, removed: 0 } })])
    expect(s.digest.files).toEqual([{ path: 'src/A.ts', change: 'edited', added: 3, removed: 1, touches: 2 }])
  })

  it('Grok: escribir sin saber si se creó y sin líneas', () => {
    const w = { kind: 'write' as const, path: 'hola.txt' }
    const s = run([prompt('x'), end('1', w, { fileChange: 'unknown' })], { provider: 'grok', unavailable: ['lineCounts', 'answerInApp'] })
    expect(s.digest.files).toEqual([{ path: 'hola.txt', change: 'unknown', added: null, removed: null, touches: 1 }])
    expect(s.digest.unavailable).toEqual(expect.arrayContaining(['lineCounts', 'answerInApp']))
    expect(s.digest.provider).toBe('grok')
  })

  it('tope de archivos con la cuenta real', () => {
    const events: TurnEvent[] = [prompt('x')]
    for (let i = 0; i < 45; i++) events.push(end(`e${i}`, { kind: 'edit', path: `C:/repo/f${i}.ts` }))
    const s = run(events)
    expect(s.digest.files).toHaveLength(MAX_DIGEST_FILES)
    expect(s.digest.filesTotal).toBe(45)
  })

  it('ruta fuera del repo: solo el nombre', () => {
    expect(relativePath('D:/otro/sitio/x.ts', CWD, true)).toBe('x.ts')
    expect(relativePath('./src/y.ts', CWD, true)).toBe('src/y.ts')
    expect(relativePath('/home/u/repo/z.ts', '/home/u/repo', false)).toBe('z.ts')
  })

  it('borrados por comando, git y PR', () => {
    const rm = { kind: 'command' as const, command: 'git rm src/old.ts' }
    const commit = { kind: 'command' as const, command: 'git commit -m "x" && git push' }
    const pr = { kind: 'command' as const, command: 'gh pr create --fill' }
    const s = run([
      prompt('x'),
      end('1', rm),
      end('2', commit),
      end('3', pr, { output: 'https://github.com/acme/app/pull/7\n' })
    ])
    expect(s.digest.files).toEqual([{ path: 'src/old.ts', change: 'deleted', added: null, removed: null, touches: 1 }])
    expect(s.digest.git).toEqual({ commits: 1, pushed: true, pr: { number: 7, url: 'https://github.com/acme/app/pull/7' } })
  })

  it('subagentes: solo los del turno', () => {
    const s = run([
      prompt('x'),
      {
        type: 'subagents',
        subagents: [
          { id: 'old', type: 'Explore', description: null, status: 'done', startedAt: '2026-12-14T09:00:00.000Z' },
          { id: 'a1', type: 'Explore', description: 'Busca', status: 'running', startedAt: '2026-12-14T10:00:05.000Z' },
          { id: 'a2', type: 'Plan', description: null, status: 'done', startedAt: '2026-12-14T10:00:06.000Z' }
        ]
      }
    ])
    expect(s.digest.subagents.total).toBe(2)
    expect(s.digest.subagents.running).toBe(1)
    expect(s.digest.subagents.items.map((a) => a.id)).toEqual(['a1', 'a2'])
    expect(s.digest.files).toEqual([])
  })

  it('tokens del turno: lo acumulado menos lo del principio', () => {
    const s = run([
      { type: 'tokens', total: { input: 100, output: 10 } },
      prompt('x'),
      { type: 'tokens', total: { input: 160, output: 30 } }
    ])
    expect(s.digest.tokens).toEqual({ input: 60, output: 20 })
    expect(s.digest.unavailable).not.toContain('turnTokens')
    expect(run([prompt('x')]).digest.unavailable).toContain('turnTokens')
  })

  it('rev crece con cada cambio; nada antes del primer prompt', () => {
    const a = run([prompt('x')])
    const b = run([start('1', { kind: 'other', target: null })], {}, a)
    expect(b.digest.rev).toBeGreaterThan(a.digest.rev)
    const idle = initialTurnState('claude')
    expect(reduceTurn(idle, { type: 'stop' }, ctx())).toBe(idle)
    expect(reduceTurn(idle, start('1', { kind: 'other', target: null }), ctx())).toBe(idle)
  })

  it('el digest cabe en 16 KB', () => {
    const events: TurnEvent[] = [prompt('p'.repeat(4000))]
    for (let i = 0; i < 3; i++) events.push(prompt('c'.repeat(500)))
    for (let i = 0; i < 40; i++) events.push(end(`e${i}`, { kind: 'edit', path: `C:/repo/${'d'.repeat(280)}${i}.ts` }))
    const cmd = { kind: 'command' as const, command: 'npm run build' }
    events.push(end('b', cmd, { outcome: 'failed', exitCode: 2, output: 'x'.repeat(5000) }))
    const s = run(events)
    expect(Buffer.byteLength(JSON.stringify(s.digest))).toBeLessThanOrEqual(MAX_DIGEST_BYTES)
    expect(s.digest.filesTotal).toBe(40)
    expect(parseTurnDigest(s.digest)).not.toBeNull()
  })

  it('cleanPrompt', () => {
    expect(cleanPrompt('  <pasted_content id="a">hola</pasted_content>  ')).toBe('hola')
  })
})
