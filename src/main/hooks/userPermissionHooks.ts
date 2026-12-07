// ¿Tiene el usuario hooks `PermissionRequest` propios que afectan a un agente? Claude Code espera a todos los
// hooks del evento, así que retener el nuestro retrasaría los suyos (p. ej. uno que autoaprueba): entonces
// Orquesta no retiene y responde 204 al momento. Solo lectura, JSONC tolerante y sin caché (se lee al llegar
// cada petición: son archivos pequeños y el usuario puede cambiarlos con la app abierta).
//
// Fuentes de hooks que se miran (https://code.claude.com/docs/en/hooks, /settings, /managed-settings y
// /plugins/loading):
//  - settings del usuario (`<configDir>/settings.json`) y del proyecto (`.claude/settings.json` y
//    `.claude/settings.local.json`);
//  - settings gestionados: `managed-settings.json` y `managed-settings.d/*.json` del directorio del sistema;
//  - plugins habilitados: `hooks/hooks.json` de su carpeta instalada y la clave `hooks` de `.claude-plugin/plugin.json`.
// No se mira el registro de Windows (HKLM/HKCU) ni la política de macOS (plist) ni los settings que llegan del
// servidor: si traen hooks `PermissionRequest`, Claude Code seguirá esperando a Orquesta y decidirá el diálogo.

import { promises as fs } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { parse } from 'jsonc-parser'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** De dónde sacar los hooks: la carpeta de configuración de la cuenta y las carpetas del proyecto del agente. */
export interface PermissionHookSources {
  configDir: string | null
  repoDirs: readonly string[]
}

export function permissionHookSources(configDir: string | null, repoDirs: readonly string[]): PermissionHookSources {
  return { configDir, repoDirs }
}

/**
 * Settings que pueden traer hooks para el agente: el del usuario (`settings.json` de la carpeta de configuración
 * de su cuenta) y los del proyecto (`.claude/settings.json` y `.claude/settings.local.json`) de cada carpeta
 * (el worktree, si lo tiene, y la raíz del repo).
 */
export function permissionHookFiles(configDir: string | null, repoDirs: readonly string[]): string[] {
  const files: string[] = []
  if (configDir) files.push(join(configDir, 'settings.json'))
  for (const dir of new Set(repoDirs.filter((d) => d.trim() !== ''))) {
    files.push(join(dir, '.claude', 'settings.json'), join(dir, '.claude', 'settings.local.json'))
  }
  return files
}

/**
 * Carpeta de los settings gestionados por la organización según el sistema. En Windows la documentación dice
 * `C:\Program Files\ClaudeCode`; se usa `ProgramFiles` si existe por si el disco del sistema no es C:.
 */
export function managedSettingsDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'win32') return join(env['ProgramFiles'] || 'C:\\Program Files', 'ClaudeCode')
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode'
  return '/etc/claude-code'
}

/**
 * ¿El `matcher` de un grupo de hooks se aplica a la herramienta? Vacío o `*`: a todas. Si no, expresión regular
 * sobre el nombre completo (`Edit|Write`, `mcp__.*`); si no compila, nombre exacto.
 */
export function matcherApplies(matcher: unknown, toolName: string): boolean {
  if (matcher === undefined || matcher === null) return true
  if (typeof matcher !== 'string') return false
  const m = matcher.trim()
  if (m === '' || m === '*') return true
  try {
    return new RegExp(`^(?:${m})$`).test(toolName)
  } catch {
    return m === toolName
  }
}

function parseJsonc(text: string): unknown {
  try {
    const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
    return parse(withoutBom, [], { allowTrailingComma: true, disallowComments: false })
  } catch {
    return undefined
  }
}

/** ¿Este mapa de eventos (`{ PermissionRequest: [...] }`) tiene algún grupo con hooks que se aplique a `toolName`? */
function eventMapHasPermissionHooks(events: unknown, toolName: string): boolean {
  if (!isRecord(events)) return false
  const groups = events['PermissionRequest']
  if (!Array.isArray(groups)) return false
  return groups.some(
    (g) => isRecord(g) && Array.isArray(g['hooks']) && g['hooks'].length > 0 && matcherApplies(g['matcher'], toolName)
  )
}

/**
 * ¿Hay en este settings (texto JSONC) algún hook `PermissionRequest` que se aplique a `toolName`? Vale también
 * para `hooks/hooks.json` de un plugin: lleva la misma envoltura `{ "hooks": { ... } }`.
 */
export function hasPermissionRequestHooks(text: string, toolName: string): boolean {
  const value = parseJsonc(text)
  return isRecord(value) && eventMapHasPermissionHooks(value['hooks'], toolName)
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
}

async function readJson(file: string): Promise<unknown> {
  const text = await readText(file)
  return text === null ? undefined : parseJsonc(text)
}

/** Nombres de las entradas de una carpeta (vacío si no existe). */
async function listDir(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir)
  } catch {
    return []
  }
}

/** Valores booleanos de `enabledPlugins` de un settings (lo que no es booleano se ignora). */
function enabledPluginsOf(value: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  if (!isRecord(value) || !isRecord(value['enabledPlugins'])) return out
  for (const [id, v] of Object.entries(value['enabledPlugins'])) {
    if (typeof v === 'boolean') out[id] = v
  }
  return out
}

// --- Settings gestionados ---

interface ManagedPolicy {
  /** Documentos JSON ya leídos (`managed-settings.json` y luego `managed-settings.d/*.json` por orden alfabético). */
  docs: unknown[]
  hooksOnly: boolean
}

async function readManaged(dir: string | null): Promise<ManagedPolicy> {
  const policy: ManagedPolicy = { docs: [], hooksOnly: false }
  if (!dir) return policy
  const names = (await listDir(join(dir, 'managed-settings.d')))
    .filter((n) => !n.startsWith('.') && n.toLowerCase().endsWith('.json'))
    .sort()
  const files = [join(dir, 'managed-settings.json'), ...names.map((n) => join(dir, 'managed-settings.d', n))]
  policy.docs = (await Promise.all(files.map(readJson))).filter((d) => d !== undefined)
  // Un bloqueo: basta con que algún documento lo active.
  policy.hooksOnly = policy.docs.some((d) => isRecord(d) && d['allowManagedHooksOnly'] === true)
  return policy
}

// --- Plugins ---

/** Tope de plugins que se miran por petición: son pocos, y así una carpeta enorme no frena el permiso. */
const MAX_PLUGINS = 60

/** Carpetas raíz de plugins: `<configDir>/plugins` y la de `CLAUDE_CODE_PLUGIN_CACHE_DIR` si Orquesta la tiene. */
function pluginRoots(configDir: string | null): string[] {
  const roots: string[] = []
  if (configDir) roots.push(join(configDir, 'plugins'))
  const fromEnv = process.env['CLAUDE_CODE_PLUGIN_CACHE_DIR']
  if (fromEnv && fromEnv.trim() !== '' && !roots.includes(fromEnv)) roots.push(fromEnv)
  return roots
}

/** Carpetas instaladas de cada plugin según `installed_plugins.json` (`plugins: { id: [{ installPath }] }`). */
async function installedPaths(roots: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  for (const root of roots) {
    const value = await readJson(join(root, 'installed_plugins.json'))
    if (!isRecord(value) || !isRecord(value['plugins'])) continue
    for (const [id, entries] of Object.entries(value['plugins'])) {
      if (!Array.isArray(entries)) continue
      for (const e of entries) {
        if (!isRecord(e) || typeof e['installPath'] !== 'string' || !isAbsolute(e['installPath'])) continue
        out.set(id, [...(out.get(id) ?? []), e['installPath']])
      }
    }
  }
  return out
}

/** Sin registro de instalación: `cache/<marketplace>/<plugin>/<versión>` de un id `plugin@marketplace`. */
async function cachedVersionDirs(roots: readonly string[], id: string): Promise<string[]> {
  const at = id.lastIndexOf('@')
  if (at <= 0 || at === id.length - 1) return []
  const name = id.slice(0, at)
  const marketplace = id.slice(at + 1)
  // Nada de separadores ni `..` en el id: solo se baja un nivel por debajo de `cache/`.
  if (/[\\/]|^\.\.?$/.test(name) || /[\\/]|^\.\.?$/.test(marketplace)) return []
  const dirs: string[] = []
  for (const root of roots) {
    const base = join(root, 'cache', marketplace, name)
    for (const v of await listDir(base)) {
      if (!v.startsWith('.')) dirs.push(join(base, v))
    }
  }
  return dirs
}

/** ¿`target` está dentro de `root` (o es `root`)? */
function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * ¿Los hooks de este plugin incluyen un `PermissionRequest` que se aplique a `toolName`? Mira `hooks/hooks.json`
 * y la clave `hooks` de `.claude-plugin/plugin.json`: una ruta `./x.json` (con la envoltura `hooks`), un objeto
 * en línea (mapa de eventos, sin envoltura) o una lista de ambos. Las rutas no pueden salir de la carpeta del plugin.
 */
async function pluginHasPermissionHooks(pluginDir: string, toolName: string): Promise<boolean> {
  const defaultFile = await readText(join(pluginDir, 'hooks', 'hooks.json'))
  if (defaultFile !== null && hasPermissionRequestHooks(defaultFile, toolName)) return true

  const manifest = await readJson(join(pluginDir, '.claude-plugin', 'plugin.json'))
  if (!isRecord(manifest) || manifest['hooks'] === undefined) return false
  const declared = Array.isArray(manifest['hooks']) ? manifest['hooks'].slice(0, 20) : [manifest['hooks']]
  for (const item of declared) {
    if (isRecord(item)) {
      if (eventMapHasPermissionHooks(item, toolName)) return true
    } else if (typeof item === 'string' && item.startsWith('./') && item.toLowerCase().endsWith('.json')) {
      const file = resolve(pluginDir, item)
      if (!isInside(pluginDir, file)) continue
      const text = await readText(file)
      if (text !== null && hasPermissionRequestHooks(text, toolName)) return true
    }
  }
  return false
}

/**
 * ¿Algún plugin habilitado trae hooks `PermissionRequest` para `toolName`? Habilitado: el valor de `enabledPlugins`
 * de la fuente de más prioridad que lo nombre (usuario < proyecto < local < gestionado); un plugin instalado que
 * ningún settings nombra cuenta como habilitado (es el valor por defecto). Con `onlyForced`, solo los que el
 * gestionado fuerza a `true` (con `allowManagedHooksOnly` son los únicos plugins cuyos hooks siguen activos).
 */
async function enabledPluginsHavePermissionHooks(
  configDir: string | null,
  enabled: Readonly<Record<string, boolean>>,
  forced: Readonly<Record<string, boolean>>,
  onlyForced: boolean,
  toolName: string
): Promise<boolean> {
  const roots = pluginRoots(configDir)
  if (roots.length === 0) return false
  const installed = await installedPaths(roots)

  const candidates: string[] = []
  for (const id of installed.keys()) {
    if (enabled[id] === false) continue
    if (onlyForced && forced[id] !== true) continue
    candidates.push(id)
  }
  // Habilitados explícitamente pero sin registro de instalación: se busca su carpeta en la caché.
  for (const [id, on] of Object.entries(enabled)) {
    if (on && !installed.has(id) && (!onlyForced || forced[id] === true)) candidates.push(id)
  }

  const dirs: string[] = []
  for (const id of candidates.slice(0, MAX_PLUGINS)) {
    dirs.push(...(installed.get(id) ?? (await cachedVersionDirs(roots, id))))
  }
  const results = await Promise.all(dirs.slice(0, MAX_PLUGINS * 3).map((d) => pluginHasPermissionHooks(d, toolName)))
  return results.some(Boolean)
}

// --- API ---

export interface PermissionHookOptions {
  /** Carpeta de los settings gestionados; `null` para no mirarla. Por defecto, la del sistema. Para tests. */
  managedDir?: string | null
}

/** ¿Alguno de estos settings tiene hooks `PermissionRequest` para `toolName`? Los que no existen no cuentan. */
async function filesHavePermissionHooks(files: readonly string[], toolName: string): Promise<boolean> {
  const texts = await Promise.all(files.map(readText))
  return texts.some((text) => text !== null && hasPermissionRequestHooks(text, toolName))
}

/**
 * ¿El usuario o su organización tienen hooks `PermissionRequest` que afectan a este agente?
 *
 * Con una lista de archivos mira solo esos settings. Con `PermissionHookSources` mira además los settings
 * gestionados y los plugins habilitados. Si el gestionado activa `allowManagedHooksOnly`, los hooks del usuario,
 * del proyecto y de los plugins no corren (salvo los de plugins que el gestionado fuerza), así que no cuentan.
 */
export async function userHasPermissionHooks(
  sources: readonly string[] | PermissionHookSources,
  toolName: string,
  options: PermissionHookOptions = {}
): Promise<boolean> {
  if (Array.isArray(sources)) return filesHavePermissionHooks(sources as readonly string[], toolName)
  const { configDir, repoDirs } = sources as PermissionHookSources

  const managed = await readManaged(options.managedDir === undefined ? managedSettingsDir() : options.managedDir)
  if (managed.docs.some((d) => isRecord(d) && eventMapHasPermissionHooks(d['hooks'], toolName))) return true

  // `enabledPlugins` de cada fuente, de menos a más prioridad; el gestionado manda sobre todas.
  const userFiles = configDir ? [join(configDir, 'settings.json')] : []
  const projectFiles: string[] = []
  const localFiles: string[] = []
  for (const dir of new Set(repoDirs.filter((d) => d.trim() !== ''))) {
    projectFiles.push(join(dir, '.claude', 'settings.json'))
    localFiles.push(join(dir, '.claude', 'settings.local.json'))
  }
  const allFiles = [...userFiles, ...projectFiles, ...localFiles]
  const texts = await Promise.all(allFiles.map(readText))

  const forced: Record<string, boolean> = {}
  for (const doc of managed.docs) Object.assign(forced, enabledPluginsOf(doc))

  if (!managed.hooksOnly) {
    if (texts.some((text) => text !== null && hasPermissionRequestHooks(text, toolName))) return true
  }

  const enabled: Record<string, boolean> = {}
  if (!managed.hooksOnly) {
    for (const text of texts) {
      if (text !== null) Object.assign(enabled, enabledPluginsOf(parseJsonc(text)))
    }
  }
  Object.assign(enabled, forced)
  return enabledPluginsHavePermissionHooks(configDir, enabled, forced, managed.hooksOnly, toolName)
}
