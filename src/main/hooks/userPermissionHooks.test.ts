import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hasPermissionRequestHooks, matcherApplies, permissionHookFiles, userHasPermissionHooks } from './userPermissionHooks'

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
