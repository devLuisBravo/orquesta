import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { slugify, uniqueSlug } from '@shared/slug'
import {
  currentBranch,
  findOrchestrator,
  hasCommits,
  inspectProject,
  parseFrontmatterName,
  readWorktreeBaseMode,
  resolveWorktreeBase
} from './worktree'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true
  }).trim()
}

let root = ''
let home = ''
let empty = ''
let local = ''
let withRemote = ''

async function write(file: string, content: string): Promise<void> {
  await fs.mkdir(join(file, '..'), { recursive: true })
  await fs.writeFile(file, content, 'utf8')
}

beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'orquesta-wt-'))
  home = join(root, 'home')
  await fs.mkdir(home)

  empty = join(root, 'empty')
  await fs.mkdir(empty)
  git(empty, 'init', '-q', '-b', 'main')

  local = join(root, 'local')
  await fs.mkdir(local)
  git(local, 'init', '-q', '-b', 'trunk')
  await write(join(local, 'a.txt'), 'a')
  git(local, 'add', '.')
  git(local, 'commit', '-q', '-m', 'init')

  // Repo con remoto: clon de un bare con rama por defecto `main`, y checkout local en `feature`.
  const bare = join(root, 'bare.git')
  git(root, 'clone', '-q', '--bare', local, bare)
  git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/trunk')
  withRemote = join(root, 'with-remote')
  git(root, 'clone', '-q', bare, withRemote)
  git(withRemote, 'checkout', '-q', '-b', 'feature')
})

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('slug único', () => {
  it('sin ocupados devuelve el slug', () => {
    expect(uniqueSlug(slugify('Revisión "UI" home'), [])).toBe('revision-ui-home')
  })
  it('con ocupados añade sufijo, sin distinguir mayúsculas', () => {
    expect(uniqueSlug('dos', ['DOS'])).toBe('dos-2')
    expect(uniqueSlug('dos', ['dos', 'dos-2'])).toBe('dos-3')
  })
})

describe('git en repos temporales', () => {
  it('repo sin commits', async () => {
    expect(await hasCommits(empty)).toBe(false)
    expect(await currentBranch(empty)).toBeNull()
    const base = await resolveWorktreeBase(empty, home)
    expect(base).toEqual({ mode: 'fresh', modeSource: 'default', ref: null, fellBackToLocal: false })
  })

  it('fresh sin remoto: cae a la rama local', async () => {
    expect(await hasCommits(local)).toBe(true)
    expect(await currentBranch(local)).toBe('trunk')
    const base = await resolveWorktreeBase(local, home)
    expect(base).toEqual({ mode: 'fresh', modeSource: 'default', ref: 'trunk', fellBackToLocal: true })
  })

  it('fresh con origin/HEAD: origin/<rama por defecto>', async () => {
    const base = await resolveWorktreeBase(withRemote, home)
    expect(base).toEqual({ mode: 'fresh', modeSource: 'default', ref: 'origin/trunk', fellBackToLocal: false })
  })

  it('head: la rama local actual', async () => {
    await write(join(withRemote, '.claude', 'settings.json'), JSON.stringify({ worktree: { baseRef: 'head' } }))
    const base = await resolveWorktreeBase(withRemote, home)
    expect(base).toEqual({ mode: 'head', modeSource: 'settings', ref: 'feature', fellBackToLocal: false })
    await fs.rm(join(withRemote, '.claude'), { recursive: true, force: true })
  })
})

describe('worktree.baseRef', () => {
  it('precedencia local > proyecto > usuario y JSON inválido se salta', async () => {
    const repo = join(root, 'settings-repo')
    const userHome = join(root, 'settings-home', '.claude')
    await write(join(userHome, 'settings.json'), JSON.stringify({ worktree: { baseRef: 'head' } }))
    expect(await readWorktreeBaseMode(repo, userHome)).toEqual({ mode: 'head', source: 'user' })

    await write(join(repo, '.claude', 'settings.json'), JSON.stringify({ worktree: { baseRef: 'fresh' } }))
    expect(await readWorktreeBaseMode(repo, userHome)).toEqual({ mode: 'fresh', source: 'settings' })

    await write(join(repo, '.claude', 'settings.local.json'), '{ no es json')
    expect(await readWorktreeBaseMode(repo, userHome)).toEqual({ mode: 'fresh', source: 'settings' })

    await write(join(repo, '.claude', 'settings.local.json'), JSON.stringify({ worktree: { baseRef: 'head' } }))
    expect(await readWorktreeBaseMode(repo, userHome)).toEqual({ mode: 'head', source: 'settings.local' })
  })

  it('cuentas: se lee el settings.json de la carpeta de la cuenta, no el de otra', async () => {
    const repo = join(root, 'account-repo')
    const accountA = join(root, 'userdata', 'accounts', 'a')
    const accountB = join(root, 'userdata', 'accounts', 'b')
    await write(join(accountA, 'settings.json'), JSON.stringify({ worktree: { baseRef: 'head' } }))
    await fs.mkdir(accountB, { recursive: true })
    expect(await readWorktreeBaseMode(repo, accountA)).toEqual({ mode: 'head', source: 'user' })
    expect(await readWorktreeBaseMode(repo, accountB)).toEqual({ mode: 'fresh', source: 'default' })
  })

  it('sin settings: fresh por defecto', async () => {
    expect(await readWorktreeBaseMode(join(root, 'nada'), join(root, 'nadie'))).toEqual({
      mode: 'fresh',
      source: 'default'
    })
  })
})

describe('orquestador', () => {
  it('name del frontmatter', () => {
    expect(parseFrontmatterName('---\nname: jefe\ndescription: x\n---\nCuerpo')).toBe('jefe')
    expect(parseFrontmatterName('---\r\nname: "con comillas"\r\n---\r\n')).toBe('con comillas')
    expect(parseFrontmatterName('sin frontmatter\nname: no')).toBeNull()
  })

  it('fallback al nombre del archivo', async () => {
    const repo = join(root, 'orq')
    await write(join(repo, '.claude', 'agents', 'orquestador.md'), 'Sin frontmatter')
    expect((await findOrchestrator(repo))?.agentName).toBe('orquestador')
    expect(await findOrchestrator(join(root, 'no-existe'))).toBeNull()
  })
})

describe('inspectProject', () => {
  it('reúne slugs ocupados de carpetas y agentes vivos', async () => {
    await fs.mkdir(join(local, '.claude', 'worktrees', 'uno'), { recursive: true })
    const info = await inspectProject(local, {
      userConfigDir: join(home, '.claude'),
      liveAgents: [{ worktreeSlug: 'dos' }, { worktreeSlug: null }]
    })
    expect(info.hasCommits).toBe(true)
    expect(info.currentBranch).toBe('trunk')
    expect(info.liveAgentCount).toBe(2)
    expect(info.takenWorktreeSlugs.sort()).toEqual(['dos', 'uno'])
    expect(info.orchestrator).toBeNull()
  })
})
