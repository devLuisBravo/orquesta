import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createProjectFolder, findParentRepo, gitInit, PendingInitStore } from './projects'
import { isGitRepo } from './scanRepos'

let root = ''

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'orquesta-projects-'))
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('createProjectFolder', () => {
  it('crea la carpeta dentro del space y hace git init', async () => {
    const path = await createProjectFolder(root, '  nuevo  ', (dir) => gitInit(dir))
    expect(path).toBe(join(root, 'nuevo'))
    expect(await isGitRepo(path)).toBe(true)
  })

  it('rechaza nombres no válidos sin crear nada', async () => {
    const init = async (): Promise<void> => undefined
    await expect(createProjectFolder(root, '../fuera', init)).rejects.toThrow(/barras/)
    await expect(createProjectFolder(root, '..', init)).rejects.toThrow(/punto/)
    await expect(createProjectFolder(root, 'CON', init)).rejects.toThrow(/reservado/)
    expect(await fs.readdir(root)).toEqual([])
  })

  it('no pisa una carpeta que ya existe', async () => {
    await fs.mkdir(join(root, 'existe'))
    let called = false
    const init = async (): Promise<void> => {
      called = true
    }
    await expect(createProjectFolder(root, 'existe', init)).rejects.toThrow(/Ya existe «existe»/)
    expect(called).toBe(false)
  })

  it('si git init falla, borra la carpeta que acaba de crear', async () => {
    await expect(
      createProjectFolder(root, 'roto', async () => {
        throw new Error('No se pudo ejecutar git init: x')
      })
    ).rejects.toThrow(/git init/)
    expect(await fs.readdir(root)).toEqual([])
  })

  it('space inexistente: error claro', async () => {
    await expect(createProjectFolder(join(root, 'no'), 'a', async () => undefined)).rejects.toThrow(
      /No existe la carpeta del space/
    )
  })
})

describe('findParentRepo', () => {
  it('encuentra el repo que contiene la carpeta', async () => {
    await fs.mkdir(join(root, 'repo', '.git'), { recursive: true })
    await fs.mkdir(join(root, 'repo', 'src', 'lib'), { recursive: true })
    expect(await findParentRepo(join(root, 'repo', 'src', 'lib'))).toBe(join(root, 'repo'))
    expect(await findParentRepo(join(root, 'repo'))).not.toBe(join(root, 'repo'))
  })
})

describe('PendingInitStore', () => {
  it('token de un solo uso, solo el último y con caducidad', () => {
    let now = 0
    const store = new PendingInitStore(() => now)
    const a = store.put({ spaceId: 's', path: '/a' })
    const b = store.put({ spaceId: 's', path: '/b' })
    expect(store.take(a)).toBeNull() // lo sustituyó el segundo
    expect(store.take(b)).toEqual({ spaceId: 's', path: '/b' })
    expect(store.take(b)).toBeNull() // un solo uso

    const c = store.put({ spaceId: 's', path: '/c' })
    now = 11 * 60 * 1000
    expect(store.take(c)).toBeNull()
  })
})
