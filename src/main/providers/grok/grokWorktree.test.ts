import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  expectedGrokWorktreePath,
  grokHomeOf,
  grokRepoKey,
  grokTakenWorktreeSlugs,
  grokWorktreesRoot,
  locateGrokWorktree
} from './grokWorktree'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true
  }).trim()
}

async function newRepo(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  await fs.writeFile(join(dir, 'a.txt'), 'a', 'utf8')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'init')
}

describe('grokRepoKey: como la CLI real (grok worktree create)', () => {
  it('carpeta padre y repo, en minúsculas y sin lo que no sea a-z, 0-9 o -', () => {
    expect(grokRepoKey(join('C:', 'tmp', 'wt-test', 'repo-a'))).toBe('wt-test-repo-a')
    expect(grokRepoKey(join('C:', 'tmp', 'Sub Dir', 'My.Repo_X'))).toBe('sub-dir-myrepo-x')
    expect(grokRepoKey(join('C:', 'tmp', 'wt-test', 'Clón Ñ'))).toBe('wt-test-cln')
  })
})

describe('GROK_HOME', () => {
  it('se lee sin distinguir mayúsculas en Windows; sin él, no hay carpeta (nunca ~/.grok)', () => {
    expect(grokHomeOf({ grok_home: 'C:\\g' }, 'win32')).toBe('C:\\g')
    expect(grokHomeOf({ grok_home: '/g' }, 'linux')).toBeNull()
    expect(grokWorktreesRoot({}, 'win32')).toBeNull()
    expect(grokWorktreesRoot({ GROK_HOME: join('C:', 'g') })).toBe(join('C:', 'g', 'worktrees'))
    expect(expectedGrokWorktreePath({ GROK_HOME: join('C:', 'g') }, join('C:', 'dev', 'app'), 'uno')).toBe(
      join('C:', 'g', 'worktrees', 'dev-app', 'uno')
    )
  })
})

describe('locateGrokWorktree y grokTakenWorktreeSlugs (git real)', () => {
  let root = ''
  let home = ''
  let repo = ''
  let other = ''

  beforeAll(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'orquesta-grokwt-'))
    home = join(root, 'home')
    repo = join(root, 'dev', 'app')
    other = join(root, 'dev2', 'app')
    await newRepo(repo)
    await newRepo(other)
    // Como `grok -w`: HEAD desacoplado en `<GROK_HOME>/worktrees/<clave>/<nombre>`; la clave no es la prevista.
    git(repo, 'worktree', 'add', '-q', '--detach', join(home, 'worktrees', 'otra-clave', 'uno'))
    // Mismo nombre, pero de otro repo: no vale.
    git(other, 'worktree', 'add', '-q', '--detach', join(home, 'worktrees', 'dev2-app', 'dos'))
    // Una carpeta suelta con el nombre buscado: no es un checkout.
    await fs.mkdir(join(home, 'worktrees', 'dev-app', 'dos'), { recursive: true })
  })

  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  it('encuentra el del mismo repo aunque la clave no sea la prevista', async () => {
    const env = { GROK_HOME: home }
    expect(await locateGrokWorktree(env, repo, 'uno')).toBe(join(home, 'worktrees', 'otra-clave', 'uno'))
  })

  it('no da uno de otro repo ni una carpeta que no es un checkout', async () => {
    expect(await locateGrokWorktree({ GROK_HOME: home }, repo, 'dos')).toBeNull()
    expect(await locateGrokWorktree({ GROK_HOME: home }, other, 'dos')).toBe(join(home, 'worktrees', 'dev2-app', 'dos'))
  })

  it('sin GROK_HOME o con un nombre que sale de la carpeta, nada', async () => {
    expect(await locateGrokWorktree({}, repo, 'uno')).toBeNull()
    expect(await locateGrokWorktree({ GROK_HOME: home }, repo, '..')).toBeNull()
    expect(await locateGrokWorktree({ GROK_HOME: home }, repo, 'a/b')).toBeNull()
  })

  it('nombres ocupados: los de todas las claves', async () => {
    expect((await grokTakenWorktreeSlugs({ GROK_HOME: home })).sort()).toEqual(['dos', 'uno'])
    expect(await grokTakenWorktreeSlugs({})).toEqual([])
  })
})
