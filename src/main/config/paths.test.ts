import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  configRelPath,
  joinInside,
  MISSING_ROOT_MESSAGE,
  OUTSIDE_ROOT_MESSAGE,
  repoConfigRoot,
  resolveConfigPath
} from './paths'

let tmp: string
let repo: string
let outside: string

/** Junction en Windows (sin permisos de administrador); enlace de carpeta en el resto. */
const linkDir = (target: string, link: string) =>
  fs.symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')

beforeEach(async () => {
  tmp = await fs.mkdtemp(join(tmpdir(), 'orq-paths-'))
  repo = join(tmp, 'repo')
  outside = join(tmp, 'outside')
  await fs.mkdir(repo)
  await fs.mkdir(outside)
})

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

describe('configRelPath', () => {
  it('traduce cada referencia a su ruta con /', () => {
    expect(configRelPath({ kind: 'claudeMd', file: '.claude/CLAUDE.md' })).toBe('.claude/CLAUDE.md')
    expect(configRelPath({ kind: 'settings', scope: 'local' })).toBe('.claude/settings.local.json')
    expect(configRelPath({ kind: 'agent', file: 'revisor' })).toBe('.claude/agents/revisor.md')
    expect(configRelPath({ kind: 'skill', dir: 'deploy' })).toBe('.claude/skills/deploy/SKILL.md')
    expect(configRelPath({ kind: 'mcp' })).toBe('.mcp.json')
  })

  it('rechaza nombres con .. o separadores aunque zod no los hubiera frenado', () => {
    expect(() => configRelPath({ kind: 'agent', file: '../evil' })).toThrow()
    expect(() => configRelPath({ kind: 'agent', file: '..' })).toThrow()
    expect(() => configRelPath({ kind: 'skill', dir: 'a/../../b' })).toThrow()
    expect(() => configRelPath({ kind: 'skill', dir: 'a\\b' })).toThrow()
  })
})

describe('joinInside', () => {
  it('no deja salir con .., rutas absolutas ni vacías', () => {
    expect(() => joinInside(repo, '../x')).toThrow(OUTSIDE_ROOT_MESSAGE)
    expect(() => joinInside(repo, '.claude/../../x')).toThrow(OUTSIDE_ROOT_MESSAGE)
    expect(() => joinInside(repo, 'C:\\Windows\\x')).toThrow(OUTSIDE_ROOT_MESSAGE)
    expect(() => joinInside(repo, '/etc/passwd')).toThrow(OUTSIDE_ROOT_MESSAGE)
    expect(() => joinInside(repo, '')).toThrow(OUTSIDE_ROOT_MESSAGE)
    expect(joinInside(repo, '.claude/settings.json')).toBe(join(repo, '.claude', 'settings.json'))
  })
})

describe('resolveConfigPath', () => {
  it('acepta archivos que aún no existen dentro del repo', async () => {
    const r = await resolveConfigPath(repo, { kind: 'agent', file: 'nuevo' })
    expect(r.abs).toBe(join(repo, '.claude', 'agents', 'nuevo.md'))
    expect(r.relPath).toBe('.claude/agents/nuevo.md')
  })

  it('rechaza .claude como junction o enlace a otra carpeta', async () => {
    await linkDir(outside, join(repo, '.claude'))
    await expect(resolveConfigPath(repo, { kind: 'settings', scope: 'shared' })).rejects.toThrow(OUTSIDE_ROOT_MESSAGE)
    await expect(resolveConfigPath(repo, { kind: 'agent', file: 'x' })).rejects.toThrow(OUTSIDE_ROOT_MESSAGE)
  })

  it('rechaza .claude/agents como junction aunque .claude sea real', async () => {
    await fs.mkdir(join(repo, '.claude'))
    await linkDir(outside, join(repo, '.claude', 'agents'))
    await expect(resolveConfigPath(repo, { kind: 'agent', file: 'x' })).rejects.toThrow(OUTSIDE_ROOT_MESSAGE)
    // El resto de .claude sigue valiendo.
    await expect(resolveConfigPath(repo, { kind: 'settings', scope: 'shared' })).resolves.toBeTruthy()
  })

  it('rechaza un enlace roto', async () => {
    await fs.mkdir(join(outside, 'gone'))
    await linkDir(join(outside, 'gone'), join(repo, '.claude'))
    await fs.rmdir(join(outside, 'gone'))
    await expect(resolveConfigPath(repo, { kind: 'settings', scope: 'shared' })).rejects.toThrow(OUTSIDE_ROOT_MESSAGE)
  })

  it('acepta un enlace que apunta dentro del propio repo', async () => {
    await fs.mkdir(join(repo, 'config'))
    await linkDir(join(repo, 'config'), join(repo, '.claude'))
    await expect(resolveConfigPath(repo, { kind: 'settings', scope: 'shared' })).resolves.toBeTruthy()
  })

  it('rechaza carpetas prohibidas (~/.claude) aunque estén dentro del repo', async () => {
    await fs.mkdir(join(repo, '.claude'))
    await expect(
      resolveConfigPath(repo, { kind: 'settings', scope: 'shared' }, [join(repo, '.claude')])
    ).rejects.toThrow(/configuración de usuario/)
  })
})

describe('raíces', () => {
  it('la de un repo lleva su nivel con la misma ruta', () => {
    expect(repoConfigRoot(repo)).toEqual({ dir: repo, level: { kind: 'repo', projectPath: repo } })
  })

  it('una raíz que no existe: error claro, sin crear nada', async () => {
    const gone = join(tmp, 'gone')
    await expect(resolveConfigPath(gone, { kind: 'claudeMd', file: 'CLAUDE.md' })).rejects.toThrow(MISSING_ROOT_MESSAGE)
    await expect(fs.stat(gone)).rejects.toThrow()
  })
})
