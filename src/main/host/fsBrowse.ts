// Explorador de carpetas de esta máquina para un visor de otra (que no puede abrir su diálogo nativo con discos
// ajenos): `fs:browse(handle | null)` da las raíces (carpeta personal y unidades) o las subcarpetas de un handle, y
// `spaces:add-from-handle` / `project:add-from-handle` reciben un handle, nunca una ruta.
//
// - Handle opaco: 16 bytes aleatorios en base64url (22 caracteres), guardado aquí con su ruta real y su caducidad
//   (10 min desde la última vez que se usó). Uno desconocido, caducado o de otro arranque del anfitrión no vale. Una
//   ruta en claro no tiene la forma de un handle: zod la rechaza antes de llegar aquí y `resolve` también.
// - Solo carpetas. Los enlaces (y las uniones de Windows) se siguen hasta su destino real, que tiene que ser una
//   carpeta permitida; el handle guarda ese destino. Nunca se compone una ruta con algo que llegue de fuera.
// - Fuera: carpetas ocultas (`.algo`, también `~/.claude`, `.ssh`, `.aws`…), las del sistema, `AppData` (y en macOS
//   `~/Library`), la carpeta de datos de Orquesta y la de cada cuenta de Claude (`excluded()`).
// - Como mucho `FOLDER_LIST_MAX` subcarpetas por carpeta (`truncated` avisa) y `FOLDER_HANDLES_MAX` handles vivos.
//
// - Las rutas de las reglas (carpeta personal y excluidas) se comparan por su ruta real con nombres largos, igual
//   que las que se listan: en Windows `fs.realpath` cambia un nombre corto 8.3 (`C:\Users\RUNNER~1`) por el largo, y
//   sin esto la carpeta personal dejaría de reconocerse y todo quedaría dentro de `AppData`.
//
// Sin Electron. La plataforma se inyecta para probar las reglas de los dos sistemas desde cualquiera.

import { randomBytes } from 'node:crypto'
import { promises as fs, realpathSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import path from 'node:path'
import { FOLDER_HANDLE_PATTERN } from '@shared/types'
import type { FolderEntry, FolderListing } from '@shared/types'

export const FOLDER_HANDLE_TTL_MS = 10 * 60 * 1000
export const FOLDER_LIST_MAX = 500
export const FOLDER_HANDLES_MAX = 20_000
/** Lo que se espera a cada unidad de Windows al listar las raíces (una de red caída no puede colgar el diálogo). */
const DRIVE_PROBE_MS = 1500

export const FOLDER_EXPIRED_MESSAGE = 'Esa carpeta ha caducado. Vuelve a abrir el explorador de carpetas.'
export const FOLDER_NOT_ALLOWED_MESSAGE = 'Esa carpeta no se puede usar desde otra máquina.'
export const FOLDER_GONE_MESSAGE = 'Esa carpeta ya no existe.'
export const FOLDER_DENIED_MESSAGE = 'No hay permiso para ver esa carpeta.'

/** Carpetas del sistema justo debajo de la raíz de una unidad (Windows, en minúsculas). */
const WINDOWS_ROOT_EXCLUDED = new Set([
  'windows',
  'windows.old',
  'program files',
  'program files (x86)',
  'programdata',
  'system volume information',
  'recovery',
  'perflogs',
  'config.msi',
  'documents and settings',
  'msocache',
  'boot',
  'onedrivetemp'
])

/** En cualquier sitio (Windows, en minúsculas): perfiles de aplicaciones y credenciales. */
const WINDOWS_ANYWHERE_EXCLUDED = new Set(['appdata', 'application data', 'local settings'])

/** Carpetas del sistema justo debajo de `/` (Linux y macOS). `/var` solo deja pasar `/var/www`. */
const POSIX_ROOT_EXCLUDED = new Set([
  'proc',
  'sys',
  'dev',
  'boot',
  'efi',
  'etc',
  'bin',
  'sbin',
  'lib',
  'lib32',
  'lib64',
  'libx32',
  'usr',
  'run',
  'snap',
  'lost+found',
  'root',
  'tmp',
  'private',
  'cores',
  'System',
  'Library',
  'Applications',
  'bin.usr-is-merged',
  'sbin.usr-is-merged',
  'lib.usr-is-merged'
])

/** Justo debajo de la carpeta personal de macOS: preferencias, llaveros y datos de aplicaciones. */
const DARWIN_HOME_EXCLUDED = new Set(['library'])

export interface FolderRules {
  platform: NodeJS.Platform
  homeDir: string
  /** Carpetas que nunca se ven ni se eligen (ni nada dentro): datos de Orquesta y carpetas de las cuentas. */
  excluded: readonly string[]
}

function pathApi(platform: NodeJS.Platform): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix
}

/** Ruta absoluta normalizada, sin separador final y (en Windows y macOS) en minúsculas, para comparar. */
function comparable(target: string, platform: NodeJS.Platform): string {
  const p = pathApi(platform)
  const resolved = p.resolve(target)
  const root = p.parse(resolved).root
  const trimmed = resolved.length > root.length ? resolved.replace(/[\\/]+$/, '') : resolved
  return platform === 'linux' ? trimmed : trimmed.toLowerCase()
}

/** ¿`target` es `base` o está dentro? */
function isInside(target: string, base: string, platform: NodeJS.Platform): boolean {
  const t = comparable(target, platform)
  const b = comparable(base, platform)
  if (t === b) return true
  const sep = platform === 'win32' ? '\\' : '/'
  return t.startsWith(b.endsWith(sep) ? b : b + sep)
}

/** Partes de una ruta absoluta debajo de su raíz (`C:\a\b` → `['a', 'b']`). */
function components(target: string, platform: NodeJS.Platform): string[] {
  const p = pathApi(platform)
  const resolved = p.resolve(target)
  return resolved
    .slice(p.parse(resolved).root.length)
    .split(/[\\/]+/)
    .filter(Boolean)
}

/**
 * ¿Esa carpeta (o alguna de las que la contienen) queda fuera del explorador? Ocultas, del sistema, `AppData`,
 * `~/Library` en macOS y lo de `excluded`. Dentro de la carpeta personal solo cuenta lo que hay por debajo de ella
 * (la carpeta personal se da por buena aunque esté en `/root`); fuera, la ruta entera.
 */
export function isFolderExcluded(target: string, rules: FolderRules): boolean {
  const { platform } = rules
  if (rules.excluded.some((ex) => isInside(target, ex, platform))) return true
  const windows = platform === 'win32'
  const insideHome = rules.homeDir !== '' && isInside(target, rules.homeDir, platform)
  const all = components(target, platform)
  const parts = insideHome ? all.slice(components(rules.homeDir, platform).length) : all
  for (const part of parts) {
    if (part.startsWith('.')) return true
    if (windows && (part.startsWith('$') || WINDOWS_ANYWHERE_EXCLUDED.has(part.toLowerCase()))) return true
  }
  if (insideHome) return platform === 'darwin' && parts.length > 0 && DARWIN_HOME_EXCLUDED.has(parts[0].toLowerCase())
  const first = parts[0]
  if (first === undefined) return false
  if (windows) return WINDOWS_ROOT_EXCLUDED.has(first.toLowerCase())
  if (first === 'var') return parts[1] !== 'www'
  return POSIX_ROOT_EXCLUDED.has(first)
}

interface HandleEntry {
  path: string
  expiresAt: number
}

export interface FolderBrowserDeps {
  platform?: NodeJS.Platform
  homeDir: string
  /** Se lee en cada llamada: las cuentas cambian. */
  excluded(): readonly string[]
  now?: () => number
  /** Unidades de Windows que hay (`C:\`, `D:\`…). Por defecto se prueban de la A a la Z. */
  listDrives?(): Promise<string[]>
}

/**
 * Ruta real con nombres largos de una carpeta de las reglas (`realpath` nativo, como `fs.promises.realpath`); si no
 * existe o no se puede leer, tal cual.
 */
function canonicalPath(target: string): string {
  if (target === '') return target
  try {
    return realpathSync.native(target)
  } catch {
    return target
  }
}

/** Por qué no se pudo leer una carpeta, en español. */
function readError(error: unknown): Error {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return new Error(FOLDER_GONE_MESSAGE)
  if (code === 'EACCES' || code === 'EPERM') return new Error(FOLDER_DENIED_MESSAGE)
  return new Error('No se pudo leer esa carpeta.')
}

async function isDirectory(target: string): Promise<boolean> {
  return fs
    .stat(target)
    .then((s) => s.isDirectory())
    .catch(() => false)
}

async function isRepo(dir: string): Promise<boolean> {
  return fs
    .stat(path.join(dir, '.git'))
    .then(() => true)
    .catch(() => false)
}

/** Las unidades de Windows que responden (cada una con su tope de tiempo). */
async function probeDrives(): Promise<string[]> {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
  const found = await Promise.all(
    letters.map(async (letter) => {
      const root = `${letter}:\\`
      let timer: NodeJS.Timeout | null = null
      const timeout = new Promise<boolean>((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout(false), DRIVE_PROBE_MS)
      })
      const ok = await Promise.race([isDirectory(root), timeout])
      if (timer) clearTimeout(timer)
      return ok ? root : null
    })
  )
  return found.filter((d): d is string => d !== null)
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
}

export class FolderBrowser {
  private readonly handles = new Map<string, HandleEntry>()
  private readonly platform: NodeJS.Platform
  private readonly now: () => number

  constructor(private readonly deps: FolderBrowserDeps) {
    this.platform = deps.platform ?? process.platform
    this.now = deps.now ?? Date.now
  }

  private rules(): FolderRules {
    return {
      platform: this.platform,
      homeDir: canonicalPath(this.deps.homeDir),
      excluded: this.deps.excluded().map(canonicalPath)
    }
  }

  /** Las raíces (null) o las subcarpetas de un handle. */
  async browse(handle: string | null): Promise<FolderListing> {
    if (handle === null) return this.roots()
    const dir = await this.resolve(handle)
    const p = pathApi(this.platform)
    const rules = this.rules()

    let dirents: Dirent[]
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true })
    } catch (error) {
      throw readError(error)
    }

    const candidates: { name: string; path: string }[] = []
    for (const dirent of dirents) {
      const child = p.join(dir, dirent.name)
      if (isFolderExcluded(child, rules)) continue
      if (dirent.isDirectory() || dirent.isSymbolicLink()) candidates.push({ name: dirent.name, path: child })
    }
    candidates.sort(byName)

    const entries: FolderEntry[] = []
    let truncated = false
    for (const candidate of candidates) {
      if (entries.length >= FOLDER_LIST_MAX) {
        truncated = true
        break
      }
      // Un enlace cuenta por su destino real: tiene que ser una carpeta permitida.
      const real = await this.realFolder(candidate.path, rules)
      if (real === null) continue
      entries.push({ handle: this.mint(real), name: candidate.name, kind: 'folder', isRepo: await isRepo(real) })
    }

    const parentPath = p.dirname(dir)
    const parent = parentPath !== dir && !isFolderExcluded(parentPath, rules) ? this.mint(parentPath) : null
    return {
      current: { handle, name: p.basename(dir) || dir, path: dir, isRepo: await isRepo(dir) },
      parent,
      entries,
      truncated
    }
  }

  /**
   * La ruta real de un handle, comprobada otra vez: que exista, sea una carpeta y siga permitida (un enlace se pudo
   * cambiar después de listarlo). Lanza con el mensaje para la interfaz. Usarlo también alarga su caducidad.
   */
  async resolve(handle: string): Promise<string> {
    if (typeof handle !== 'string' || !FOLDER_HANDLE_PATTERN.test(handle)) throw new Error(FOLDER_EXPIRED_MESSAGE)
    const entry = this.handles.get(handle)
    if (!entry) throw new Error(FOLDER_EXPIRED_MESSAGE)
    const now = this.now()
    if (now >= entry.expiresAt) {
      this.handles.delete(handle)
      throw new Error(FOLDER_EXPIRED_MESSAGE)
    }
    const rules = this.rules()
    if (isFolderExcluded(entry.path, rules)) throw new Error(FOLDER_NOT_ALLOWED_MESSAGE)
    let real: string
    try {
      real = await fs.realpath(entry.path)
    } catch (error) {
      throw readError(error)
    }
    if (comparable(real, this.platform) !== comparable(entry.path, this.platform)) {
      throw new Error(FOLDER_NOT_ALLOWED_MESSAGE)
    }
    if (!(await isDirectory(real))) throw new Error(FOLDER_GONE_MESSAGE)
    entry.expiresAt = now + FOLDER_HANDLE_TTL_MS
    return entry.path
  }

  /** Handles vivos (para las pruebas). */
  get size(): number {
    return this.handles.size
  }

  private async roots(): Promise<FolderListing> {
    const rules = this.rules()
    const p = pathApi(this.platform)
    const entries: FolderEntry[] = []
    // La de las reglas: con nombres largos, como la que devuelve `realpath`.
    const home = rules.homeDir
    if (home && !isFolderExcluded(home, rules) && (await isDirectory(home))) {
      const real = await this.realFolder(home, rules)
      if (real !== null) {
        entries.push({ handle: this.mint(real), name: p.basename(real) || real, kind: 'home', isRepo: false, path: real })
      }
    }
    const drives =
      this.platform === 'win32' ? await (this.deps.listDrives ?? probeDrives)() : ['/']
    for (const drive of drives) {
      if (isFolderExcluded(drive, rules)) continue
      entries.push({ handle: this.mint(drive), name: drive, kind: 'drive', isRepo: false, path: drive })
    }
    return { current: null, parent: null, entries, truncated: false }
  }

  /** La ruta real de una carpeta si es una carpeta permitida; si no, null. */
  private async realFolder(target: string, rules: FolderRules): Promise<string | null> {
    const real = await fs.realpath(target).catch(() => null)
    if (real === null || isFolderExcluded(real, rules)) return null
    return (await isDirectory(real)) ? real : null
  }

  private mint(target: string): string {
    const now = this.now()
    if (this.handles.size >= FOLDER_HANDLES_MAX) {
      for (const [key, entry] of this.handles) if (now >= entry.expiresAt) this.handles.delete(key)
    }
    // Siguen llenos: fuera los más antiguos (el orden del Map es el de creación).
    while (this.handles.size >= FOLDER_HANDLES_MAX) {
      const oldest = this.handles.keys().next().value
      if (oldest === undefined) break
      this.handles.delete(oldest)
    }
    const handle = randomBytes(16).toString('base64url')
    this.handles.set(handle, { path: target, expiresAt: now + FOLDER_HANDLE_TTL_MS })
    return handle
  }
}
