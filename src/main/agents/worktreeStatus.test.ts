import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AgentWorktree } from '@shared/types'
import {
  claudeLockPid,
  getWorktreeStatus,
  isPidAlive,
  NO_WORKTREE_STATUS,
  parseStatusLines,
  removalBlocker,
  removeWorktree
} from './worktreeStatus'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true
  }).trim()
}

let root = ''
let repo = ''
let withRemote = ''

async function exists(path: string): Promise<boolean> {
  return fs.stat(path).then(
    () => true,
    () => false
  )
}

/** `git worktree add -b worktree-<slug> <repo>/.claude/worktrees/<slug>` como hace Claude Code. */
function addWorktree(base: string, slug: string, dir = join(base, '.claude', 'worktrees', slug)): AgentWorktree {
  git(base, 'worktree', 'add', '-q', '-b', `worktree-${slug}`, dir)
  return { slug, path: dir, baseRef: null }
}

function branchExists(base: string, branch: string): boolean {
  return git(base, 'branch', '--list', branch) !== ''
}

beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'orquesta-wts-'))
  repo = join(root, 'repo')
  await fs.mkdir(repo)
  git(repo, 'init', '-q', '-b', 'main')
  await fs.writeFile(join(repo, 'a.txt'), 'a', 'utf8')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')

  const bare = join(root, 'bare.git')
  git(root, 'clone', '-q', '--bare', repo, bare)
  withRemote = join(root, 'with-remote')
  git(root, 'clone', '-q', bare, withRemote)
})

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('getWorktreeStatus', () => {
  it('sin worktree: vacío', async () => {
    expect(await getWorktreeStatus(repo, null)).toEqual(NO_WORKTREE_STATUS)
  })

  it('carpeta que ya no existe: exists false con su ruta', async () => {
    const path = join(repo, '.claude', 'worktrees', 'nada')
    expect(await getWorktreeStatus(repo, { slug: 'nada', path, baseRef: null })).toEqual({
      ...NO_WORKTREE_STATUS,
      path
    })
  })

  it('limpio: rama, sin cambios y 0 commits fuera de la raíz', async () => {
    const wt = addWorktree(repo, 'limpio')
    expect(await getWorktreeStatus(repo, wt)).toEqual({
      exists: true,
      path: wt.path,
      branch: 'worktree-limpio',
      uncommitted: [],
      unpushed: 0,
      checked: true,
      ignored: []
    })
  })

  it('cambios sin commitear: líneas de porcelain con su espacio inicial', async () => {
    const wt = addWorktree(repo, 'sucio')
    await fs.writeFile(join(wt.path, 'a.txt'), 'cambiado', 'utf8')
    await fs.writeFile(join(wt.path, 'nuevo.txt'), 'n', 'utf8')
    const status = await getWorktreeStatus(repo, wt)
    expect(status.uncommitted).toEqual([' M a.txt', '?? nuevo.txt'])
  })
})

describe('removeWorktree', () => {
  it('limpio: se borra con git y la rama sigue', async () => {
    const wt = addWorktree(repo, 'borrar')
    const status = await removeWorktree(repo, wt, false)
    expect(status).toEqual({ ...NO_WORKTREE_STATUS, path: wt.path })
    expect(await exists(wt.path)).toBe(false)
    expect(branchExists(repo, 'worktree-borrar')).toBe(true)
    expect(git(repo, 'worktree', 'list')).not.toContain('borrar')
  })

  it('con cambios: se niega sin force y se borra con force', async () => {
    const wt = addWorktree(repo, 'cambios')
    await fs.writeFile(join(wt.path, 'nuevo.txt'), 'n', 'utf8')
    await expect(removeWorktree(repo, wt, false)).rejects.toThrow('1 cambio sin commitear')
    expect(await exists(wt.path)).toBe(true)
    await removeWorktree(repo, wt, true)
    expect(await exists(wt.path)).toBe(false)
    expect(branchExists(repo, 'worktree-cambios')).toBe(true)
  })

  it('sin remotos: un commit que no está en la rama de la raíz bloquea, sin hablar de remotos', async () => {
    const wt = addWorktree(repo, 'commit')
    await fs.writeFile(join(wt.path, 'b.txt'), 'b', 'utf8')
    git(wt.path, 'add', '.')
    git(wt.path, 'commit', '-q', '-m', 'b')
    expect((await getWorktreeStatus(repo, wt)).unpushed).toBe(1)
    const error = await removeWorktree(repo, wt, false).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('1 commit que no está en la rama main del repo')
    expect((error as Error).message).not.toContain('remoto')
    await removeWorktree(repo, wt, true)
    expect(await exists(wt.path)).toBe(false)
    // El commit sigue en su rama.
    expect(git(repo, 'log', '-1', '--format=%s', 'worktree-commit')).toBe('b')
  })

  it('con remotos: un commit sin subir bloquea; subido, ya no', async () => {
    const wt = addWorktree(withRemote, 'remoto')
    await fs.writeFile(join(wt.path, 'c.txt'), 'c', 'utf8')
    git(wt.path, 'add', '.')
    git(wt.path, 'commit', '-q', '-m', 'c')
    expect((await getWorktreeStatus(withRemote, wt)).unpushed).toBe(1)
    await expect(removeWorktree(withRemote, wt, false)).rejects.toThrow('1 commit sin subir a ningún remoto')
    git(wt.path, 'push', '-q', 'origin', 'worktree-remoto')
    expect((await getWorktreeStatus(withRemote, wt)).unpushed).toBe(0)
    await removeWorktree(withRemote, wt, false)
    expect(await exists(wt.path)).toBe(false)
  })

  it('fuera de .claude/worktrees: se niega aunque sea un worktree', async () => {
    const outside = addWorktree(repo, 'fuera', join(root, 'fuera'))
    await expect(removeWorktree(repo, outside, true)).rejects.toThrow('Solo se borran worktrees')
    // Con «..» para salir de la carpeta tampoco.
    const sneaky = { ...outside, path: join(repo, '.claude', 'worktrees', '..', '..', '..', 'fuera') }
    await expect(removeWorktree(repo, sneaky, true)).rejects.toThrow('Solo se borran worktrees')
    // Ni la propia carpeta de worktrees.
    await expect(removeWorktree(repo, { ...outside, path: join(repo, '.claude', 'worktrees') }, true)).rejects.toThrow(
      'Solo se borran worktrees'
    )
    expect(await exists(outside.path)).toBe(true)
  })

  it('una carpeta normal dentro de .claude/worktrees no se toca', async () => {
    const path = join(repo, '.claude', 'worktrees', 'carpeta')
    await fs.mkdir(path, { recursive: true })
    await fs.writeFile(join(path, 'x.txt'), 'x', 'utf8')
    await expect(removeWorktree(repo, { slug: 'carpeta', path, baseRef: null }, true)).rejects.toThrow(
      'no es un worktree de git'
    )
    expect(await exists(join(path, 'x.txt'))).toBe(true)
  })
})

describe('removeWorktree: bloqueos de git worktree lock', () => {
  it('bloqueo de una sesión de Claude ya terminada: se desbloquea y se borra', async () => {
    const wt = addWorktree(repo, 'bloq-muerto')
    git(repo, 'worktree', 'lock', '--reason', 'claude session bloq-muerto (pid 999999)', wt.path)
    expect(isPidAlive(999999)).toBe(false)
    await removeWorktree(repo, wt, false)
    expect(await exists(wt.path)).toBe(false)
    expect(branchExists(repo, 'worktree-bloq-muerto')).toBe(true)
  })

  it('con cambios sin force se niega sin desbloquear; con force se desbloquea y se borra', async () => {
    const wt = addWorktree(repo, 'bloq-sucio')
    git(repo, 'worktree', 'lock', '--reason', 'claude session bloq-sucio (pid 999999)', wt.path)
    await fs.writeFile(join(wt.path, 'n.txt'), 'n', 'utf8')
    await expect(removeWorktree(repo, wt, false)).rejects.toThrow('sin commitear')
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain('locked claude session bloq-sucio')
    await removeWorktree(repo, wt, true)
    expect(await exists(wt.path)).toBe(false)
  })

  it('bloqueo de una sesión de Claude viva: se niega aunque sea con force', async () => {
    const wt = addWorktree(repo, 'bloq-vivo')
    git(repo, 'worktree', 'lock', '--reason', `claude session bloq-vivo (pid ${process.pid})`, wt.path)
    await expect(removeWorktree(repo, wt, true)).rejects.toThrow(
      `Una sesión de Claude (PID ${process.pid}) está usando este worktree.`
    )
    expect(await exists(wt.path)).toBe(true)
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain('locked claude session bloq-vivo')
  })

  it('bloqueo a mano: se niega con el motivo, aunque sea con force', async () => {
    const wt = addWorktree(repo, 'bloq-mio')
    git(repo, 'worktree', 'lock', '--reason', 'mío', wt.path)
    await expect(removeWorktree(repo, wt, true)).rejects.toThrow(
      'El worktree está bloqueado a mano: mío. Desbloquéalo con git si quieres borrarlo.'
    )
    expect(await exists(wt.path)).toBe(true)
  })

  it('claudeLockPid solo reconoce el formato de Claude Code', () => {
    expect(claudeLockPid('claude session agente-2-2 (pid 27944)')).toBe(27944)
    expect(claudeLockPid('mío')).toBeNull()
    expect(claudeLockPid('')).toBeNull()
  })
})

describe('worktree: archivos ignorados, comprobación y HEAD desacoplado', () => {
  async function ignoreInRepo(): Promise<void> {
    // `info/exclude` es común a todos los worktrees del repo.
    const exclude = join(repo, '.git', 'info', 'exclude')
    await fs.mkdir(join(exclude, '..'), { recursive: true })
    await fs.writeFile(exclude, '.env\n*.log\nnode_modules/\ndist/\n', 'utf8')
  }

  it('ignorados que importan bloquean sin force (sin node_modules ni dist); con force se borra', async () => {
    await ignoreInRepo()
    const wt = addWorktree(repo, 'ignorados')
    await fs.writeFile(join(wt.path, '.env'), 'SECRET=1', 'utf8')
    await fs.writeFile(join(wt.path, 'debug.log'), 'x', 'utf8')
    await fs.mkdir(join(wt.path, 'node_modules', 'p'), { recursive: true })
    await fs.writeFile(join(wt.path, 'node_modules', 'p', 'index.js'), 'x', 'utf8')
    await fs.mkdir(join(wt.path, 'pkg', 'dist'), { recursive: true })
    await fs.writeFile(join(wt.path, 'pkg', 'dist', 'a.js'), 'x', 'utf8')
    // Un .env dentro de una carpeta sin nada más que lo ignorado: se lista él, no la carpeta.
    await fs.writeFile(join(wt.path, 'pkg', '.env'), 'SECRET=2', 'utf8')
    const status = await getWorktreeStatus(repo, wt)
    expect(status).toMatchObject({ checked: true, uncommitted: [], ignored: ['.env', 'debug.log', 'pkg/.env'] })
    await expect(removeWorktree(repo, wt, false)).rejects.toThrow(
      '3 archivos ignorados por git que también se borrarían: .env, debug.log, pkg/.env'
    )
    expect(await exists(join(wt.path, '.env'))).toBe(true)
    await removeWorktree(repo, wt, true)
    expect(await exists(wt.path)).toBe(false)
  })

  it('solo carpetas que se regeneran: se borra sin force', async () => {
    await ignoreInRepo()
    const wt = addWorktree(repo, 'regenerable')
    await fs.mkdir(join(wt.path, 'node_modules'), { recursive: true })
    await fs.writeFile(join(wt.path, 'node_modules', 'x.js'), 'x', 'utf8')
    expect((await getWorktreeStatus(repo, wt)).ignored).toEqual([])
    await removeWorktree(repo, wt, false)
    expect(await exists(wt.path)).toBe(false)
  })

  it('una carpeta que no es un checkout: checked false', async () => {
    const path = join(repo, '.claude', 'worktrees', 'no-checkout')
    await fs.mkdir(path, { recursive: true })
    expect(await getWorktreeStatus(repo, { slug: 'no-checkout', path, baseRef: null })).toMatchObject({
      exists: true,
      checked: false
    })
  })

  it('removalBlocker: sin comprobar, o HEAD desacoplado sin saber los commits, bloquea', () => {
    const base = { hasRemotes: true, rootBranch: null }
    const status = { ...NO_WORKTREE_STATUS, exists: true, path: '/w', branch: 'worktree-x', unpushed: 0 }
    expect(removalBlocker({ ...base, status })).toBeNull()
    expect(removalBlocker({ ...base, status: { ...status, checked: false } })).toContain('No se pudo comprobar')
    expect(removalBlocker({ ...base, status: { ...status, branch: 'HEAD', unpushed: null } })).toContain(
      'HEAD desacoplado'
    )
    // En una rama, no saber los commits no bloquea: la rama los conserva.
    expect(removalBlocker({ ...base, status: { ...status, unpushed: null } })).toBeNull()
  })

  it('parseStatusLines: separa ignorados, desentrecomilla y quita lo regenerable', () => {
    const out = ' M a.txt\n?? b.txt\n!! .env\n!! "se\\303\\261al.key"\n!! node_modules/\n!! app/.next/\n'
    expect(parseStatusLines(out)).toEqual({ uncommitted: [' M a.txt', '?? b.txt'], ignored: ['.env', 'señal.key'] })
  })
})

describe('removeWorktree: worktrees de Grok (HEAD desacoplado y fuera del repo)', () => {
  /** Como `grok -w`: `git worktree add --detach` en `<GROK_HOME>/worktrees/<clave>/<nombre>`. */
  function addGrokWorktree(base: string, home: string, slug: string): AgentWorktree {
    const dir = join(home, 'worktrees', 'clave', slug)
    git(base, 'worktree', 'add', '-q', '--detach', dir)
    return { slug, path: dir, baseRef: null }
  }

  it('dentro de la carpeta dada se borra; sin ella, se niega', async () => {
    const home = join(root, 'grok-home')
    // La rama de la que sale tiene un commit sin subir (va al final: los tests de arriba no lo ven).
    git(withRemote, 'commit', '-q', '--allow-empty', '-m', 'local')
    const wt = addGrokWorktree(withRemote, home, 'limpio')
    await expect(removeWorktree(withRemote, wt, true)).rejects.toThrow('Solo se borran worktrees')
    // Recién creado desde una rama con commits sin subir: no se pierde nada (no cuenta como bloqueo).
    expect((await getWorktreeStatus(withRemote, wt)).unpushed).toBe(0)
    await removeWorktree(withRemote, wt, false, undefined, undefined, join(home, 'worktrees'))
    expect(await exists(wt.path)).toBe(false)
    // Otra cuenta (otra carpeta) no vale.
    const again = addGrokWorktree(withRemote, home, 'otra')
    await expect(
      removeWorktree(withRemote, again, true, undefined, undefined, join(root, 'otra-home', 'worktrees'))
    ).rejects.toThrow('carpeta de worktrees de la cuenta')
    expect(await exists(again.path)).toBe(true)
  })

  it('un commit que solo está en el HEAD desacoplado bloquea; si una rama lo tiene, ya no', async () => {
    const home = join(root, 'grok-home-2')
    const wt = addGrokWorktree(repo, home, 'suelto')
    await fs.writeFile(join(wt.path, 'g.txt'), 'g', 'utf8')
    git(wt.path, 'add', '.')
    git(wt.path, 'commit', '-q', '-m', 'g')
    const error = await removeWorktree(repo, wt, false, undefined, undefined, join(home, 'worktrees')).catch((e: Error) => e)
    expect((error as Error).message).toContain('1 commit que no está en ninguna rama')
    expect((error as Error).message).toContain('No está en ninguna rama (HEAD desacoplado)')
    expect(await exists(wt.path)).toBe(true)
    git(wt.path, 'branch', 'rescate')
    await removeWorktree(repo, wt, false, undefined, undefined, join(home, 'worktrees'))
    expect(await exists(wt.path)).toBe(false)
    expect(git(repo, 'log', '-1', '--format=%s', 'rescate')).toBe('g')
  })
})
