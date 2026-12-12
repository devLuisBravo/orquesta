import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as chokidar from 'chokidar'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConfigChangedEvent } from '@shared/config'
import { ConfigService } from './configService'
import { ConfigWatcher, isWatchedRelPath } from './configWatcher'
import type { ConfigRoot } from './paths'

// El chokidar de verdad, contando cuántos se arrancan (para ver que una raíz compartida no se rearranca).
vi.mock('chokidar', async (importOriginal) => {
  const real = await importOriginal<typeof chokidar>()
  return { ...real, watch: vi.fn(real.watch) }
})
const chokidarStarts = () => vi.mocked(chokidar.watch).mock.calls.map((call) => call[0])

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
  vi.mocked(chokidar.watch).mockClear()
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

  it('en el space y el equipo, sin lo personal de un repo', () => {
    for (const kind of ['space', 'machine'] as const) {
      for (const ok of ['CLAUDE.md', '.mcp.json', '.claude', '.claude/settings.json', '.claude/agents/a.md', '.claude/skills/x/SKILL.md']) {
        expect(isWatchedRelPath(ok, kind), `${kind} ${ok}`).toBe(true)
      }
      for (const no of ['CLAUDE.local.md', '.claude/CLAUDE.md', '.claude/settings.local.json', 'repo', 'repo/CLAUDE.md']) {
        expect(isWatchedRelPath(no, kind), `${kind} ${no}`).toBe(false)
      }
    }
    expect(isWatchedRelPath('CLAUDE.local.md', 'repo')).toBe(true)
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
    // Aditivo: el nivel va también en lo del repo.
    expect(events.every((e) => e.level?.kind === 'repo' && e.level.projectPath === repo)).toBe(true)
    expect(allRelPaths()).not.toContain('src/x.ts')
  })

  it('al cambiar a null deja de avisar', async () => {
    await watcher.watch(repo)
    await watcher.ready()
    await watcher.watch(null)
    expect(watcher.watched).toEqual([])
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
    expect(watcher.watched).toEqual([{ dir: other, level: { kind: 'repo', projectPath: other } }])
    await fs.writeFile(join(repo, 'CLAUDE.md'), 'a')
    await fs.writeFile(join(other, 'CLAUDE.md'), 'b')
    await waitFor(() => events.length > 0)
    await new Promise((r) => setTimeout(r, 300))
    expect(events.map((e) => e.projectPath)).toEqual([other])
  })
})

describe('ConfigWatcher por niveles', () => {
  const SPACE_ID = '31111111-2222-4333-8444-555555555555'
  let machine: ConfigRoot
  let space: ConfigRoot
  let repoRoot: ConfigRoot

  beforeEach(async () => {
    machine = { dir: join(tmp, 'equipo'), level: { kind: 'machine' } }
    space = { dir: join(tmp, 'space'), level: { kind: 'space', spaceId: SPACE_ID } }
    repoRoot = { dir: join(tmp, 'space', 'a'), level: { kind: 'repo', projectPath: join(tmp, 'space', 'a') } }
    for (const dir of [machine.dir, space.dir, repoRoot.dir]) await fs.mkdir(dir, { recursive: true })
  })

  const eventsOf = (kind: string) => events.filter((e) => e.level?.kind === kind)

  it('avisa de cada nivel con su level; fuera del repo, con projectPath vacío', async () => {
    await watcher.watchRoots([machine, space, repoRoot])
    await watcher.ready()
    await fs.writeFile(join(machine.dir, 'CLAUDE.md'), '# equipo\n')
    await fs.mkdir(join(space.dir, '.claude'), { recursive: true })
    await fs.writeFile(join(space.dir, '.claude', 'settings.json'), '{}\n')
    await fs.writeFile(join(space.dir, '.claude', 'settings.local.json'), '{}\n')
    await fs.writeFile(join(repoRoot.dir, 'CLAUDE.local.md'), 'x\n')
    await waitFor(
      () =>
        eventsOf('machine').some((e) => e.relPaths.includes('CLAUDE.md')) &&
        eventsOf('space').some((e) => e.relPaths.includes('.claude/settings.json')) &&
        eventsOf('repo').some((e) => e.relPaths.includes('CLAUDE.local.md'))
    )
    expect(eventsOf('machine').every((e) => e.projectPath === '' && e.level?.kind === 'machine')).toBe(true)
    expect(eventsOf('space').every((e) => e.projectPath === '' && e.level?.kind === 'space' && e.level.spaceId === SPACE_ID)).toBe(
      true
    )
    expect(eventsOf('repo').every((e) => e.projectPath === repoRoot.dir)).toBe(true)
    // El repo vive dentro del space, pero lo suyo no sale como del space; lo personal del space no se vigila.
    expect(eventsOf('space').flatMap((e) => e.relPaths)).not.toContain('.claude/settings.local.json')
    expect(eventsOf('space').flatMap((e) => e.relPaths).some((r) => r.startsWith('a'))).toBe(false)
  })

  it('un chokidar por raíz: al cambiar de repo en el mismo space, el space y el equipo siguen', async () => {
    const other: ConfigRoot = { dir: join(tmp, 'space', 'b'), level: { kind: 'repo', projectPath: join(tmp, 'space', 'b') } }
    await fs.mkdir(other.dir)
    await watcher.watchRoots([machine, space, repoRoot])
    await watcher.ready()
    expect(chokidarStarts()).toEqual([machine.dir, space.dir, repoRoot.dir])
    await watcher.watchRoots([machine, space, other])
    await watcher.ready()
    expect(chokidarStarts()).toEqual([machine.dir, space.dir, repoRoot.dir, other.dir])
    expect(watcher.watched.map((w) => w.dir)).toEqual([machine.dir, space.dir, other.dir])
    // El del space sigue avisando; el del repo anterior, no.
    await fs.writeFile(join(space.dir, 'CLAUDE.md'), '# space\n')
    await fs.writeFile(join(repoRoot.dir, 'CLAUDE.md'), '# a\n')
    await waitFor(() => eventsOf('space').length > 0)
    await new Promise((r) => setTimeout(r, 300))
    expect(eventsOf('repo')).toEqual([])
    // Del nivel space al legado `watch(repo)`: comparten el vigilante y queda solo el repo.
    await watcher.watch(other.dir)
    expect(watcher.watched).toEqual([other])
    expect(chokidarStarts()).toHaveLength(4)
  })

  it('si la carpeta del space es el repo, una sola raíz avisa en los dos niveles', async () => {
    const both: ConfigRoot = { dir: space.dir, level: { kind: 'repo', projectPath: space.dir } }
    await watcher.watchRoots([space, both])
    await watcher.ready()
    expect(chokidarStarts()).toEqual([space.dir])
    await fs.writeFile(join(space.dir, 'CLAUDE.md'), '# los dos\n')
    await fs.writeFile(join(space.dir, 'CLAUDE.local.md'), 'solo el repo\n')
    await waitFor(() => eventsOf('space').length > 0 && eventsOf('repo').some((e) => e.relPaths.includes('CLAUDE.local.md')))
    await new Promise((r) => setTimeout(r, 200))
    expect(eventsOf('space').flatMap((e) => e.relPaths)).toEqual(['CLAUDE.md'])
    expect(eventsOf('repo').flatMap((e) => e.relPaths).sort()).toEqual(['CLAUDE.local.md', 'CLAUDE.md'])
    // Pasar a vigilar solo el space: cambia el filtro, así que la raíz se rearranca.
    await watcher.watchRoots([space])
    expect(chokidarStarts()).toEqual([space.dir, space.dir])
  })

  it('manda la última llamada aunque la anterior aún esté resolviendo sus raíces; si falla, queda lo de antes', async () => {
    let release: (roots: ConfigRoot[]) => void = () => undefined
    const slow = watcher.watchRoots(new Promise<ConfigRoot[]>((r) => (release = r)))
    const fast = watcher.watchRoots([space])
    release([machine, repoRoot])
    await Promise.all([slow, fast])
    expect(watcher.watched).toEqual([space])
    await expect(watcher.watchRoots(Promise.reject(new Error('Ese space no existe.')))).rejects.toThrow('Ese space no existe.')
    expect(watcher.watched).toEqual([space])
  })
})
