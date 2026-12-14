import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_DOCS_LEVEL_SETTINGS, DOC_MAX_BYTES } from '@shared/docs'
import type { DocsLevelSettings } from '@shared/docs'
import type { Space } from '@shared/types'
import { DocsService } from './docsService'
import { DocsRoots } from './roots'

let base: string
let space: Space
let repo: string
let settings: Record<string, DocsLevelSettings>

function service(): DocsService {
  const roots = new DocsRoots({
    userDataDir: join(base, 'userData'),
    getSpaces: () => [space],
    getDocsLevel: (level) => settings[level.kind === 'repo' ? `repo:${level.projectPath}` : level.kind] ?? DEFAULT_DOCS_LEVEL_SETTINGS,
    folderRules: () => ({ platform: process.platform, homeDir: join(base, 'home'), excluded: [join(base, 'userData')] }),
    scan: async () => [{ path: repo, name: 'repo', spaceId: space.id, isSpaceRoot: false, isExternal: false }]
  })
  return new DocsService({ roots, forbidden: () => [join(base, 'userData')] })
}

const R = (): { kind: 'repo'; projectPath: string } => ({ kind: 'repo', projectPath: repo })

beforeEach(async () => {
  base = await fs.mkdtemp(join(tmpdir(), 'orq-docs-'))
  const spaceDir = join(base, 'space')
  repo = join(spaceDir, 'repo')
  await fs.mkdir(join(repo, '.git'), { recursive: true })
  await fs.mkdir(join(repo, 'docs', 'notas'), { recursive: true })
  space = { id: '11111111-1111-4111-8111-111111111111', path: spaceDir, name: 'space', addedAt: '' }
  settings = {}
})

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true })
})

describe('DocsService', () => {
  it('lists the tree without hidden folders, node_modules or other files', async () => {
    const docs = join(repo, 'docs')
    await fs.mkdir(join(docs, '.obsidian'))
    await fs.writeFile(join(docs, '.obsidian', 'app.json'), '{}')
    await fs.mkdir(join(docs, 'node_modules'))
    await fs.writeFile(join(docs, 'node_modules', 'x.md'), '')
    await fs.writeFile(join(docs, 'a.md'), '# A')
    await fs.writeFile(join(docs, 'notas', 'b.md'), '')
    await fs.writeFile(join(docs, 'notas', 'img.png'), 'png')
    await fs.writeFile(join(docs, 'script.bat'), 'x')
    await fs.writeFile(join(docs, 'a.md.tmp-1-2'), 'x')
    const tree = await service().tree(R())
    expect(tree).toEqual({
      entries: [
        { rel: 'a.md', kind: 'file' },
        { rel: 'notas', kind: 'dir' },
        { rel: 'notas/b.md', kind: 'file' },
        { rel: 'notas/img.png', kind: 'file' }
      ],
      truncated: false
    })
  })

  it('refuses paths that leave the root', async () => {
    const s = service()
    await expect(s.read(R(), '../x.md')).rejects.toThrow()
    await expect(s.read(R(), 'C:/x.md')).rejects.toThrow()
    await expect(s.read(R(), '.obsidian/x.md')).rejects.toThrow()
  })

  it('refuses a junction or symlink that leaves the root', async () => {
    const outside = join(base, 'outside')
    await fs.mkdir(outside)
    await fs.writeFile(join(outside, 'secret.md'), 'secreto')
    await fs.symlink(outside, join(repo, 'docs', 'link'), 'junction')
    const s = service()
    await expect(s.read(R(), 'link/secret.md')).rejects.toThrow(/sale de su carpeta/)
    await expect(s.write(R(), 'link/new.md', 'x', null)).rejects.toThrow(/sale de su carpeta/)
    // Ni se lista.
    expect((await s.tree(R())).entries.some((e) => e.rel.startsWith('link'))).toBe(false)
  })

  it('refuses big or binary files', async () => {
    await fs.writeFile(join(repo, 'docs', 'big.md'), Buffer.alloc(DOC_MAX_BYTES + 1, 97))
    await fs.writeFile(join(repo, 'docs', 'bin.md'), Buffer.from([65, 0, 66]))
    const s = service()
    await expect(s.read(R(), 'big.md')).rejects.toThrow(/demasiado grande/)
    await expect(s.read(R(), 'bin.md')).rejects.toThrow(/no es texto/)
  })

  it('saves with the hash and reports a conflict when the disk changed', async () => {
    const file = join(repo, 'docs', 'a.md')
    await fs.writeFile(file, '\uFEFFuno\r\n')
    const s = service()
    const read = await s.read(R(), 'a.md')
    expect(read.content).toBe('\uFEFFuno\r\n')
    const saved = await s.write(R(), 'a.md', '\uFEFFdos\r\n', read.hash)
    expect(saved.kind).toBe('saved')
    expect(await fs.readFile(file, 'utf8')).toBe('\uFEFFdos\r\n')
    // Un agente escribe entre medias: la huella vieja ya no vale.
    await fs.writeFile(file, 'del agente\n')
    const conflict = await s.write(R(), 'a.md', 'mío', read.hash)
    expect(conflict).toMatchObject({ kind: 'conflict', disk: { content: 'del agente\n' } })
    expect(await fs.readFile(file, 'utf8')).toBe('del agente\n')
  })

  it('toggles a task even if another line changed, and refuses when it is gone', async () => {
    const file = join(repo, 'docs', 't.md')
    await fs.writeFile(file, '# T\n- [ ] a\n- [ ] b\n')
    const s = service()
    // El agente añade líneas arriba: la tarea se movió pero sigue siendo única.
    await fs.writeFile(file, '# T\nnueva\n- [ ] a\n- [ ] b\n')
    const r = await s.toggleTask(R(), 't.md', 1, '- [ ] a')
    expect(r.kind).toBe('saved')
    expect(await fs.readFile(file, 'utf8')).toBe('# T\nnueva\n- [x] a\n- [ ] b\n')
    const gone = await s.toggleTask(R(), 't.md', 3, '- [ ] zzz')
    expect(gone.kind).toBe('changed')
  })

  it('creates notes and folders without overwriting', async () => {
    const s = service()
    expect(await s.create(R(), '', 'Decisión', 'note')).toBe('Decisión.md')
    expect(await s.create(R(), 'notas', 'sub', 'dir')).toBe('notas/sub')
    await expect(s.create(R(), '', 'Decisión', 'note')).rejects.toThrow(/Ya existe/)
    await expect(s.create(R(), '', '../x', 'note')).rejects.toThrow(/no válido/)
  })

  it('creates the root folder and resolves the machine folder only when allowed', async () => {
    await fs.rm(join(repo, 'docs'), { recursive: true })
    const s = service()
    expect((await s.tree(R())).entries).toEqual([])
    await s.createRoot(R())
    expect((await fs.stat(join(repo, 'docs'))).isDirectory()).toBe(true)
    settings['machine'] = { ...DEFAULT_DOCS_LEVEL_SETTINGS, dir: join(base, 'userData', 'x') }
    await expect(s.tree({ kind: 'machine' })).resolves.toEqual({ entries: [], truncated: false })
    await expect(s.read({ kind: 'machine' }, 'a.md')).rejects.toThrow(/aún no tiene carpeta/)
  })

  it('serves only listed image types', async () => {
    await fs.writeFile(join(repo, 'docs', 'i.png'), Buffer.from([1, 2, 3]))
    const s = service()
    expect(await s.readAsset(R(), 'i.png')).toEqual({ mime: 'image/png', base64: 'AQID' })
    await expect(s.readAsset(R(), 'x.exe')).rejects.toThrow()
  })
})
