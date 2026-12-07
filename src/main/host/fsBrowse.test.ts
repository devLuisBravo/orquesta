import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, promises as fs, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FOLDER_HANDLE_PATTERN } from '@shared/types'
import type { FolderListing } from '@shared/types'
import {
  FOLDER_EXPIRED_MESSAGE,
  FOLDER_HANDLE_TTL_MS,
  FOLDER_LIST_MAX,
  FOLDER_NOT_ALLOWED_MESSAGE,
  FolderBrowser,
  isFolderExcluded
} from './fsBrowse'
import type { FolderRules } from './fsBrowse'

describe('isFolderExcluded', () => {
  const win: FolderRules = {
    platform: 'win32',
    homeDir: 'C:\\Users\\ana',
    excluded: ['C:\\Users\\ana\\AppData\\Roaming\\Orquesta', 'D:\\datos\\orquesta']
  }

  it('Windows: deja la carpeta personal, otras unidades y sus carpetas normales', () => {
    for (const ok of ['C:\\', 'C:\\Users\\ana', 'C:\\Users\\ana\\dev\\repo', 'D:\\repos', 'C:\\Users', 'D:\\datos']) {
      expect(isFolderExcluded(ok, win), ok).toBe(false)
    }
  })

  it('Windows: fuera ocultas, AppData (en cualquier perfil), las del sistema, las de `$` y las excluidas', () => {
    for (const bad of [
      'C:\\Users\\ana\\.claude',
      'C:\\Users\\ana\\.ssh\\keys',
      'C:\\Users\\ana\\AppData',
      'c:\\users\\ana\\appdata\\local\\x',
      'C:\\Users\\otro\\AppData\\Roaming',
      'C:\\Users\\ana\\Application Data',
      'C:\\Windows',
      'C:\\Windows\\System32',
      'c:\\program files\\Git',
      'C:\\Program Files (x86)',
      'C:\\ProgramData\\x',
      'C:\\$Recycle.Bin',
      'D:\\System Volume Information',
      'D:\\datos\\orquesta',
      'd:\\DATOS\\Orquesta\\accounts\\1'
    ]) {
      expect(isFolderExcluded(bad, win), bad).toBe(true)
    }
  })

  it('Linux: carpeta personal, /srv, /opt, /mnt y /var/www sí; sistema, /var y ocultas no', () => {
    const linux: FolderRules = { platform: 'linux', homeDir: '/home/ana', excluded: ['/home/ana/.config/Orquesta'] }
    for (const ok of ['/', '/home', '/home/ana', '/home/ana/dev', '/srv/repos', '/opt/app', '/mnt/disco', '/var/www/web']) {
      expect(isFolderExcluded(ok, linux), ok).toBe(false)
    }
    for (const bad of ['/etc', '/proc/1', '/usr/lib', '/var', '/var/lib/docker', '/root', '/tmp/x', '/home/ana/.ssh', '/boot']) {
      expect(isFolderExcluded(bad, linux), bad).toBe(true)
    }
  })

  it('Linux como root: su carpeta personal (/root) sí vale, lo oculto de dentro no', () => {
    const root: FolderRules = { platform: 'linux', homeDir: '/root', excluded: [] }
    expect(isFolderExcluded('/root', root)).toBe(false)
    expect(isFolderExcluded('/root/proyectos', root)).toBe(false)
    expect(isFolderExcluded('/root/.claude', root)).toBe(true)
  })

  it('macOS: fuera ~/Library y las del sistema; /Volumes sí', () => {
    const mac: FolderRules = { platform: 'darwin', homeDir: '/Users/ana', excluded: [] }
    expect(isFolderExcluded('/Users/ana/Code', mac)).toBe(false)
    expect(isFolderExcluded('/Volumes/Disco', mac)).toBe(false)
    expect(isFolderExcluded('/Users/ana/Library', mac)).toBe(true)
    expect(isFolderExcluded('/Users/ana/library/Keychains', mac)).toBe(true)
    expect(isFolderExcluded('/System/Library', mac)).toBe(true)
    expect(isFolderExcluded('/private/var', mac)).toBe(true)
  })
})

describe('FolderBrowser', () => {
  let base: string
  let home: string
  let data: string
  let now: number

  beforeEach(() => {
    base = realpathSync.native(mkdtempSync(join(tmpdir(), 'orquesta-fsbrowse-')))
    home = join(base, 'home')
    data = join(home, 'orquesta-data')
    mkdirSync(join(home, 'dev', 'repo', '.git'), { recursive: true })
    mkdirSync(join(home, 'dev', 'notas'), { recursive: true })
    mkdirSync(join(home, '.ssh'), { recursive: true })
    mkdirSync(join(home, '.claude'), { recursive: true })
    mkdirSync(join(data, 'accounts'), { recursive: true })
    writeFileSync(join(home, 'leeme.txt'), 'no es una carpeta')
    now = 1_000_000
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  function browser(): FolderBrowser {
    return new FolderBrowser({
      homeDir: home,
      excluded: () => [data],
      now: () => now,
      listDrives: async () => []
    })
  }

  async function open(b: FolderBrowser, listing: FolderListing, name: string): Promise<FolderListing> {
    const entry = listing.entries.find((e) => e.name === name)
    if (!entry) throw new Error(`No está «${name}» en ${listing.entries.map((e) => e.name).join(', ')}`)
    return b.browse(entry.handle)
  }

  async function homeListing(b: FolderBrowser): Promise<FolderListing> {
    const roots = await b.browse(null)
    const entry = roots.entries.find((e) => e.kind === 'home')
    if (!entry) throw new Error('Sin carpeta personal')
    return b.browse(entry.handle)
  }

  it('las raíces: la carpeta personal (con su ruta) y las unidades, cada una con un handle opaco', async () => {
    const b = new FolderBrowser({
      platform: 'win32',
      homeDir: home,
      excluded: () => [],
      listDrives: async () => ['C:\\', 'D:\\']
    })
    const roots = await b.browse(null)
    expect(roots.current).toBeNull()
    expect(roots.parent).toBeNull()
    expect(roots.entries.map((e) => [e.kind, e.path])).toEqual([
      ['home', home],
      ['drive', 'C:\\'],
      ['drive', 'D:\\']
    ])
    for (const entry of roots.entries) expect(entry.handle).toMatch(FOLDER_HANDLE_PATTERN)
    expect(new Set(roots.entries.map((e) => e.handle)).size).toBe(3)
  })

  it('solo subcarpetas, por nombre, sin ocultas ni la carpeta de datos; marca los repos', async () => {
    const b = browser()
    const listing = await homeListing(b)
    expect(listing.current).toMatchObject({ name: 'home', path: home, isRepo: false })
    expect(listing.entries.map((e) => e.name)).toEqual(['dev'])
    const dev = await open(b, listing, 'dev')
    expect(dev.entries.map((e) => [e.name, e.isRepo])).toEqual([
      ['notas', false],
      ['repo', true]
    ])
    expect(dev.entries.every((e) => e.name !== '..' && e.name !== '.')).toBe(true)
    // Subir: el handle de la carpeta de arriba lleva a la personal.
    expect(dev.parent).not.toBeNull()
    expect(await b.resolve(dev.parent as string)).toBe(home)
  })

  // En la CI de GitHub la carpeta temporal llega con el nombre corto 8.3 (`C:\Users\RUNNER~1\…`) y `fs.realpath`
  // devuelve el largo: la carpeta personal tiene que seguir reconociéndose (si no, todo cae dentro de `AppData`).
  it.runIf(process.platform === 'win32')('Windows: la carpeta personal y las excluidas valen con su nombre corto 8.3', async () => {
    const long = join(base, 'carpeta personal larga')
    mkdirSync(join(long, 'proyectos'), { recursive: true })
    mkdirSync(join(long, 'datos-orquesta'), { recursive: true })
    // Literal (`windowsVerbatimArguments`): si no, Node escapa las comillas y cmd no entiende la ruta.
    const short = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${long}") do @echo %~sI`], {
      encoding: 'utf8',
      windowsVerbatimArguments: true
    }).stdout.trim()
    // Sin nombres 8.3 en ese disco no hay nada que probar.
    if (short.toLowerCase() === long.toLowerCase() || !short.includes('~')) return
    const b = new FolderBrowser({
      homeDir: short,
      excluded: () => [join(short, 'datos-orquesta')],
      now: () => now,
      listDrives: async () => []
    })
    const roots = await b.browse(null)
    const homeEntry = roots.entries.find((e) => e.kind === 'home')
    expect(homeEntry?.path).toBe(long)
    const listing = await b.browse(homeEntry?.handle as string)
    expect(listing.entries.map((e) => e.name)).toEqual(['proyectos'])
  })

  it('un handle resuelve a su ruta real y caduca a los 10 min sin usarse', async () => {
    const b = browser()
    const dev = await open(b, await homeListing(b), 'dev')
    const repo = dev.entries.find((e) => e.name === 'repo')?.handle as string
    expect(await b.resolve(repo)).toBe(join(home, 'dev', 'repo'))
    // Usarlo alarga la caducidad.
    now += FOLDER_HANDLE_TTL_MS - 1
    expect(await b.resolve(repo)).toBe(join(home, 'dev', 'repo'))
    now += FOLDER_HANDLE_TTL_MS
    await expect(b.resolve(repo)).rejects.toThrow(FOLDER_EXPIRED_MESSAGE)
    await expect(b.browse(repo)).rejects.toThrow(FOLDER_EXPIRED_MESSAGE)
  })

  it('no vale un handle inventado, ni uno de otro arranque, ni una ruta en claro', async () => {
    const b = browser()
    const listing = await homeListing(b)
    const otro = browser()
    await expect(otro.resolve(listing.entries[0].handle)).rejects.toThrow(FOLDER_EXPIRED_MESSAGE)
    for (const fake of ['A'.repeat(22), home, join(home, 'dev'), '..', '../..', 'C:\\', '/', '']) {
      await expect(b.resolve(fake), fake).rejects.toThrow(FOLDER_EXPIRED_MESSAGE)
      await expect(b.browse(fake), fake).rejects.toThrow(FOLDER_EXPIRED_MESSAGE)
    }
  })

  it('los enlaces cuentan por su destino: a una carpeta permitida sí, a una oculta o excluida no', async () => {
    const type = process.platform === 'win32' ? 'junction' : 'dir'
    symlinkSync(join(home, 'dev', 'notas'), join(home, 'atajo'), type)
    symlinkSync(join(home, '.ssh'), join(home, 'claves'), type)
    symlinkSync(join(data, 'accounts'), join(home, 'cuentas'), type)
    const b = browser()
    const listing = await homeListing(b)
    expect(listing.entries.map((e) => e.name)).toEqual(['atajo', 'dev'])
    const atajo = listing.entries.find((e) => e.name === 'atajo')?.handle as string
    // El handle guarda el destino real.
    expect(await b.resolve(atajo)).toBe(realpathSync(join(home, 'dev', 'notas')))
  })

  it('si una carpeta listada pasa a ser un enlace a otro sitio, su handle ya no vale', async () => {
    mkdirSync(join(home, 'cambia'))
    const b = browser()
    const listing = await homeListing(b)
    const handle = listing.entries.find((e) => e.name === 'cambia')?.handle as string
    await fs.rm(join(home, 'cambia'), { recursive: true })
    symlinkSync(join(home, '.ssh'), join(home, 'cambia'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(b.resolve(handle)).rejects.toThrow(FOLDER_NOT_ALLOWED_MESSAGE)
  })

  it('como mucho FOLDER_LIST_MAX carpetas por respuesta', async () => {
    const many = join(home, 'muchas')
    mkdirSync(many)
    for (let i = 0; i < FOLDER_LIST_MAX + 3; i++) mkdirSync(join(many, `c${i}`))
    const b = browser()
    const listing = await open(b, await homeListing(b), 'muchas')
    expect(listing.entries).toHaveLength(FOLDER_LIST_MAX)
    expect(listing.truncated).toBe(true)
    // Orden natural: c2 antes que c10.
    expect(listing.entries.slice(0, 3).map((e) => e.name)).toEqual(['c0', 'c1', 'c2'])
  })
})
