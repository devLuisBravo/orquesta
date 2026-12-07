import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  hasPermissionRequestHooks,
  managedSettingsDir,
  matcherApplies,
  permissionHookFiles,
  permissionHookSources,
  userHasPermissionHooks
} from './userPermissionHooks'

describe('permissionHookFiles', () => {
  it('settings del usuario y los dos del proyecto por carpeta, sin repetir', () => {
    expect(permissionHookFiles(join('C:', 'cfg'), [join('C:', 'wt'), join('C:', 'repo'), join('C:', 'repo'), ''])).toEqual([
      join('C:', 'cfg', 'settings.json'),
      join('C:', 'wt', '.claude', 'settings.json'),
      join('C:', 'wt', '.claude', 'settings.local.json'),
      join('C:', 'repo', '.claude', 'settings.json'),
      join('C:', 'repo', '.claude', 'settings.local.json')
    ])
    expect(permissionHookFiles(null, [])).toEqual([])
  })
})

describe('matcherApplies', () => {
  it.each<[unknown, string, boolean]>([
    [undefined, 'Write', true],
    ['', 'Write', true],
    ['*', 'Bash', true],
    ['Write', 'Write', true],
    ['Write', 'WriteX', false],
    ['Edit|Write', 'Write', true],
    ['Edit|Write', 'Bash', false],
    ['mcp__.*', 'mcp__github__create_issue', true],
    ['(', '(', true],
    ['(', 'Bash', false],
    [3, 'Bash', false]
  ])('%s con %s → %s', (matcher, tool, expected) => {
    expect(matcherApplies(matcher, tool)).toBe(expected)
  })
})

describe('hasPermissionRequestHooks', () => {
  const settings = (groups: unknown): string => JSON.stringify({ hooks: { PermissionRequest: groups } })

  it('un grupo con hooks (sin matcher o con uno que casa) cuenta', () => {
    expect(hasPermissionRequestHooks(settings([{ hooks: [{ type: 'command', command: 'x' }] }]), 'Bash')).toBe(true)
    expect(hasPermissionRequestHooks(settings([{ matcher: 'Bash', hooks: [{ type: 'command', command: 'x' }] }]), 'Bash')).toBe(true)
  })

  it('matcher de otra herramienta, grupo vacío u otros eventos: no cuenta', () => {
    expect(hasPermissionRequestHooks(settings([{ matcher: 'Write', hooks: [{ type: 'command' }] }]), 'Bash')).toBe(false)
    expect(hasPermissionRequestHooks(settings([{ hooks: [] }]), 'Bash')).toBe(false)
    expect(hasPermissionRequestHooks(JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command' }] }] } }), 'Bash')).toBe(false)
    expect(hasPermissionRequestHooks('{}', 'Bash')).toBe(false)
  })

  it('JSONC: comentarios, comas finales y BOM; lo que no se entiende no cuenta', () => {
    const jsonc = String.fromCharCode(0xfeff) + '{\n  // mío\n  "hooks": { "PermissionRequest": [ { "hooks": [ { "type": "command", "command": "x" }, ], }, ] },\n}\n'
    expect(hasPermissionRequestHooks(jsonc, 'Bash')).toBe(true)
    expect(hasPermissionRequestHooks('no es json', 'Bash')).toBe(false)
    expect(hasPermissionRequestHooks('[]', 'Bash')).toBe(false)
  })
})

describe('userHasPermissionHooks', () => {
  let dir = ''

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'orquesta perm hooks '))
  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('lee al momento: sin archivos no; con un hook en settings.local.json sí', async () => {
    const files = permissionHookFiles(join(dir, 'cfg'), [join(dir, 'repo')])
    expect(await userHasPermissionHooks(files, 'Bash')).toBe(false)
    await fs.mkdir(join(dir, 'repo', '.claude'), { recursive: true })
    await fs.writeFile(
      join(dir, 'repo', '.claude', 'settings.local.json'),
      JSON.stringify({ hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'ok' }] }] } })
    )
    expect(await userHasPermissionHooks(files, 'Bash')).toBe(true)
    expect(await userHasPermissionHooks(files, 'Write')).toBe(false)
  })
})

describe('managedSettingsDir', () => {
  it('ruta del sistema según la plataforma', () => {
    expect(managedSettingsDir('win32', { ProgramFiles: 'D:\\PF' })).toBe(join('D:\\PF', 'ClaudeCode'))
    expect(managedSettingsDir('win32', {})).toBe(join('C:\\Program Files', 'ClaudeCode'))
    expect(managedSettingsDir('darwin', {})).toBe('/Library/Application Support/ClaudeCode')
    expect(managedSettingsDir('linux', {})).toBe('/etc/claude-code')
  })
})

describe('userHasPermissionHooks: managed settings y plugins', () => {
  let dir = ''
  let cfg = ''
  let managed = ''
  const hook = { type: 'command', command: 'ok' }
  const eventMap = (matcher?: string): Record<string, unknown> => ({
    PermissionRequest: [{ ...(matcher ? { matcher } : {}), hooks: [hook] }]
  })
  /** Con la envoltura `hooks`, como en un settings o en `hooks/hooks.json`. */
  const withHook = (matcher?: string): unknown => ({ hooks: eventMap(matcher) })

  const write = async (file: string, content: unknown): Promise<void> => {
    await fs.mkdir(join(file, '..'), { recursive: true })
    await fs.writeFile(file, typeof content === 'string' ? content : JSON.stringify(content))
  }
  /** Instala un plugin falso: carpeta en la caché y registro en `installed_plugins.json`. */
  const installPlugin = async (id: string, files: Record<string, unknown>): Promise<void> => {
    const [name, marketplace] = id.split('@')
    const installPath = join(cfg, 'plugins', 'cache', marketplace!, name!, '1.0.0')
    await fs.mkdir(installPath, { recursive: true })
    for (const [rel, content] of Object.entries(files)) await write(join(installPath, rel), content)
    const file = join(cfg, 'plugins', 'installed_plugins.json')
    let current: { version: number; plugins: Record<string, unknown[]> } = { version: 2, plugins: {} }
    try {
      current = JSON.parse(await fs.readFile(file, 'utf8'))
    } catch {
      /* primera instalación */
    }
    current.plugins[id] = [{ scope: 'user', installPath, version: '1.0.0' }]
    await write(file, current)
  }
  const check = (tool = 'Bash'): Promise<boolean> =>
    userHasPermissionHooks(permissionHookSources(cfg, [join(dir, 'repo')]), tool, { managedDir: managed })

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'orquesta perm hooks '))
    cfg = join(dir, 'cfg')
    managed = join(dir, 'managed')
    await fs.mkdir(cfg, { recursive: true })
  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('sin nada: no', async () => {
    expect(await check()).toBe(false)
  })

  it('managed-settings.json con hook: sí; matcher que no aplica: no', async () => {
    await write(join(managed, 'managed-settings.json'), withHook('Write'))
    expect(await check('Bash')).toBe(false)
    expect(await check('Write')).toBe(true)
  })

  it('managed-settings.d/*.json cuenta; los ocultos y los que no son .json, no', async () => {
    await write(join(managed, 'managed-settings.d', '.10-hidden.json'), withHook())
    await write(join(managed, 'managed-settings.d', '20-x.txt'), withHook())
    expect(await check()).toBe(false)
    await write(join(managed, 'managed-settings.d', '30-sec.json'), withHook())
    expect(await check()).toBe(true)
  })

  it('managed roto: se ignora sin romper', async () => {
    await write(join(managed, 'managed-settings.json'), '{ no es json')
    await write(join(managed, 'managed-settings.d', '10.json'), '[1,2')
    expect(await check()).toBe(false)
  })

  it('plugin habilitado con hooks/hooks.json: sí', async () => {
    await installPlugin('demo@mkt', { 'hooks/hooks.json': withHook('Bash') })
    await write(join(cfg, 'settings.json'), { enabledPlugins: { 'demo@mkt': true } })
    expect(await check('Bash')).toBe(true)
    expect(await check('Write')).toBe(false)
  })

  it('plugin instalado que ningún settings nombra cuenta como habilitado', async () => {
    await installPlugin('demo@mkt', { 'hooks/hooks.json': withHook() })
    expect(await check()).toBe(true)
  })

  it('plugin deshabilitado (usuario o local del proyecto): no cuenta', async () => {
    await installPlugin('demo@mkt', { 'hooks/hooks.json': withHook() })
    await write(join(cfg, 'settings.json'), { enabledPlugins: { 'demo@mkt': false } })
    expect(await check()).toBe(false)
    await write(join(cfg, 'settings.json'), { enabledPlugins: { 'demo@mkt': true } })
    expect(await check()).toBe(true)
    await write(join(dir, 'repo', '.claude', 'settings.local.json'), { enabledPlugins: { 'demo@mkt': false } })
    expect(await check()).toBe(false)
  })

  it('plugin sin hooks o con otros eventos: no', async () => {
    await installPlugin('a@mkt', { '.claude-plugin/plugin.json': { name: 'a' } })
    await installPlugin('b@mkt', { 'hooks/hooks.json': { hooks: { PostToolUse: [{ hooks: [hook] }] } } })
    expect(await check()).toBe(false)
  })

  it('hooks en plugin.json: en línea (mapa sin envoltura), ruta y lista', async () => {
    await installPlugin('inline@mkt', { '.claude-plugin/plugin.json': { name: 'inline', hooks: eventMap() } })
    expect(await check()).toBe(true)

    await fs.rm(join(cfg, 'plugins'), { recursive: true, force: true })
    await installPlugin('file@mkt', {
      '.claude-plugin/plugin.json': { name: 'file', hooks: ['./config/extra.json'] },
      'config/extra.json': withHook()
    })
    expect(await check()).toBe(true)
  })

  it('una ruta de hooks que sale de la carpeta del plugin no cuenta', async () => {
    await write(join(cfg, 'plugins', 'cache', 'mkt', 'outside.json'), withHook())
    await installPlugin('escape@mkt', {
      '.claude-plugin/plugin.json': { name: 'escape', hooks: './../../outside.json' }
    })
    expect(await check()).toBe(false)
  })

  it('installed_plugins.json roto: busca en la caché los plugins habilitados explícitamente', async () => {
    const root = join(cfg, 'plugins')
    await write(join(root, 'installed_plugins.json'), '{ roto')
    await write(join(root, 'cache', 'mkt', 'demo', '2.0.0', 'hooks', 'hooks.json'), withHook())
    expect(await check()).toBe(false) // sin enabledPlugins no hay a quién mirar
    await write(join(cfg, 'settings.json'), { enabledPlugins: { 'demo@mkt': true, '../x@mkt': true, raro: true } })
    expect(await check()).toBe(true)
  })

  it('formas inesperadas se ignoran', async () => {
    await write(join(cfg, 'plugins', 'installed_plugins.json'), {
      plugins: { 'a@m': 'x', 'b@m': [null, { installPath: 3 }, { installPath: 'relativa' }] }
    })
    await write(join(cfg, 'settings.json'), { enabledPlugins: { 'a@m': 'yes', 'b@m': 1 } })
    expect(await check()).toBe(false)
  })

  it('allowManagedHooksOnly: los hooks de usuario, proyecto y plugins no cuentan; los gestionados, sí', async () => {
    await write(join(cfg, 'settings.json'), withHook())
    await installPlugin('demo@mkt', { 'hooks/hooks.json': withHook() })
    expect(await check()).toBe(true)
    await write(join(managed, 'managed-settings.json'), { allowManagedHooksOnly: true })
    expect(await check()).toBe(false)
    // Un plugin que el gestionado fuerza a true sigue activo.
    await write(join(managed, 'managed-settings.json'), { allowManagedHooksOnly: true, enabledPlugins: { 'demo@mkt': true } })
    expect(await check()).toBe(true)
    // Y un hook en el propio gestionado.
    await write(join(managed, 'managed-settings.json'), { allowManagedHooksOnly: true, ...(withHook() as object) })
    expect(await check()).toBe(true)
  })

  it('un plugin bloqueado por el gestionado (false) no cuenta aunque el usuario lo active', async () => {
    await installPlugin('demo@mkt', { 'hooks/hooks.json': withHook() })
    await write(join(cfg, 'settings.json'), { enabledPlugins: { 'demo@mkt': true } })
    await write(join(managed, 'managed-settings.json'), { enabledPlugins: { 'demo@mkt': false } })
    expect(await check()).toBe(false)
  })
})
