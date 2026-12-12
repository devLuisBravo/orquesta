import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cascadePaths, INHERITED_DIR, LaunchFiles, NO_LAUNCH_PATHS, type LaunchBundle } from './launchFiles'

let dir = ''
let run = ''
let equipo = ''

const EMPTY: LaunchBundle = { settings: null, mcpServers: {}, agents: [], skills: [], prompt: '' }
const MACHINE = { kind: 'machine' } as const

async function write(path: string, text: string): Promise<void> {
  await fs.mkdir(join(path, '..'), { recursive: true })
  await fs.writeFile(path, text, 'utf8')
}

async function isWritable(path: string): Promise<boolean> {
  try {
    await fs.access(path, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orquesta-cascade-'))
  const paths = cascadePaths(join(dir, 'user data'))
  run = paths.run
  equipo = paths.machine
})

afterEach(async () => {
  await new LaunchFiles({ dir: run }).clearAll()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('cascadePaths', () => {
  it('equipo y run dentro de <userData>/cascade', () => {
    expect(cascadePaths('C:\\u')).toEqual({ root: join('C:\\u', 'cascade'), machine: join('C:\\u', 'cascade', 'equipo'), run: join('C:\\u', 'cascade', 'run') })
  })
})

describe('LaunchFiles.ensure', () => {
  it('sin nada que pasar no escribe nada', async () => {
    expect(await new LaunchFiles({ dir: run }).ensure(EMPTY)).toEqual(NO_LAUNCH_PATHS)
    await expect(fs.stat(run)).rejects.toThrow()
  })

  it('solo el prompt: run/<sha>/prompt.md, el mismo para el mismo texto y otro para otro texto', async () => {
    const files = new LaunchFiles({ dir: run })
    const a = await files.ensure({ ...EMPTY, prompt: 'Reparte.' })
    expect(a.dir).toMatch(/[\\/]run[\\/][0-9a-f]{16}$/)
    expect(a).toMatchObject({ settingsPath: null, mcpConfigPath: null, addDir: null, promptPath: join(a.dir as string, 'prompt.md') })
    expect(await fs.readFile(a.promptPath as string, 'utf8')).toBe('Reparte.')
    expect(await files.ensure({ ...EMPTY, prompt: 'Reparte.' })).toEqual(a)
    // Otra instancia (otro arranque) también la reutiliza.
    expect(await new LaunchFiles({ dir: run }).ensure({ ...EMPTY, prompt: 'Reparte.' })).toEqual(a)
    const b = await files.ensure({ ...EMPTY, prompt: 'Otro.' })
    expect(b.dir).not.toBe(a.dir)
    expect(await fs.readFile(a.promptPath as string, 'utf8')).toBe('Reparte.')
    expect((await fs.readdir(run)).filter((n) => n.startsWith('.tmp-'))).toEqual([])
  })

  it('dos lanzamientos a la vez con lo mismo comparten carpeta sin pisarse', async () => {
    const files = new LaunchFiles({ dir: run })
    const bundle = { ...EMPTY, settings: { env: { A: '1' } }, prompt: 'x' }
    const [a, b] = await Promise.all([files.ensure(bundle), new LaunchFiles({ dir: run }).ensure(bundle)])
    expect(a).toEqual(b)
    expect((await fs.readdir(run)).filter((n) => !n.startsWith('.tmp-'))).toHaveLength(1)
  })

  it('settings y mcp: JSON con su forma', async () => {
    const paths = await new LaunchFiles({ dir: run }).ensure({
      ...EMPTY,
      settings: { env: { A: '1' }, hooks: {} },
      mcpServers: { github: { command: 'gh-mcp', args: ['--x'] } }
    })
    expect(JSON.parse(await fs.readFile(paths.settingsPath as string, 'utf8'))).toEqual({ env: { A: '1' }, hooks: {} })
    expect(JSON.parse(await fs.readFile(paths.mcpConfigPath as string, 'utf8'))).toEqual({
      mcpServers: { github: { command: 'gh-mcp', args: ['--x'] } }
    })
    expect(paths.promptPath).toBeNull()
    expect(paths.addDir).toBeNull()
  })

  it('agentes y skills: copias de solo lectura en heredado/.claude, con nombres sin chocar', async () => {
    const space = join(dir, 'mi space')
    await write(join(equipo, '.claude', 'agents', 'revisor.md'), '---\nname: revisor-equipo\n---\nEquipo')
    await write(join(space, '.claude', 'agents', 'revisor.md'), '---\nname: revisor\n---\nSpace')
    await write(join(space, '.claude', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\n---\n')
    await write(join(space, '.claude', 'skills', 'deploy', 'scripts', 'run.sh'), 'echo hola')
    const paths = await new LaunchFiles({ dir: run }).ensure({
      ...EMPTY,
      agents: [
        { name: 'revisor', from: { kind: 'space', spaceId: 's' }, root: space, relPath: '.claude/agents/revisor.md' },
        { name: 'revisor-equipo', from: MACHINE, root: equipo, relPath: '.claude/agents/revisor.md' }
      ],
      skills: [{ name: 'deploy', from: { kind: 'space', spaceId: 's' }, root: space, relPath: '.claude/skills/deploy' }]
    })
    expect(paths.addDir).toBe(join(paths.dir as string, INHERITED_DIR))
    const agents = join(paths.addDir as string, '.claude', 'agents')
    expect((await fs.readdir(agents)).sort()).toEqual(['revisor-2.md', 'revisor.md'])
    expect(await fs.readFile(join(agents, 'revisor.md'), 'utf8')).toContain('Space')
    expect(await fs.readFile(join(agents, 'revisor-2.md'), 'utf8')).toContain('Equipo')
    const run_ = join(paths.addDir as string, '.claude', 'skills', 'deploy', 'scripts', 'run.sh')
    expect(await fs.readFile(run_, 'utf8')).toBe('echo hola')
    expect(await isWritable(run_)).toBe(false)
    expect(await isWritable(join(agents, 'revisor.md'))).toBe(false)
  })

  it('cambiar un archivo heredado da otra carpeta', async () => {
    const file = join(equipo, '.claude', 'agents', 'a.md')
    await write(file, 'uno')
    const bundle = { ...EMPTY, agents: [{ name: 'a', from: MACHINE, root: equipo, relPath: '.claude/agents/a.md' }] }
    const files = new LaunchFiles({ dir: run })
    const first = await files.ensure(bundle)
    await fs.writeFile(file, 'dos más largo', 'utf8')
    const second = await files.ensure(bundle)
    expect(second.dir).not.toBe(first.dir)
    expect(await fs.readFile(join(second.addDir as string, '.claude', 'agents', 'a.md'), 'utf8')).toBe('dos más largo')
  })

  it('no copia lo que sale de su raíz, lo de una carpeta prohibida ni lo que no existe', async () => {
    const forbidden = join(equipo, '.claude', 'agents')
    await write(join(forbidden, 'secreto.md'), 'x')
    await write(join(dir, 'fuera.md'), 'x')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const paths = await new LaunchFiles({ dir: run, forbiddenDirs: () => [forbidden] }).ensure({
      ...EMPTY,
      agents: [
        { name: 'secreto', from: MACHINE, root: equipo, relPath: '.claude/agents/secreto.md' },
        { name: 'fuera', from: MACHINE, root: equipo, relPath: '../fuera.md' },
        { name: 'nada', from: MACHINE, root: equipo, relPath: '.claude/agents/nada.md' }
      ]
    })
    warn.mockRestore()
    expect(paths).toEqual(NO_LAUNCH_PATHS)
  })

  it('una skill demasiado grande no se copia', async () => {
    const skill = join(equipo, '.claude', 'skills', 'grande')
    for (let i = 0; i < 4; i++) await write(join(skill, `f${i}.txt`), 'x')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const paths = await new LaunchFiles({ dir: run, maxSkillFiles: 3 }).ensure({
      ...EMPTY,
      skills: [{ name: 'grande', from: MACHINE, root: equipo, relPath: '.claude/skills/grande' }]
    })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
    expect(paths).toEqual(NO_LAUNCH_PATHS)
  })
})

describe('LaunchFiles: limpieza', () => {
  it('prune borra lo viejo que no usa nadie (también de solo lectura) y deja lo vivo y lo reciente', async () => {
    let now = Date.now()
    await write(join(equipo, '.claude', 'agents', 'a.md'), 'a')
    const files = new LaunchFiles({ dir: run, minAgeMs: 60_000, now: () => now })
    const live = await files.ensure({ ...EMPTY, prompt: 'vivo' })
    const old = await files.ensure({
      ...EMPTY,
      prompt: 'viejo',
      agents: [{ name: 'a', from: MACHINE, root: equipo, relPath: '.claude/agents/a.md' }]
    })
    await fs.mkdir(join(run, '.tmp-abandonada'), { recursive: true })
    expect(await files.prune([live.dir as string])).toBe(0)
    now += 120_000
    expect(await files.prune([live.dir as string])).toBe(2)
    expect((await fs.readdir(run)).sort()).toEqual([live.dir!.split(/[\\/]/).pop()])
    await expect(fs.stat(old.dir as string)).rejects.toThrow()
  })

  it('clearAll vacía run/ aunque haya copias de solo lectura', async () => {
    await write(join(equipo, '.claude', 'agents', 'a.md'), 'a')
    const files = new LaunchFiles({ dir: run })
    await files.ensure({ ...EMPTY, agents: [{ name: 'a', from: MACHINE, root: equipo, relPath: '.claude/agents/a.md' }] })
    await files.clearAll()
    await expect(fs.stat(run)).rejects.toThrow()
  })
})
