import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LEVEL_SETTINGS_LOCAL_MESSAGE } from '@shared/cascade'
import type { ConfigLevel } from '@shared/cascade'
import type { ConfigChangedEvent, ConfigEdit, DisabledHook } from '@shared/config'
import type { Space } from '@shared/types'
import { ConfigService, WARN_INHERITED } from './configService'
import { ConfigWatcher } from './configWatcher'
import {
  agentsMdWarning,
  ConfigLevels,
  machineConfigDir,
  NO_SPACE_MESSAGE,
  NOT_A_REPO_MESSAGE,
  SPACE_FOLDER_MISSING_MESSAGE
} from './levels'

const SPACE_ID = '31111111-2222-4333-8444-555555555555'
const OTHER_SPACE_ID = '41111111-2222-4333-8444-555555555555'

let tmp: string
let userData: string
let spaceDir: string
let repoA: string
let external: string
let spaces: Space[]
let disabled: DisabledHook[]
let events: ConfigChangedEvent[]
let watcher: ConfigWatcher
let levels: ConfigLevels

const SPACE: ConfigLevel = { kind: 'space', spaceId: SPACE_ID }
const MACHINE: ConfigLevel = { kind: 'machine' }
const repoLevel = (projectPath: string): ConfigLevel => ({ kind: 'repo', projectPath })

const writeIn = async (dir: string, rel: string, content: string) => {
  const abs = join(dir, ...rel.split('/'))
  await fs.mkdir(join(abs, '..'), { recursive: true })
  await fs.writeFile(abs, content, 'utf8')
}
const gitInit = (dir: string) => fs.mkdir(join(dir, '.git'), { recursive: true })

async function applyAt(level: ConfigLevel, edit: ConfigEdit) {
  const preview = await levels.preview(level, edit)
  return levels.apply(level, edit, preview.baseHashes)
}

async function waitFor(check: () => boolean, ms = 5000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('Tiempo agotado esperando el evento')
    await new Promise((r) => setTimeout(r, 25))
  }
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(join(tmpdir(), 'orq-levels-'))
  userData = join(tmp, 'userData')
  spaceDir = join(tmp, 'space')
  repoA = join(spaceDir, 'a')
  external = join(tmp, 'fuera', 'ext')
  await fs.mkdir(userData)
  await gitInit(repoA)
  await gitInit(external)
  spaces = [{ id: SPACE_ID, path: spaceDir, name: 'space', addedAt: '2026-12-12T00:00:00.000Z', extraProjects: [external] }]
  disabled = []
  events = []
  watcher = new ConfigWatcher({ emit: (e) => events.push(e), debounceMs: 50 })
  const config = new ConfigService({
    getDisabledHooks: () => disabled.map((h) => structuredClone(h)),
    setDisabledHooks: (list) => {
      disabled = list.map((h) => structuredClone(h))
    }
  })
  levels = new ConfigLevels({ userDataDir: userData, getSpaces: () => spaces, config, watcher })
})

afterEach(async () => {
  await watcher.close()
  await fs.rm(tmp, { recursive: true, force: true })
})

describe('raíces por nivel', () => {
  it('equipo: <userData>/cascade/equipo, que se crea vacía al usarla', async () => {
    const dir = join(userData, 'cascade', 'equipo')
    expect(machineConfigDir(userData)).toBe(dir)
    await expect(fs.stat(dir)).rejects.toThrow()
    expect(await levels.root(MACHINE)).toEqual({ dir, level: { kind: 'machine' } })
    expect(await fs.readdir(dir)).toEqual([])
  })

  it('space: su carpeta, de orquesta.json; uno que no existe o sin carpeta, error', async () => {
    expect(await levels.root(SPACE)).toEqual({ dir: spaceDir, level: SPACE })
    await expect(levels.root({ kind: 'space', spaceId: OTHER_SPACE_ID })).rejects.toThrow(NO_SPACE_MESSAGE)
    spaces.push({ id: OTHER_SPACE_ID, path: join(tmp, 'borrado'), name: 'borrado', addedAt: '2026-12-12T00:00:00.000Z' })
    await expect(levels.root({ kind: 'space', spaceId: OTHER_SPACE_ID })).rejects.toThrow(SPACE_FOLDER_MISSING_MESSAGE)
  })

  it('repo: solo uno registrado, con su ruta canónica; cualquier otra ruta se rechaza', async () => {
    expect(await levels.root(repoLevel(join(spaceDir, 'a', '.')))).toEqual({ dir: repoA, level: repoLevel(repoA) })
    expect(await levels.root(repoLevel(external))).toEqual({ dir: external, level: repoLevel(external) })
    for (const path of [spaceDir, join(tmp, 'fuera'), userData, join(repoA, '..', '..', 'fuera', 'ext', 'sub')]) {
      await expect(levels.root(repoLevel(path)), path).rejects.toThrow(NOT_A_REPO_MESSAGE)
    }
    expect(await levels.canonical(repoLevel(join(spaceDir, 'a', '.')))).toEqual(repoLevel(repoA))
    expect(await levels.canonical(SPACE)).toEqual(SPACE)
    await expect(levels.canonical({ kind: 'space', spaceId: OTHER_SPACE_ID })).rejects.toThrow(NO_SPACE_MESSAGE)
  })

  it('chain: el nivel y los de encima, de arriba abajo (también para un repo externo del space)', async () => {
    const machineDir = machineConfigDir(userData)
    expect(await levels.chain(MACHINE)).toEqual([{ dir: machineDir, level: MACHINE }])
    expect(await levels.chain(SPACE)).toEqual([
      { dir: machineDir, level: MACHINE },
      { dir: spaceDir, level: SPACE }
    ])
    expect(await levels.chain(repoLevel(repoA))).toEqual([
      { dir: machineDir, level: MACHINE },
      { dir: spaceDir, level: SPACE },
      { dir: repoA, level: repoLevel(repoA) }
    ])
    expect((await levels.chain(repoLevel(external))).map((r) => r.level.kind)).toEqual(['machine', 'space', 'repo'])
  })
})

describe('config:level-*', () => {
  it('overview, read y apply en el equipo escriben en su carpeta, con el nivel en el resumen', async () => {
    const edit: ConfigEdit = { kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.md' }, content: '# Equipo\n' }
    const preview = await levels.preview(MACHINE, edit)
    expect(preview.warnings).toEqual([WARN_INHERITED])
    const overview = await levels.apply(MACHINE, edit, preview.baseHashes)
    expect(overview.level).toEqual(MACHINE)
    expect(overview.claudeMd).toEqual([{ file: 'CLAUDE.md', exists: true }])
    expect(await fs.readFile(join(machineConfigDir(userData), 'CLAUDE.md'), 'utf8')).toBe('# Equipo\n')
    expect(await levels.read(MACHINE, { kind: 'claudeMd', file: 'CLAUDE.md' })).toMatchObject({ exists: true, content: '# Equipo\n' })
    // Ni el space ni el repo cambian.
    await expect(fs.stat(join(spaceDir, 'CLAUDE.md'))).rejects.toThrow()
    expect((await levels.overview(repoLevel(repoA))).claudeMd.every((f) => !f.exists)).toBe(true)
  })

  it('lo editable por nivel: fuera del repo, ni CLAUDE.local.md ni «Solo yo»', async () => {
    const local: ConfigEdit = { kind: 'settingsSet', scope: 'local', changes: [{ path: ['model'], value: 'opus' }] }
    expect((await levels.preview(SPACE, local)).errors).toEqual([LEVEL_SETTINGS_LOCAL_MESSAGE])
    await expect(levels.apply(SPACE, local, {})).rejects.toThrow(LEVEL_SETTINGS_LOCAL_MESSAGE)
    await expect(levels.read(MACHINE, { kind: 'claudeMd', file: 'CLAUDE.local.md' })).rejects.toThrow(/solo existe en un repo/)
    const repoOverview = await applyAt(repoLevel(repoA), local)
    expect(repoOverview.level).toEqual(repoLevel(repoA))
    expect(repoOverview.settings.map((s) => [s.scope, s.exists])).toEqual([
      ['shared', false],
      ['local', true]
    ])
    expect((await levels.overview(SPACE)).settings.map((s) => s.scope)).toEqual(['shared'])
  })

  it('un nivel que no existe falla antes de tocar nada', async () => {
    const edit: ConfigEdit = { kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.md' }, content: 'x' }
    await expect(levels.preview(repoLevel(join(tmp, 'fuera')), edit)).rejects.toThrow(NOT_A_REPO_MESSAGE)
    await expect(levels.apply({ kind: 'space', spaceId: OTHER_SPACE_ID }, edit, { 'CLAUDE.md': null })).rejects.toThrow(
      NO_SPACE_MESSAGE
    )
    await expect(fs.stat(join(tmp, 'fuera', 'CLAUDE.md'))).rejects.toThrow()
  })

  it('los hooks desactivados del space van con su nivel', async () => {
    await writeIn(spaceDir, '.claude/settings.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } }))
    const overview = await applyAt(SPACE, { kind: 'hookDisable', scope: 'shared', event: 'Stop', groupIndex: 0, hookIndex: 0 })
    expect(disabled.map((h) => h.level)).toEqual([SPACE])
    expect(overview.disabledHooks).toHaveLength(1)
    expect((await levels.overview(repoLevel(repoA))).disabledHooks).toEqual([])
    expect((await levels.overview(MACHINE)).disabledHooks).toEqual([])
  })

  it('al guardar el CLAUDE.md del space, avisa de los repos que dejan de leer su AGENTS.md', async () => {
    const repoB = join(spaceDir, 'b')
    const repoC = join(spaceDir, 'c')
    await gitInit(repoB)
    await gitInit(repoC)
    await writeIn(repoA, 'AGENTS.md', '# a\n')
    await writeIn(repoB, 'AGENTS.md', '# b\n')
    await writeIn(repoB, 'CLAUDE.md', '# b manda\n')
    await writeIn(external, 'AGENTS.md', '# fuera: no lo tapa\n')
    const edit: ConfigEdit = { kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.md' }, content: '# Space\n' }
    expect((await levels.preview(SPACE, edit)).warnings).toEqual([WARN_INHERITED, agentsMdWarning(['a'])])
    await writeIn(repoC, 'AGENTS.md', '# c\n')
    expect((await levels.preview(SPACE, edit)).warnings).toEqual([WARN_INHERITED, agentsMdWarning(['a', 'c'])])
    expect(agentsMdWarning(['a', 'c'])).toMatch(/^Con claude lanzado a mano, a, c dejarán/)
    // Otros archivos del space, o el CLAUDE.md del equipo, no avisan.
    const settings: ConfigEdit = { kind: 'settingsSet', scope: 'shared', changes: [{ path: ['model'], value: 'opus' }] }
    expect((await levels.preview(SPACE, settings)).warnings).toEqual([WARN_INHERITED])
    expect((await levels.preview(MACHINE, edit)).warnings).toEqual([WARN_INHERITED])
  })
})

describe('config:level-watch', () => {
  it('vigila el nivel y los de encima; null deja de vigilar', async () => {
    await levels.watch(repoLevel(repoA))
    await watcher.ready()
    expect(watcher.watched.map((w) => w.level.kind)).toEqual(['machine', 'space', 'repo'])
    await fs.writeFile(join(machineConfigDir(userData), '.mcp.json'), '{}\n')
    await fs.writeFile(join(spaceDir, 'CLAUDE.md'), '# space\n')
    await fs.writeFile(join(repoA, 'CLAUDE.md'), '# a\n')
    await waitFor(() => new Set(events.map((e) => e.level?.kind)).size === 3)
    expect(events.find((e) => e.level?.kind === 'machine')).toMatchObject({ projectPath: '', relPaths: ['.mcp.json'] })
    expect(events.find((e) => e.level?.kind === 'space')).toMatchObject({ projectPath: '', relPaths: ['CLAUDE.md'], level: SPACE })
    expect(events.find((e) => e.level?.kind === 'repo')).toMatchObject({ projectPath: repoA, relPaths: ['CLAUDE.md'] })
    await levels.watch(null)
    expect(watcher.watched).toEqual([])
  })

  it('un nivel que no existe: falla y sigue lo de antes', async () => {
    await levels.watch(SPACE)
    await expect(levels.watch(repoLevel(join(tmp, 'fuera')))).rejects.toThrow(NOT_A_REPO_MESSAGE)
    expect(watcher.watched.map((w) => w.level)).toEqual([MACHINE, SPACE])
  })
})
