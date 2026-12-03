import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findRegisteredRepo, isScanLocation, scanRepos } from './scanRepos'

const SPACE_ID = '11111111-2222-4333-8444-555555555555'
let root = ''

async function mkRepo(dir: string, gitAsFile = false): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
  if (gitAsFile) await fs.writeFile(join(dir, '.git'), 'gitdir: ../x/.git/worktrees/y\n')
  else await fs.mkdir(join(dir, '.git'))
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'orquesta-scan-'))
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('scanRepos', () => {
  it('subcarpetas de primer nivel con .git (carpeta o archivo), ordenadas', async () => {
    await mkRepo(join(root, 'beta'))
    await mkRepo(join(root, 'Alfa'), true)
    await fs.mkdir(join(root, 'sin-git'))
    await mkRepo(join(root, 'sin-git', 'anidado')) // segundo nivel: no cuenta
    await fs.writeFile(join(root, 'archivo.txt'), 'x')

    const projects = await scanRepos({ id: SPACE_ID, path: root })
    expect(projects.map((p) => p.name)).toEqual(['Alfa', 'beta'])
    expect(projects.every((p) => !p.isSpaceRoot && p.spaceId === SPACE_ID)).toBe(true)
    expect(projects[0]?.path).toBe(join(root, 'Alfa'))
  })

  it('ignora ocultas, node_modules y .claude/worktrees', async () => {
    await mkRepo(join(root, '.oculto'))
    await mkRepo(join(root, 'node_modules'))
    await mkRepo(join(root, '.claude', 'worktrees', 'dos'))
    await mkRepo(join(root, 'real'))
    const projects = await scanRepos({ id: SPACE_ID, path: root })
    expect(projects.map((p) => p.name)).toEqual(['real'])
  })

  it('incluye la raíz si es repo', async () => {
    await mkRepo(root)
    await mkRepo(join(root, 'hijo'))
    const projects = await scanRepos({ id: SPACE_ID, path: root })
    expect(projects[0]).toMatchObject({ path: root, isSpaceRoot: true })
    expect(projects.map((p) => p.name).slice(1)).toEqual(['hijo'])
  })

  it('externos: al final, marcados, sin repetir y solo si siguen siendo repo', async () => {
    const space = join(root, 'space')
    await mkRepo(join(space, 'local'))
    await mkRepo(join(root, 'fuera', 'Zeta'))
    await mkRepo(join(root, 'fuera', 'alfa'))
    await mkRepo(join(space, 'sub', 'anidado'))
    await fs.mkdir(join(root, 'sin-git'))
    const projects = await scanRepos({
      id: SPACE_ID,
      path: space,
      extraProjects: [
        join(root, 'fuera', 'Zeta'),
        join(root, 'fuera', 'alfa'),
        join(root, 'fuera', 'alfa') + '/', // repetido
        join(space, 'local'), // ya lo encuentra el escaneo
        join(space, 'sub', 'anidado'),
        join(root, 'sin-git'),
        join(root, 'no-existe')
      ]
    })
    expect(projects.map((p) => [p.name, p.isExternal])).toEqual([
      ['local', false],
      ['alfa', true],
      ['anidado', true],
      ['Zeta', true]
    ])
    expect(projects[1]).toMatchObject({ path: join(root, 'fuera', 'alfa'), spaceId: SPACE_ID, isSpaceRoot: false })
  })

  it('carpeta inexistente: error en español', async () => {
    await expect(scanRepos({ id: SPACE_ID, path: join(root, 'no') })).rejects.toThrow(/No se puede leer/)
  })
})

describe('findRegisteredRepo', () => {
  it('solo acepta repos de un space registrado', async () => {
    await mkRepo(join(root, 'a'))
    await fs.mkdir(join(root, 'b'))
    await mkRepo(join(root, '.oculto'))
    const spaces = [{ id: SPACE_ID, path: root, name: 'x', addedAt: '' }]
    expect(await findRegisteredRepo(join(root, 'a'), spaces)).toBe(join(root, 'a'))
    expect(await findRegisteredRepo(join(root, 'a') + '/', spaces)).toBe(join(root, 'a'))
    expect(await findRegisteredRepo(join(root, 'b'), spaces)).toBeNull()
    expect(await findRegisteredRepo(join(root, '.oculto'), spaces)).toBeNull()
    expect(await findRegisteredRepo(join(root, 'a', '..', '..'), spaces)).toBeNull()
    expect(await findRegisteredRepo(root, spaces)).toBeNull()
    await mkRepo(root)
    expect(await findRegisteredRepo(root, spaces)).toBe(root)
  })

  it('externos: solo la ruta exacta guardada y si sigue siendo repo', async () => {
    const space = join(root, 'space')
    const ext = join(root, 'fuera', 'ext')
    await fs.mkdir(space)
    await mkRepo(ext)
    await mkRepo(join(ext, 'dentro'))
    await mkRepo(join(root, 'fuera', 'vecino'))
    const spaces = [{ id: SPACE_ID, path: space, name: 'x', addedAt: '', extraProjects: [ext] }]
    expect(await findRegisteredRepo(ext, spaces)).toBe(ext)
    expect(await findRegisteredRepo(ext + '/', spaces)).toBe(ext)
    expect(await findRegisteredRepo(join(ext, 'sub', '..'), spaces)).toBe(ext)
    // Ni subcarpetas, ni hermanas, ni la carpeta que lo contiene.
    expect(await findRegisteredRepo(join(ext, 'dentro'), spaces)).toBeNull()
    expect(await findRegisteredRepo(join(root, 'fuera', 'vecino'), spaces)).toBeNull()
    expect(await findRegisteredRepo(join(root, 'fuera'), spaces)).toBeNull()
    // Sin extraProjects (orquesta.json antiguo) no se acepta.
    expect(await findRegisteredRepo(ext, [{ id: SPACE_ID, path: space, name: 'x', addedAt: '' }])).toBeNull()
    // Si deja de ser repo, deja de valer.
    await fs.rm(join(ext, '.git'), { recursive: true })
    expect(await findRegisteredRepo(ext, spaces)).toBeNull()
  })
})

describe('isScanLocation', () => {
  it('raíz y primer nivel no ignorado', () => {
    expect(isScanLocation(root, root)).toBe(true)
    expect(isScanLocation(root, join(root, 'a'))).toBe(true)
    expect(isScanLocation(root, join(root, 'a') + '/')).toBe(true)
    expect(isScanLocation(root, join(root, 'a', 'b'))).toBe(false)
    expect(isScanLocation(root, join(root, '.oculto'))).toBe(false)
    expect(isScanLocation(root, join(root, 'node_modules'))).toBe(false)
    expect(isScanLocation(join(root, 'a'), root)).toBe(false)
  })
})
