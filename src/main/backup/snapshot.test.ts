// Motor de la copia con git real en carpetas temporales (sin red): instantánea sin tocar nada del usuario, filtros,
// modo aplanado, worktrees, push a un remoto bare local, recuperar y la lista blanca de órdenes.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backupRefName, machineRefKey } from '@shared/backup'
import { cleanEnv } from '../env/shellEnv'
import { assertAllowedGit, createBackupGit, FORBIDDEN_COMMANDS } from './git'
import { classifyPushError, pushRefs } from './push'
import { pickPushRemote, parseConfigZ } from './remote'
import { listRemoteCopies, restoreAsBranch } from './restore'
import { gitBusy, listTargets, takeSnapshot } from './snapshot'
import type { BackupTarget } from './snapshot'

const git = createBackupGit({ getEnv: async () => cleanEnv(process.env) })
const secretKey = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ')

// git real en Windows: cada proceso ~100 ms, bastante más con toda la batería en paralelo.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

let base: string
let repo: string
let remote: string
let idx: string

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Prueba', '-c', 'user.email=prueba@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

function write(path: string, content: string | Buffer): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

function rootTarget(dir = repo): BackupTarget {
  return { dir, label: 'main', branch: 'main', worktree: false }
}

/** Lo que el usuario vería cambiado: índice (bytes y fecha), HEAD, refs, stash, status y archivos. */
function userState(dir: string): Record<string, unknown> {
  const index = join(dir, '.git', 'index')
  const files = ['a.txt', 'b.txt', 'd.txt', 'ñ espacio.txt'].map((f) => {
    const p = join(dir, f)
    return existsSync(p) ? [f, readFileSync(p, 'utf8'), statSync(p).mtimeMs] : [f, null]
  })
  return {
    index: existsSync(index) ? readFileSync(index).toString('base64') : null,
    indexMtime: existsSync(index) ? statSync(index).mtimeMs : null,
    head: sh(dir, 'rev-parse', 'HEAD'),
    refs: sh(dir, 'for-each-ref'),
    stash: sh(dir, 'stash', 'list'),
    status: execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }),
    files
  }
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'orquesta-backup-'))
  repo = join(base, 'repo')
  remote = join(base, 'remote.git')
  idx = join(base, 'idx', 'main.index')
  mkdirSync(join(base, 'idx'), { recursive: true })
  mkdirSync(repo)
  sh(base, 'init', '-q', '--bare', '-b', 'main', remote)
  sh(repo, 'init', '-q', '-b', 'main')
  write(join(repo, 'a.txt'), 'a\n')
  write(join(repo, 'b.txt'), 'b\n')
  write(join(repo, 'c.txt'), 'c\n')
  write(join(repo, 'd.txt'), 'd\n')
  write(join(repo, '.gitignore'), 'ignorado.txt\n')
  sh(repo, 'add', '.')
  sh(repo, 'commit', '-q', '-m', 'inicio')
  sh(repo, 'remote', 'add', 'origin', remote)
  sh(repo, 'push', '-q', 'origin', 'main')
})

afterEach(() => {
  // Un git que tarde en soltar la carpeta no hace fallar la prueba.
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    // Se queda en la carpeta temporal.
  }
})

describe('instantánea', () => {
  it('recoge lo sin commit y lo nuevo, filtra secretos, grandes e ignorados, y no toca nada del usuario', async () => {
    write(join(repo, 'a.txt'), 'a cambiado\n')
    write(join(repo, 'b.txt'), 'b preparado\n')
    sh(repo, 'add', 'b.txt')
    write(join(repo, 'b.txt'), 'b preparado y vuelto a cambiar\n')
    rmSync(join(repo, 'c.txt'))
    write(join(repo, 'ñ espacio.txt'), 'nuevo\n')
    write(join(repo, '.env'), 'API=1\n')
    write(join(repo, 'notas.md'), `${secretKey}\nabc\n`)
    write(join(repo, 'grande.bin'), Buffer.alloc(6 * 1024 * 1024, 1))
    write(join(repo, 'ignorado.txt'), 'no\n')
    // Un archivo «tocado» (stat sucio): un `git status` normal reescribiría el índice.
    const future = new Date(Date.now() + 60_000)
    utimesSync(join(repo, 'd.txt'), future, future)
    // Un git del agente a medias.
    writeFileSync(join(repo, '.git', 'index.lock'), '')
    const before = userState(repo)

    const snap = await takeSnapshot(git, { target: rootTarget(), indexFile: idx, remoteName: 'origin', machineName: 'pc' })
    expect(snap.kind).toBe('commit')
    if (snap.kind !== 'commit') return
    expect(userState(repo)).toEqual(before)
    expect(existsSync(idx)).toBe(false)
    expect(sh(repo, 'for-each-ref', 'refs/orquesta')).toBe('')

    const files = sh(repo, 'ls-tree', '-r', '--name-only', '-z', snap.commit).split('\0').filter(Boolean)
    expect(files).toEqual(expect.arrayContaining(['a.txt', 'b.txt', 'd.txt', 'ñ espacio.txt', '.gitignore']))
    for (const out of ['c.txt', '.env', 'grande.bin', 'ignorado.txt', 'notas.md']) expect(files).not.toContain(out)
    expect(sh(repo, 'show', `${snap.commit}:b.txt`)).toBe('b preparado y vuelto a cambiar\n')
    expect(sh(repo, 'rev-parse', `${snap.commit}^`).trim()).toBe(before.head && String(before.head).trim())
    expect(snap.excluded).toEqual([
      { path: '.env', reason: 'secret-name' },
      { path: 'grande.bin', reason: 'size' },
      { path: 'notas.md', reason: 'secret-content' }
    ])
    expect(snap.flattened).toBe(false)
    expect(sh(repo, 'log', '-1', '--format=%B', snap.commit)).toContain('Orquesta-Machine: pc')
    rmSync(join(repo, '.git', 'index.lock'))
  })

  it('sin cambios: la misma huella no hace nada; otra huella con el mismo árbol, tampoco commit', async () => {
    write(join(repo, 'a.txt'), 'a cambiado\n')
    const first = await takeSnapshot(git, { target: rootTarget(), indexFile: idx, remoteName: 'origin', machineName: 'pc' })
    if (first.kind !== 'commit') throw new Error('esperaba commit')
    const previous = { fingerprint: first.fingerprint, tree: first.tree, base: first.base }
    expect((await takeSnapshot(git, { target: rootTarget(), indexFile: idx, remoteName: 'origin', machineName: 'pc', previous })).kind).toBe(
      'unchanged'
    )
    const later = new Date(Date.now() + 120_000)
    utimesSync(join(repo, 'a.txt'), later, later)
    const again = await takeSnapshot(git, { target: rootTarget(), indexFile: idx, remoteName: 'origin', machineName: 'pc', previous })
    expect(again.kind).toBe('same-tree')
  })

  it('modo aplanado: un commit sin subir con un .env cuelga del último subido y sin el .env', async () => {
    const pushed = sh(repo, 'rev-parse', 'HEAD').trim()
    write(join(repo, '.env'), 'API=1\n')
    write(join(repo, 'a.txt'), 'a en un commit sin subir\n')
    sh(repo, 'add', '-f', '.env', 'a.txt')
    sh(repo, 'commit', '-q', '-m', 'sin subir')
    write(join(repo, 'nuevo.txt'), 'n\n')
    const snap = await takeSnapshot(git, { target: rootTarget(), indexFile: idx, remoteName: 'origin', machineName: 'pc' })
    if (snap.kind !== 'commit') throw new Error('esperaba commit')
    expect(snap.flattened).toBe(true)
    expect(sh(repo, 'rev-parse', `${snap.commit}^`).trim()).toBe(pushed)
    const files = sh(repo, 'ls-tree', '-r', '--name-only', snap.commit)
    expect(files).toContain('nuevo.txt')
    expect(files).not.toContain('.env')
    expect(sh(repo, 'show', `${snap.commit}:a.txt`)).toBe('a en un commit sin subir\n')
  })

  it('commits sin subir y limpios: van en la cadena (la copia cuelga de HEAD)', async () => {
    write(join(repo, 'a.txt'), 'a2\n')
    sh(repo, 'commit', '-q', '-am', 'limpio')
    const head = sh(repo, 'rev-parse', 'HEAD').trim()
    write(join(repo, 'b.txt'), 'b2\n')
    const snap = await takeSnapshot(git, { target: rootTarget(), indexFile: idx, remoteName: 'origin', machineName: 'pc' })
    if (snap.kind !== 'commit') throw new Error('esperaba commit')
    expect(snap.flattened).toBe(false)
    expect(sh(repo, 'rev-parse', `${snap.commit}^`).trim()).toBe(head)
  })

  it('repo sin commits: commit sin padre con lo que hay', async () => {
    const empty = join(base, 'vacio')
    mkdirSync(empty)
    sh(empty, 'init', '-q', '-b', 'main')
    write(join(empty, 'x.txt'), 'x\n')
    const snap = await takeSnapshot(git, { target: rootTarget(empty), indexFile: idx, remoteName: null, machineName: 'pc' })
    if (snap.kind !== 'commit') throw new Error('esperaba commit')
    expect(snap.base).toBeNull()
    expect(sh(empty, 'cat-file', '-p', snap.commit)).not.toContain('parent ')
    expect(sh(empty, 'ls-tree', '-r', '--name-only', snap.commit).trim()).toBe('x.txt')
  })

  it('worktrees: cada uno es un objetivo, y desde la raíz el worktree sin ignorar no entra', async () => {
    const wt = join(repo, '.claude', 'worktrees', 'agente')
    sh(repo, 'worktree', 'add', '-q', '-b', 'worktree-agente', wt)
    write(join(wt, 'del-agente.txt'), 'hola\n')
    const targets = await listTargets(git, repo)
    expect(targets.map((t) => [t.label, t.worktree])).toEqual([
      ['main', false],
      ['worktree-agente', true]
    ])
    const fromRoot = await takeSnapshot(git, { target: targets[0]!, indexFile: idx, remoteName: 'origin', machineName: 'pc' })
    if (fromRoot.kind !== 'commit') throw new Error('esperaba commit')
    expect(sh(repo, 'ls-tree', '-r', '--name-only', fromRoot.commit)).not.toContain('.claude')
    const fromWt = await takeSnapshot(git, { target: targets[1]!, indexFile: idx, remoteName: 'origin', machineName: 'pc' })
    if (fromWt.kind !== 'commit') throw new Error('esperaba commit')
    expect(sh(repo, 'ls-tree', '-r', '--name-only', fromWt.commit)).toContain('del-agente.txt')
  })

  it('git a medias (index.lock o un merge): ocupado', async () => {
    expect(await gitBusy(git, repo)).toBe(false)
    writeFileSync(join(repo, '.git', 'index.lock'), '')
    expect(await gitBusy(git, repo)).toBe(true)
    rmSync(join(repo, '.git', 'index.lock'))
    writeFileSync(join(repo, '.git', 'MERGE_HEAD'), 'x\n')
    expect(await gitBusy(git, repo)).toBe(true)
  })
})

describe('push y recuperar con un remoto bare local', () => {
  it('sube sin hooks, sin refs locales ni FETCH_HEAD, lista y recupera como rama nueva en otro clon', async () => {
    // Un pre-push que falla: con `--no-verify` no se ejecuta.
    write(join(repo, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 1\n')
    write(join(repo, 'a.txt'), 'trabajo sin commit\n')
    write(join(repo, 'nuevo.txt'), 'nuevo\n')
    const snap = await takeSnapshot(git, { target: rootTarget(), indexFile: idx, remoteName: 'origin', machineName: 'pc' })
    if (snap.kind !== 'commit') throw new Error('esperaba commit')
    const machineId = '082782f1-e4f5-40b7-ac43-02fad082a7dd'
    const ref = backupRefName(machineRefKey(machineId), new Date('2026-12-14T10:00:00Z'), 'main')!
    const old = backupRefName(machineRefKey(machineId), new Date('2026-12-01T10:00:00Z'), 'main')!
    expect(await pushRefs(git, { dir: repo, url: remote, updates: [{ sha: snap.commit, ref: old }], deletes: [], credentialConfig: [] })).toEqual({ ok: true })
    // Atómico: una nueva y el borrado de la vieja en un solo push.
    expect(await pushRefs(git, { dir: repo, url: remote, updates: [{ sha: snap.commit, ref }], deletes: [old], credentialConfig: [] })).toEqual({
      ok: true
    })
    expect(sh(repo, 'for-each-ref', 'refs/orquesta')).toBe('')
    expect(sh(remote, 'for-each-ref', '--format=%(refname)', 'refs/orquesta').trim()).toBe(ref)

    // Otra máquina: un clon normal no trae las copias; `ls-remote` sí las ve.
    const other = join(base, 'otro')
    sh(base, 'clone', '-q', remote, other)
    expect(sh(other, 'for-each-ref', 'refs/orquesta')).toBe('')
    const copies = await listRemoteCopies(git, other, remote, 'otra-maquina', [])
    expect(copies).toHaveLength(1)
    expect(copies[0]).toMatchObject({ ref, sha: snap.commit, branch: 'main', thisMachine: false })
    const status = sh(other, 'status', '--porcelain')
    const result = await restoreAsBranch(git, other, remote, copies[0]!, [])
    expect(result.branch).toBe('recuperado/082782f1e4f5-main-20261214-1000')
    expect(sh(other, 'show', `${result.branch}:a.txt`)).toBe('trabajo sin commit\n')
    expect(sh(other, 'show', `${result.branch}:nuevo.txt`)).toBe('nuevo\n')
    expect(sh(other, 'status', '--porcelain')).toBe(status)
    expect(sh(other, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main')
    expect(existsSync(join(other, '.git', 'FETCH_HEAD'))).toBe(false)
    // Otra vez: no pisa la rama de antes.
    expect((await restoreAsBranch(git, other, remote, copies[0]!, [])).branch).toBe(`${result.branch}-2`)
  })

  it('clasifica los rechazos de GitHub (textos de §3.6)', () => {
    expect(classifyPushError("fatal: could not read Username for 'https://github.com': No such file or directory").problem).toBe('auth')
    expect(classifyPushError('fatal: unable to access \'https://github.com/a/b.git/\': Could not resolve host: github.com').problem).toBe(
      'network'
    )
    expect(classifyPushError('!\tabc:refs/orquesta/backup/x\t[rejected] (non-fast-forward)\nDone').problem).toBe('rejected')
    expect(classifyPushError('remote: error: GH013: Repository rule violations found for refs/orquesta/backup/x.').problem).toBe('rejected')
    expect(classifyPushError('fatal: bad object 1234').problem).toBe('error')
    expect(classifyPushError(`remote: token ghp_${'a'.repeat(36)} rejected`).message).not.toContain('ghp_aaaa')
  })
})

describe('remoto de push', () => {
  it('pushRemote → pushDefault → remote de la rama → origin; la URL configurada', () => {
    const config = parseConfigZ(
      [
        'remote.origin.url\nhttps://github.com/prueba/demo.git',
        'remote.fork.url\ngit@github.com:otra/demo.git',
        'remote.gl.url\nhttps://gitlab.com/a/b.git',
        'branch.Feat/X.remote\nfork'
      ].join('\0') + '\0'
    )
    expect(pickPushRemote(config, 'main')).toEqual({ name: 'origin', url: 'https://github.com/prueba/demo.git', nameWithOwner: 'prueba/demo' })
    expect(pickPushRemote(config, 'Feat/X')?.nameWithOwner).toBe('otra/demo')
    config.set('remote.pushdefault', 'gl')
    expect(pickPushRemote(config, 'main')).toMatchObject({ name: 'gl', nameWithOwner: null })
  })
})

describe('lista blanca de órdenes', () => {
  it('nunca checkout, reset, stash, add ni read-tree -u; config y worktree solo de lectura', () => {
    for (const name of FORBIDDEN_COMMANDS) expect(() => assertAllowedGit([name]), name).toThrow()
    expect(() => assertAllowedGit(['-c', 'x=y', 'checkout', 'main'])).toThrow()
    expect(() => assertAllowedGit(['read-tree', '-u', 'HEAD'])).toThrow()
    expect(() => assertAllowedGit(['read-tree', '-m', 'HEAD'])).toThrow()
    expect(() => assertAllowedGit(['config', 'user.name', 'x'])).toThrow()
    expect(() => assertAllowedGit(['worktree', 'add', 'x'])).toThrow()
    expect(() => assertAllowedGit(['push', 'origin', 'main'])).toThrow()
    expect(() => assertAllowedGit(['fetch', 'origin'])).toThrow()
    expect(() => assertAllowedGit(['branch', '-D', 'main'])).toThrow()
    expect(() => assertAllowedGit(['status', '--porcelain=v2'])).not.toThrow()
    expect(() => assertAllowedGit(['-c', 'a=b', 'push', '--no-verify', 'x'])).not.toThrow()
  })

  it('la copia nunca lanza una orden prohibida (git falso que apunta todo)', async () => {
    const seen: string[][] = []
    const spy: typeof git = async (args, options) => {
      seen.push(args)
      return git(args, options)
    }
    write(join(repo, 'a.txt'), 'cambio\n')
    write(join(repo, 'nuevo.txt'), 'n\n')
    await takeSnapshot(spy, { target: rootTarget(), indexFile: idx, remoteName: 'origin', machineName: 'pc' })
    const names = seen.map((a) => a[0])
    for (const forbidden of FORBIDDEN_COMMANDS) expect(names).not.toContain(forbidden)
    expect(seen.find((a) => a[0] === 'read-tree')).not.toContain('-u')
  })
})
