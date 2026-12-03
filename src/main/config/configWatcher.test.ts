import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ConfigChangedEvent } from '@shared/config'
import { ConfigService } from './configService'
import { ConfigWatcher, isWatchedRelPath } from './configWatcher'

let tmp: string
let repo: string
let events: ConfigChangedEvent[]
let watcher: ConfigWatcher

beforeEach(async () => {
  tmp = await fs.mkdtemp(join(tmpdir(), 'orq-watch-'))
  repo = join(tmp, 'repo')
  await fs.mkdir(join(repo, 'src'), { recursive: true })
  events = []
  watcher = new ConfigWatcher({ emit: (e) => events.push(e), debounceMs: 50 })
})

afterEach(async () => {
  await watcher.close()
  await fs.rm(tmp, { recursive: true, force: true })
})

async function waitFor(check: () => boolean, ms = 5000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('Tiempo agotado esperando el evento')
    await new Promise((r) => setTimeout(r, 25))
  }
}

const allRelPaths = () => events.flatMap((e) => e.relPaths)

describe('isWatchedRelPath', () => {
  it('solo lo que lee la app', () => {
    for (const ok of [
      'CLAUDE.md',
      '.mcp.json',
      '.claude',
      '.claude/settings.local.json',
      '.claude/agents',
      '.claude/agents/a.md',
      '.claude/skills/x',
      '.claude/skills/x/SKILL.md'
    ]) {
      expect(isWatchedRelPath(ok), ok).toBe(true)
    }
    for (const no of [
      'src',
      'package.json',
      '.claude/worktrees',
      '.claude/agents/sub',
      '.claude/agents/sub/a.md',
      '.claude/skills/x/y/z',
      '.claude/settings.json.tmp-1-2-abc'
    ]) {
      expect(isWatchedRelPath(no), no).toBe(false)
    }
  })
})

describe('ConfigWatcher', () => {
  it('avisa de un cambio real, agrupado, y no de lo que no es configuración', async () => {
    await watcher.watch(repo)
    await watcher.ready()
    await fs.writeFile(join(repo, 'src', 'x.ts'), 'x')
    await fs.mkdir(join(repo, '.claude', 'agents'), { recursive: true })
    await fs.writeFile(join(repo, '.claude', 'agents', 'a.md'), '---\nname: a\n---\n')
    await fs.writeFile(join(repo, 'CLAUDE.md'), '# hola\n')
    await waitFor(() => allRelPaths().includes('.claude/agents/a.md') && allRelPaths().includes('CLAUDE.md'))
    expect(events.every((e) => e.projectPath === repo)).toBe(true)
    expect(allRelPaths()).not.toContain('src/x.ts')
  })

  it('al cambiar a null deja de avisar', async () => {
    await watcher.watch(repo)
    await watcher.ready()
    await watcher.watch(null)
    expect(watcher.current).toBeNull()
    await fs.writeFile(join(repo, 'CLAUDE.md'), 'x')
    await new Promise((r) => setTimeout(r, 300))
    expect(events).toEqual([])
  })

  it('renombrar la carpeta de una skill con la vigilancia en marcha (Windows no lo bloquea)', async () => {
    const service = new ConfigService({ getDisabledHooks: () => [], setDisabledHooks: () => undefined })
    await fs.mkdir(join(repo, '.claude', 'skills', 'a'), { recursive: true })
    await fs.writeFile(join(repo, '.claude', 'skills', 'a', 'SKILL.md'), '# A\n')
    await watcher.watch(repo)
    await watcher.ready()
    const edit = { kind: 'skillSave' as const, dir: 'b', previousDir: 'a', frontmatter: {}, body: '# B\n' }
    const preview = await service.preview(repo, edit)
    await service.apply(repo, edit, preview.baseHashes)
    expect(await fs.readFile(join(repo, '.claude', 'skills', 'b', 'SKILL.md'), 'utf8')).toBe('# B\n')
    await waitFor(() => allRelPaths().includes('.claude/skills/b/SKILL.md'))
  })

  it('watch(A) y watch(B) seguidos: solo queda vigilando B', async () => {
    const other = join(tmp, 'otro')
    await fs.mkdir(other)
    await watcher.watch(repo)
    await watcher.ready()
    // Sin esperar: el segundo llega mientras el primero aún cierra el anterior.
    const a = watcher.watch(join(tmp, 'repo'))
    const b = watcher.watch(other)
    const c = watcher.watch(repo)
    const d = watcher.watch(other)
    await Promise.all([a, b, c, d])
    await watcher.ready()
    expect(watcher.current).toBe(other)
    await fs.writeFile(join(repo, 'CLAUDE.md'), 'a')
    await fs.writeFile(join(other, 'CLAUDE.md'), 'b')
    await waitFor(() => events.length > 0)
    await new Promise((r) => setTimeout(r, 300))
    expect(events.map((e) => e.projectPath)).toEqual([other])
  })
})
