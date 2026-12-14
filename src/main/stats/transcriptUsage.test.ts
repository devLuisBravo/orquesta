import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TokenUsage } from '@shared/types'
import {
  AgentUsage,
  claudeProjectsDir,
  isInside,
  parseUsageLine,
  resolveTranscript,
  TranscriptFileReader,
  UsageTracker
} from './transcriptUsage'
import type { SessionTitles } from './transcriptUsage'

const SESSION = 'aaaaaaaa-2222-4333-8444-555555555555'
let dir = ''
let projects = ''
let projectDir = ''

const line = (id: string, usage: Record<string, number>, extra: Record<string, unknown> = {}): string =>
  `${JSON.stringify({ type: 'assistant', message: { id, role: 'assistant', usage }, ...extra })}\n`

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orquesta-usage-'))
  projects = join(dir, '.claude', 'projects')
  projectDir = join(projects, 'C--dev-a')
  await fs.mkdir(projectDir, { recursive: true })
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('parseUsageLine', () => {
  it('todos los campos opcionales', () => {
    expect(parseUsageLine(JSON.stringify({ message: { id: 'm', usage: { output_tokens: 5 } } }))).toEqual({
      id: 'm',
      usage: { input: 0, output: 5, cacheCreation: 0, cacheRead: 0 }
    })
  })
  it('sin id, sin usage o corrupta → null', () => {
    expect(parseUsageLine(JSON.stringify({ message: { usage: { output_tokens: 5 } } }))).toBeNull()
    expect(parseUsageLine(JSON.stringify({ message: { id: 'm' } }))).toBeNull()
    expect(parseUsageLine('{"message": {"id": "m", "usage"')).toBeNull()
    expect(parseUsageLine('null')).toBeNull()
  })
  it('valores no numéricos o negativos cuentan 0', () => {
    expect(parseUsageLine(JSON.stringify({ message: { id: 'm', usage: { input_tokens: 'x', output_tokens: -3 } } }))?.usage).toEqual({
      input: 0,
      output: 0,
      cacheCreation: 0,
      cacheRead: 0
    })
  })
})

describe('TranscriptFileReader', () => {
  it('deduplica por message.id: vale el último usage', async () => {
    const file = join(projectDir, `${SESSION}.jsonl`)
    await fs.writeFile(
      file,
      line('m1', { input_tokens: 10, output_tokens: 1 }) +
        line('m1', { input_tokens: 10, output_tokens: 7, cache_creation_input_tokens: 3, cache_read_input_tokens: 100 }) +
        `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'hola' } })}\n` +
        line('m2', { input_tokens: 2, output_tokens: 4 })
    )
    const reader = new TranscriptFileReader(file)
    await reader.read()
    expect(reader.total()).toEqual({ input: 12, output: 11, cacheCreation: 3, cacheRead: 100 })
  })

  it('incremental: línea a medias se completa en la siguiente lectura; línea corrupta se salta', async () => {
    const file = join(projectDir, `${SESSION}.jsonl`)
    const full = line('m2', { input_tokens: 5, output_tokens: 5 })
    await fs.writeFile(file, line('m1', { output_tokens: 1 }) + '{"message":{"id":"x","usage":{corrupta\n' + full.slice(0, 20))
    const reader = new TranscriptFileReader(file)
    await reader.read()
    expect(reader.total()).toEqual({ input: 0, output: 1, cacheCreation: 0, cacheRead: 0 })
    await fs.appendFile(file, full.slice(20))
    await reader.read()
    expect(reader.total()).toEqual({ input: 5, output: 6, cacheCreation: 0, cacheRead: 0 })
    await fs.appendFile(file, line('m1', { output_tokens: 3 }))
    await reader.read()
    expect(reader.total()).toEqual({ input: 5, output: 8, cacheCreation: 0, cacheRead: 0 })
  })

  it('UTF-8 partido entre lecturas no rompe la línea', async () => {
    const file = join(projectDir, `${SESSION}.jsonl`)
    const l = line('mñ', { output_tokens: 9 }, { text: 'canción 🎵' })
    const bytes = Buffer.from(l, 'utf8')
    const cut = bytes.indexOf(Buffer.from('🎵')) + 2
    await fs.writeFile(file, bytes.subarray(0, cut))
    const reader = new TranscriptFileReader(file)
    await reader.read()
    expect(reader.total().output).toBe(0)
    await fs.appendFile(file, bytes.subarray(cut))
    await reader.read()
    expect(reader.total().output).toBe(9)
  })

  it('si el archivo encoge, se reinicia', async () => {
    const file = join(projectDir, `${SESSION}.jsonl`)
    await fs.writeFile(file, line('m1', { output_tokens: 100 }) + line('m2', { output_tokens: 100 }))
    const reader = new TranscriptFileReader(file)
    await reader.read()
    expect(reader.total().output).toBe(200)
    await fs.writeFile(file, line('m3', { output_tokens: 1 }))
    await reader.read()
    expect(reader.total().output).toBe(1)
  })

  it('líneas más largas que el bloque de lectura', async () => {
    const file = join(projectDir, `${SESSION}.jsonl`)
    await fs.writeFile(file, line('m1', { output_tokens: 2 }, { pad: 'x'.repeat(3 * 1024 * 1024) }) + line('m2', { output_tokens: 3 }))
    const reader = new TranscriptFileReader(file)
    await reader.read()
    expect(reader.total().output).toBe(5)
  })
})

describe('ruta dentro de projects', () => {
  it('claudeProjectsDir: CLAUDE_CONFIG_DIR o ~/.claude', () => {
    expect(claudeProjectsDir({}, '/home/l')).toBe(join('/home/l', '.claude', 'projects'))
    expect(claudeProjectsDir({ CLAUDE_CONFIG_DIR: '/cfg' }, '/home/l')).toBe(join('/cfg', 'projects'))
  })

  it('isInside: sin mayúsculas en Windows; con ".." fuera', () => {
    expect(isInside('C:\\Users\\L\\.claude\\projects', 'c:\\users\\l\\.claude\\projects\\p\\s.jsonl', 'win32')).toBe(true)
    expect(isInside('C:\\a\\projects', 'C:\\a\\projects', 'win32')).toBe(false)
    expect(isInside('C:\\a\\projects', 'C:\\a\\projects-x\\s.jsonl', 'win32')).toBe(false)
    expect(isInside('C:\\a\\projects', 'C:\\a\\otra\\s.jsonl', 'win32')).toBe(false)
    expect(isInside('C:\\a\\projects', 'C:\\a\\projects\\..\\otra\\s.jsonl', 'win32')).toBe(false)
  })

  it('isInside: en Linux y macOS distingue mayúsculas y usa rutas POSIX', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      expect(isInside('/home/l/.claude/projects', '/home/l/.claude/projects/p/s.jsonl', platform)).toBe(true)
      expect(isInside('/home/l/.claude/projects', '/home/L/.claude/projects/p/s.jsonl', platform)).toBe(false)
      expect(isInside('/a/projects', '/a/projects', platform)).toBe(false)
      expect(isInside('/a/projects', '/a/projects-x/s.jsonl', platform)).toBe(false)
      expect(isInside('/a/projects', '/a/projects/../otra/s.jsonl', platform)).toBe(false)
    }
  })

  it('resolveTranscript: rechaza fuera de projects, con "..", relativa o sin .jsonl', async () => {
    const inside = join(projectDir, `${SESSION}.jsonl`)
    const outside = join(dir, 'secreto.jsonl')
    await fs.writeFile(inside, '')
    await fs.writeFile(outside, line('m', { output_tokens: 1 }))
    await fs.writeFile(join(projectDir, 'x.json'), '')
    expect(await resolveTranscript(inside, projects)).not.toBeNull()
    expect(await resolveTranscript(outside, projects)).toBeNull()
    expect(await resolveTranscript(join(projectDir, '..', '..', '..', 'secreto.jsonl'), projects)).toBeNull()
    expect(await resolveTranscript(`C-dev-a/${SESSION}.jsonl`, projects)).toBeNull()
    expect(await resolveTranscript(join(projectDir, 'x.json'), projects)).toBeNull()
    expect(await resolveTranscript(join(projectDir, 'no-existe.jsonl'), projects)).toBeNull()
  })

  it('en Windows, mayúsculas distintas en la ruta siguen dentro', async () => {
    if (process.platform !== 'win32') return
    const inside = join(projectDir, `${SESSION}.jsonl`)
    await fs.writeFile(inside, '')
    expect(await resolveTranscript(inside.toUpperCase(), projects.toLowerCase())).not.toBeNull()
  })
})

describe('AgentUsage', () => {
  it('suma la sesión principal y sus subagentes; ignora lo que no es agent-*.jsonl', async () => {
    const main = join(projectDir, `${SESSION}.jsonl`)
    const subDir = join(projectDir, SESSION, 'subagents')
    await fs.mkdir(subDir, { recursive: true })
    await fs.writeFile(main, line('m1', { input_tokens: 1, output_tokens: 1 }))
    await fs.writeFile(join(subDir, 'agent-a1.jsonl'), line('s1', { input_tokens: 10 }) + line('s1', { input_tokens: 20 }))
    await fs.writeFile(join(subDir, 'agent-b2.jsonl'), line('s2', { cache_read_input_tokens: 5 }))
    await fs.writeFile(join(subDir, 'otro.jsonl'), line('s3', { input_tokens: 1000 }))
    const usage = new AgentUsage(() => projects)
    usage.addTranscript(main)
    expect(await usage.read()).toEqual({ input: 21, output: 1, cacheCreation: 0, cacheRead: 5 })
  })

  it('tras /clear el total sigue sumando los dos transcripts', async () => {
    const first = join(projectDir, `${SESSION}.jsonl`)
    const second = join(projectDir, 'bbbbbbbb-2222-4333-8444-555555555555.jsonl')
    await fs.writeFile(first, line('m1', { output_tokens: 4 }))
    await fs.writeFile(second, line('m2', { output_tokens: 6 }))
    const usage = new AgentUsage(() => projects)
    usage.addTranscript(first)
    usage.addTranscript(second)
    expect((await usage.read())?.output).toBe(10)
  })

  it('sin transcript todavía o fuera de projects → null', async () => {
    const usage = new AgentUsage(() => projects)
    usage.addTranscript(join(projectDir, `${SESSION}.jsonl`))
    expect(await usage.read()).toBeNull()
    const outside = join(dir, `${SESSION}.jsonl`)
    await fs.writeFile(outside, line('m', { output_tokens: 1 }))
    const other = new AgentUsage(() => projects)
    other.addTranscript(outside)
    expect(await other.read()).toBeNull()
  })
})

describe('UsageTracker', () => {
  it('como mucho una lectura cada 2 s por agente, con una última lectura diferida', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const main = join(projectDir, `${SESSION}.jsonl`)
      await fs.writeFile(main, line('m1', { output_tokens: 1 }))
      const updates: (TokenUsage | null)[] = []
      const tracker = new UsageTracker({ projectsDir: () => projects, onUpdate: (_id, t) => updates.push(t) })
      tracker.track('a', main)
      tracker.refresh('a')
      await vi.advanceTimersByTimeAsync(0)
      await vi.waitFor(() => expect(updates).toHaveLength(1))

      await fs.appendFile(main, line('m2', { output_tokens: 1 }))
      tracker.refresh('a')
      tracker.refresh('a')
      await vi.advanceTimersByTimeAsync(1000)
      expect(updates).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1000)
      await vi.waitFor(() => expect(updates).toHaveLength(2))
      expect(updates[1]?.output).toBe(2)
      tracker.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('un error de lectura oculta el dato (null) sin lanzar; sin cambios no se emite', async () => {
    const main = join(projectDir, `${SESSION}.jsonl`)
    await fs.writeFile(main, line('m1', { output_tokens: 1 }))
    const updates: (TokenUsage | null)[] = []
    let broken = false
    const projectsDir = (): string => {
      if (broken) throw new Error('EACCES')
      return projects
    }
    const tracker = new UsageTracker({ projectsDir, onUpdate: (_id, t) => updates.push(t) })
    tracker.track('a', main)
    await tracker.refreshNow('a')
    await tracker.refreshNow('a')
    expect(updates).toHaveLength(1)
    broken = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(tracker.refreshNow('a')).resolves.toBeUndefined()
    warn.mockRestore()
    expect(updates).toEqual([{ input: 0, output: 1, cacheCreation: 0, cacheRead: 0 }, null])
    broken = false
    await tracker.refreshNow('a')
    expect(updates.at(-1)).toEqual({ input: 0, output: 1, cacheCreation: 0, cacheRead: 0 })
  })

  it('projectsDir por agente: cada uno solo lee dentro de los `projects` de su cuenta', async () => {
    const otherProjects = join(dir, 'accounts', 'b', 'projects', 'C--dev-a')
    await fs.mkdir(otherProjects, { recursive: true })
    const mine = join(projectDir, `${SESSION}.jsonl`)
    const theirs = join(otherProjects, `${SESSION}.jsonl`)
    await fs.writeFile(mine, line('m1', { output_tokens: 1 }))
    await fs.writeFile(theirs, line('t1', { output_tokens: 7 }))
    const updates: [string, TokenUsage | null][] = []
    const roots: Record<string, string> = { a: projects, b: join(dir, 'accounts', 'b', 'projects') }
    const tracker = new UsageTracker({
      projectsDir: (agentId) => roots[agentId] as string,
      onUpdate: (id, t) => updates.push([id, t])
    })
    tracker.track('a', mine)
    tracker.track('b', theirs)
    // Un transcript de la otra cuenta no se lee aunque llegue por un hook.
    tracker.track('a', theirs)
    await tracker.refreshNow('a')
    await tracker.refreshNow('b')
    expect(updates).toEqual([
      ['a', { input: 0, output: 1, cacheCreation: 0, cacheRead: 0 }],
      ['b', { input: 0, output: 7, cacheCreation: 0, cacheRead: 0 }]
    ])
  })
})

describe('títulos de la sesión (ai-title y custom-title)', () => {
  const title = (type: string, field: string, value: string): string =>
    `${JSON.stringify({ type, [field]: value, sessionId: SESSION })}\n`

  it('solo el transcript principal: el último de cada tipo, en la misma lectura que los tokens', async () => {
    const file = join(projectDir, `${SESSION}.jsonl`)
    await fs.writeFile(file, title('ai-title', 'aiTitle', 'Cambios de UI en Foco') + line('m1', { output_tokens: 2 }))
    const titles: [string, SessionTitles][] = []
    const tracker = new UsageTracker({
      projectsDir: () => projects,
      onUpdate: () => undefined,
      onTitles: (id, t) => titles.push([id, t])
    })
    tracker.track('a', file)
    await tracker.refreshNow('a')
    expect(titles).toEqual([['a', { aiTitle: 'Cambios de UI en Foco', customTitle: null }]])
    // El mismo título reescrito no avisa otra vez.
    await fs.appendFile(file, title('ai-title', 'aiTitle', 'Cambios de UI en Foco'))
    await tracker.refreshNow('a')
    expect(titles).toHaveLength(1)
    await fs.appendFile(file, title('custom-title', 'customTitle', 'mi-nombre') + title('ai-title', 'aiTitle', 'Rediseño de Ajustes'))
    await tracker.refreshNow('a')
    expect(titles.at(-1)?.[1]).toEqual({ aiTitle: 'Rediseño de Ajustes', customTitle: 'mi-nombre' })
    tracker.dispose()
  })

  it('un reader sin títulos (subagentes) no los mira', async () => {
    const file = join(projectDir, `${SESSION}.jsonl`)
    await fs.writeFile(file, title('ai-title', 'aiTitle', 'Algo'))
    const reader = new TranscriptFileReader(file)
    await reader.read()
    expect(reader.titles).toEqual({ aiTitle: null, customTitle: null })
    const main = new TranscriptFileReader(file, true)
    await main.read()
    expect(main.titles.aiTitle).toBe('Algo')
  })
})
