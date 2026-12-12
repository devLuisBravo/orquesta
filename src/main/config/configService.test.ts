import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LEVEL_SETTINGS_LOCAL_MESSAGE } from '@shared/cascade'
import type { ConfigEdit, DisabledHook } from '@shared/config'
import { ConfigService, WARN_ENV, WARN_INHERITED, WARN_MCP, WARN_MODEL, writeTarget } from './configService'
import type { ConfigRoot } from './paths'

let tmp: string
let repo: string
let disabled: DisabledHook[]
let service: ConfigService

const IDS = ['11111111-2222-4333-8444-555555555555', '21111111-2222-4333-8444-555555555555']

const p = (rel: string) => join(repo, ...rel.split('/'))
const write = async (rel: string, content: string) => {
  await fs.mkdir(join(p(rel), '..'), { recursive: true })
  await fs.writeFile(p(rel), content, 'utf8')
}
const read = (rel: string) => fs.readFile(p(rel), 'utf8')
const exists = (rel: string) =>
  fs.lstat(p(rel)).then(
    () => true,
    () => false
  )
const json = (v: unknown, eol = '\n') => JSON.stringify(v, null, 2).replace(/\n/g, eol) + eol

/** Vista previa + aplicar con sus huellas (lo que hace el renderer). */
async function apply(edit: ConfigEdit) {
  const preview = await service.preview(repo, edit)
  return service.apply(repo, edit, preview.baseHashes)
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(join(tmpdir(), 'orq-config-'))
  repo = join(tmp, 'repo')
  await fs.mkdir(repo)
  disabled = []
  let n = 0
  service = new ConfigService({
    getDisabledHooks: () => disabled.map((h) => structuredClone(h)),
    setDisabledHooks: (list) => {
      disabled = list.map((h) => structuredClone(h))
    },
    newId: () => IDS[n++] as string,
    now: () => new Date('2026-12-03T10:00:00.000Z')
  })
})

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

describe('settings', () => {
  const original = {
    permissions: { allow: ['Bash(npm test)'] },
    env: { FOO: 'bar', CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '5' },
    unknownKey: { nested: true },
    zeta: 1
  }

  it('cambiar un valor de 5 a 3: una línea quitada, una añadida; conserva CRLF, orden y claves desconocidas', async () => {
    await write('.claude/settings.json', json(original, '\r\n'))
    const edit: ConfigEdit = {
      kind: 'settingsSet',
      scope: 'shared',
      changes: [{ path: ['env', 'CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS'], value: '3' }]
    }
    const preview = await service.preview(repo, edit)
    expect(preview.errors).toEqual([])
    expect(preview.changes).toHaveLength(1)
    const diff = preview.changes[0]?.diff ?? []
    expect(diff.filter((l) => l.type === 'remove').map((l) => 'text' in l && l.text)).toEqual([
      '    "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS": "5"'
    ])
    expect(diff.filter((l) => l.type === 'add').map((l) => 'text' in l && l.text)).toEqual([
      '    "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS": "3"'
    ])
    expect(diff[0]).toEqual({ type: 'skip', count: 5 })
    expect(preview.warnings).toEqual([WARN_ENV])
    expect(preview.baseHashes['.claude/settings.json']).toMatch(/^[0-9a-f]{64}$/)

    await service.apply(repo, edit, preview.baseHashes)
    const expected = json(
      { ...original, env: { FOO: 'bar', CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3' } },
      '\r\n'
    )
    expect(await read('.claude/settings.json')).toBe(expected)
  })

  it('null borra la clave y el objeto padre vacío; lo nuevo va al final; model avisa', async () => {
    await write('.claude/settings.local.json', json({ env: { ONLY: '1' }, a: 1 }))
    await apply({
      kind: 'settingsSet',
      scope: 'local',
      changes: [
        { path: ['env', 'ONLY'], value: null },
        { path: ['model'], value: 'opus' }
      ]
    })
    expect(await read('.claude/settings.local.json')).toBe(json({ a: 1, model: 'opus' }))
    const preview = await service.preview(repo, {
      kind: 'settingsSet',
      scope: 'local',
      changes: [{ path: ['model'], value: 'sonnet' }]
    })
    expect(preview.warnings).toEqual([WARN_MODEL])
  })

  it('sin cambios reales: changes vacío; quitar algo de un archivo inexistente no lo crea', async () => {
    await write('.claude/settings.json', json(original))
    const same = await service.preview(repo, {
      kind: 'settingsSet',
      scope: 'shared',
      changes: [{ path: ['zeta'], value: 1 }]
    })
    expect(same.changes).toEqual([])
    const none = await service.preview(repo, {
      kind: 'settingsSet',
      scope: 'local',
      changes: [{ path: ['env', 'X'], value: null }]
    })
    expect(none.changes).toEqual([])
    expect(none.baseHashes).toEqual({ '.claude/settings.local.json': null })
  })

  it('conserva el BOM y la falta de salto final', async () => {
    await write('.claude/settings.json', '\uFEFF' + json({ a: 1 }).trimEnd())
    await apply({ kind: 'settingsSet', scope: 'shared', changes: [{ path: ['b'], value: 2 }] })
    expect(await read('.claude/settings.json')).toBe('\uFEFF' + json({ a: 1, b: 2 }).trimEnd())
  })

  it('crea el archivo y la carpeta si no existen', async () => {
    await apply({ kind: 'settingsSet', scope: 'shared', changes: [{ path: ['env', 'CLAUDE_CODE_SUBAGENT_EFFORT'], value: 'high' }] })
    expect(await read('.claude/settings.json')).toBe(json({ env: { CLAUDE_CODE_SUBAGENT_EFFORT: 'high' } }))
  })

  it('valida los valores conocidos de env', async () => {
    const preview = await service.preview(repo, {
      kind: 'settingsSet',
      scope: 'shared',
      changes: [
        { path: ['env', 'CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS'], value: '0' },
        { path: ['env', 'CLAUDE_CODE_SUBAGENT_EFFORT'], value: 'turbo' },
        { path: ['env', 'CLAUDE_CODE_SUBAGENT_MODEL'], value: ' ' },
        { path: ['env', 'NUM'], value: 3 }
      ]
    })
    expect(preview.errors).toHaveLength(4)
    expect(preview.errors.join('\n')).toMatch(/CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: debe ser un entero positivo/)
    expect(preview.errors.join('\n')).toMatch(/env\.NUM: debe ser texto/)
    await expect(
      service.apply(repo, { kind: 'settingsSet', scope: 'shared', changes: [{ path: ['env', 'NUM'], value: 3 }] }, preview.baseHashes)
    ).rejects.toThrow(/debe ser texto/)
    expect(await exists('.claude/settings.json')).toBe(false)
  })
})

describe('nunca se escribe un archivo inválido', () => {
  it('JSON roto: ni edición estructurada ni texto inválido; texto válido sí', async () => {
    await write('.claude/settings.json', '{ "env": ')
    const structured: ConfigEdit = { kind: 'settingsSet', scope: 'shared', changes: [{ path: ['model'], value: 'opus' }] }
    const preview = await service.preview(repo, structured)
    expect(preview.errors[0]).toMatch(/vista cruda/)
    await expect(service.apply(repo, structured, preview.baseHashes)).rejects.toThrow(/vista cruda/)

    const badText: ConfigEdit = { kind: 'text', ref: { kind: 'settings', scope: 'shared' }, content: '{ "env": { "A": 1 } }' }
    const badPreview = await service.preview(repo, badText)
    expect(badPreview.errors[0]).toMatch(/env\.A: debe ser texto/)
    await expect(service.apply(repo, badText, badPreview.baseHashes)).rejects.toThrow()
    await expect(apply({ kind: 'text', ref: { kind: 'mcp' }, content: '[' })).rejects.toThrow(/JSON no válido/)
    expect(await read('.claude/settings.json')).toBe('{ "env": ')
    expect(await exists('.mcp.json')).toBe(false)

    await apply({ kind: 'text', ref: { kind: 'settings', scope: 'shared' }, content: '{"env":{"A":"1"}}' })
    expect(await read('.claude/settings.json')).toBe('{"env":{"A":"1"}}')
  })

  it('YAML roto o frontmatter inválido: no se escribe', async () => {
    const broken = '---\nname: [roto\n---\ncuerpo\n'
    await write('.claude/agents/a.md', broken)
    await expect(
      apply({ kind: 'agentSave', file: 'a', frontmatter: { model: 'opus' }, body: 'cuerpo\n' })
    ).rejects.toThrow(/YAML/)
    await expect(
      apply({ kind: 'text', ref: { kind: 'agent', file: 'a' }, content: '---\nname: x\ndescription: [\n---\n' })
    ).rejects.toThrow(/YAML/)
    await expect(
      apply({ kind: 'text', ref: { kind: 'agent', file: 'a' }, content: '---\nname: "a:b"\ndescription: d\neffort: turbo\n---\n' })
    ).rejects.toThrow(/name: no puede llevar/)
    await expect(apply({ kind: 'text', ref: { kind: 'agent', file: 'a' }, content: 'sin frontmatter' })).rejects.toThrow(
      /Falta el frontmatter/
    )
    await expect(
      apply({ kind: 'skillSave', dir: 's', frontmatter: { name: 3 }, body: 'x' })
    ).rejects.toThrow(/name: debe ser texto/)
    expect(await read('.claude/agents/a.md')).toBe(broken)
    expect(await exists('.claude/skills/s')).toBe(false)
  })
})

describe('conflictos', () => {
  it('si el archivo cambió desde la vista previa, no escribe', async () => {
    await write('.claude/settings.json', json({ model: 'sonnet' }))
    const edit: ConfigEdit = { kind: 'settingsSet', scope: 'shared', changes: [{ path: ['model'], value: 'opus' }] }
    const preview = await service.preview(repo, edit)
    await write('.claude/settings.json', json({ model: 'haiku' }))
    await expect(service.apply(repo, edit, preview.baseHashes)).rejects.toThrow(
      'El archivo .claude/settings.json cambió fuera de la app. Vuelve a cargarlo.'
    )
    expect(await read('.claude/settings.json')).toBe(json({ model: 'haiku' }))
  })

  it('un archivo que no existía y ahora sí también es conflicto', async () => {
    const edit: ConfigEdit = { kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.md' }, content: '# Nuevo\n' }
    const preview = await service.preview(repo, edit)
    expect(preview.baseHashes).toEqual({ 'CLAUDE.md': null })
    await write('CLAUDE.md', 'de otro\n')
    await expect(service.apply(repo, edit, preview.baseHashes)).rejects.toThrow(/cambió fuera de la app/)
    expect(await read('CLAUDE.md')).toBe('de otro\n')
  })
})

describe('agentes', () => {
  const original = [
    '---',
    '# comentario arriba',
    'name: revisor',
    'description: Revisa código # comentario en línea',
    'model: sonnet',
    'custom: keep # desconocida',
    '---',
    'Cuerpo',
    'línea 2',
    ''
  ].join('\r\n')

  it('ida y vuelta: conserva comentarios, orden, claves desconocidas, cuerpo y CRLF', async () => {
    await write('.claude/agents/revisor.md', original)
    const noop = await service.preview(repo, {
      kind: 'agentSave',
      file: 'revisor',
      frontmatter: { name: 'revisor', model: 'sonnet' },
      body: 'Cuerpo\nlínea 2\n'
    })
    expect(noop.changes).toEqual([])

    await apply({
      kind: 'agentSave',
      file: 'revisor',
      frontmatter: { model: 'opus', effort: 'high', tools: ['Read', 'Grep'] },
      body: 'Cuerpo\nlínea 2\n'
    })
    expect(await read('.claude/agents/revisor.md')).toBe(
      [
        '---',
        '# comentario arriba',
        'name: revisor',
        'description: Revisa código # comentario en línea',
        'model: opus',
        'custom: keep # desconocida',
        'effort: high',
        'tools:',
        '  - Read',
        '  - Grep',
        '---',
        'Cuerpo',
        'línea 2',
        ''
      ].join('\r\n')
    )
    await apply({ kind: 'agentSave', file: 'revisor', frontmatter: { tools: null, effort: null }, body: 'Nuevo cuerpo\n' })
    const text = await read('.claude/agents/revisor.md')
    expect(text).toContain('custom: keep # desconocida\r\n---\r\nNuevo cuerpo\r\n')
    expect(text).not.toContain('tools')
  })

  it('crea con las claves en el orden recibido', async () => {
    await apply({
      kind: 'agentSave',
      file: 'nuevo',
      frontmatter: { name: 'nuevo', description: 'Hace cosas: muchas', model: 'inherit' },
      body: 'Hola\n'
    })
    expect(await read('.claude/agents/nuevo.md')).toBe(
      '---\nname: nuevo\ndescription: "Hace cosas: muchas"\nmodel: inherit\n---\nHola\n'
    )
  })

  it('renombrar mueve el archivo, pero nunca encima de otro', async () => {
    await write('.claude/agents/a.md', '---\nname: a\ndescription: d\n---\nA\n')
    await write('.claude/agents/c.md', '---\nname: c\ndescription: d\n---\nC\n')
    await expect(
      apply({ kind: 'agentSave', file: 'c', previousFile: 'a', frontmatter: {}, body: 'A\n' })
    ).rejects.toThrow(/Ya existe .claude\/agents\/c.md/)
    const preview = await service.preview(repo, { kind: 'agentSave', file: 'b', previousFile: 'a', frontmatter: { name: 'b' }, body: 'A\n' })
    expect(preview.changes.map((c) => [c.relPath, c.action])).toEqual([
      ['.claude/agents/b.md', 'create'],
      ['.claude/agents/a.md', 'delete']
    ])
    const overview = await service.apply(
      repo,
      { kind: 'agentSave', file: 'b', previousFile: 'a', frontmatter: { name: 'b' }, body: 'A\n' },
      preview.baseHashes
    )
    expect(await exists('.claude/agents/a.md')).toBe(false)
    expect(await read('.claude/agents/b.md')).toBe('---\nname: b\ndescription: d\n---\nA\n')
    expect(await read('.claude/agents/c.md')).toContain('name: c')
    expect(overview.agents.map((a) => a.file)).toEqual(['b', 'c'])
  })

  it('borrar un agente', async () => {
    await write('.claude/agents/a.md', '---\nname: a\ndescription: d\n---\n')
    await apply({ kind: 'delete', ref: { kind: 'agent', file: 'a' } })
    expect(await exists('.claude/agents/a.md')).toBe(false)
    await expect(apply({ kind: 'delete', ref: { kind: 'agent', file: 'a' } })).rejects.toThrow(/ya no existe/)
  })
})

describe('skills', () => {
  it('crear, renombrar con sus archivos y borrar solo si no tiene más que SKILL.md', async () => {
    await apply({ kind: 'skillSave', dir: 'deploy', frontmatter: { name: 'deploy', description: 'Despliega' }, body: '# Deploy\n' })
    expect(await read('.claude/skills/deploy/SKILL.md')).toBe('---\nname: deploy\ndescription: Despliega\n---\n# Deploy\n')
    await write('.claude/skills/deploy/script.sh', 'echo hola\n')

    let overview = await service.overview(repo)
    expect(overview.skills).toEqual([
      expect.objectContaining({ dir: 'deploy', name: 'deploy', description: 'Despliega', onlySkillMd: false, error: null })
    ])
    await expect(apply({ kind: 'delete', ref: { kind: 'skill', dir: 'deploy' } })).rejects.toThrow(/más archivos/)
    expect(await exists('.claude/skills/deploy/SKILL.md')).toBe(true)

    await write('.claude/skills/otra/SKILL.md', 'sin frontmatter\n')
    await expect(
      apply({ kind: 'skillSave', dir: 'otra', previousDir: 'deploy', frontmatter: {}, body: '# Deploy\n' })
    ).rejects.toThrow(/Ya existe la carpeta/)

    overview = await apply({ kind: 'skillSave', dir: 'publicar', previousDir: 'deploy', frontmatter: { name: 'publicar' }, body: '# Publicar\n' })
    expect(await exists('.claude/skills/deploy')).toBe(false)
    expect(await read('.claude/skills/publicar/script.sh')).toBe('echo hola\n')
    expect(await read('.claude/skills/publicar/SKILL.md')).toBe('---\nname: publicar\ndescription: Despliega\n---\n# Publicar\n')
    expect(overview.skills.map((s) => s.dir)).toEqual(['otra', 'publicar'])

    await apply({ kind: 'delete', ref: { kind: 'skill', dir: 'otra' } })
    expect(await exists('.claude/skills/otra')).toBe(false)
  })
})

describe('hooks', () => {
  const hook = (command: string) => ({ type: 'command' as const, command })

  it('añadir, editar moviendo de grupo, borrar, desactivar y reactivar', async () => {
    await write('.claude/settings.json', json({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'a', extra: 1 }] }] } }))
    await apply({ kind: 'hookAdd', scope: 'shared', event: 'PreToolUse', matcher: 'Bash', hook: hook('b') })
    let overview = await apply({ kind: 'hookAdd', scope: 'shared', event: 'Stop', matcher: '', hook: { ...hook('c'), timeout: 30 } })
    expect(JSON.parse(await read('.claude/settings.json'))).toEqual({
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'a', extra: 1 }, hook('b')] }],
        Stop: [{ hooks: [{ type: 'command', command: 'c', timeout: 30 }] }]
      }
    })
    expect(overview.hooks.map((h) => [h.event, h.groupIndex, h.hookIndex, h.matcher, h.hook['command']])).toEqual([
      ['PreToolUse', 0, 0, 'Bash', 'a'],
      ['PreToolUse', 0, 1, 'Bash', 'b'],
      ['Stop', 0, 0, '', 'c']
    ])

    // Editar: conserva `extra` y, al cambiar el matcher, pasa a otro grupo.
    await apply({
      kind: 'hookUpdate',
      scope: 'shared',
      event: 'PreToolUse',
      groupIndex: 0,
      hookIndex: 0,
      matcher: 'Edit|Write',
      hook: { ...hook('a2'), async: true }
    })
    expect(JSON.parse(await read('.claude/settings.json')).hooks.PreToolUse).toEqual([
      { matcher: 'Bash', hooks: [hook('b')] },
      { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'a2', extra: 1, async: true }] }
    ])

    // Índices que ya no existen.
    await expect(
      apply({ kind: 'hookDelete', scope: 'shared', event: 'PreToolUse', groupIndex: 5, hookIndex: 0 })
    ).rejects.toThrow(/ya no está/)

    // Borrar: quita el grupo y el evento vacíos.
    await apply({ kind: 'hookDelete', scope: 'shared', event: 'Stop', groupIndex: 0, hookIndex: 0 })
    expect(Object.keys(JSON.parse(await read('.claude/settings.json')).hooks)).toEqual(['PreToolUse'])

    // Desactivar: fuera del archivo, copia en el store.
    overview = await apply({ kind: 'hookDisable', scope: 'shared', event: 'PreToolUse', groupIndex: 0, hookIndex: 0 })
    expect(JSON.parse(await read('.claude/settings.json')).hooks.PreToolUse).toEqual([
      { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'a2', extra: 1, async: true }] }
    ])
    const disabledId = disabled[0]?.id as string
    expect(disabled).toEqual([
      {
        id: disabledId,
        level: { kind: 'repo', projectPath: repo },
        scope: 'shared',
        event: 'PreToolUse',
        matcher: 'Bash',
        hook: hook('b'),
        disabledAt: '2026-12-03T10:00:00.000Z'
      }
    ])
    expect(overview.disabledHooks).toEqual(disabled)

    // Reactivar con el settings borrado: lo crea.
    await fs.rm(p('.claude/settings.json'))
    overview = await apply({ kind: 'hookEnable', disabledId })
    expect(JSON.parse(await read('.claude/settings.json'))).toEqual({
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [hook('b')] }] }
    })
    expect(disabled).toEqual([])
    expect(overview.disabledHooks).toEqual([])
    await expect(apply({ kind: 'hookEnable', disabledId })).rejects.toThrow(/ya no existe/)
  })
})

describe('mcpSet', () => {
  const mcp = async () => JSON.parse(await read('.mcp.json'))

  it('alta, edición, cambio de tipo, renombrado y borrado', async () => {
    const preview = await service.preview(repo, { kind: 'mcpSet', name: 'fs', server: { command: 'npx', args: ['-y', 'fs'] } })
    expect(preview.warnings).toEqual([WARN_MCP])
    await service.apply(repo, { kind: 'mcpSet', name: 'fs', server: { command: 'npx', args: ['-y', 'fs'] } }, preview.baseHashes)
    await write('.mcp.json', json({ mcpServers: { fs: { command: 'npx', args: ['-y', 'fs'], cwd: '.', note: 'mía' }, z: { type: 'sse', url: 'https://z' } } }))

    await apply({ kind: 'mcpSet', name: 'web', server: { type: 'http', url: 'https://example.com/mcp' } })
    expect(Object.keys((await mcp()).mcpServers)).toEqual(['fs', 'z', 'web'])

    // Edición: conserva claves desconocidas.
    await apply({ kind: 'mcpSet', name: 'fs', server: { command: 'node', env: { A: '1' } } })
    expect((await mcp()).mcpServers.fs).toEqual({ command: 'node', cwd: '.', note: 'mía', env: { A: '1' } })

    // Cambio de tipo: fuera las claves de stdio (también cwd), se queda la desconocida.
    await apply({ kind: 'mcpSet', name: 'fs', server: { type: 'http', url: 'https://fs.local', headers: { H: 'v' } } })
    expect((await mcp()).mcpServers.fs).toEqual({ note: 'mía', type: 'http', url: 'https://fs.local', headers: { H: 'v' } })

    // Renombrado: conserva la posición; nunca encima de otro.
    await expect(
      apply({ kind: 'mcpSet', name: 'z', previousName: 'fs', server: { type: 'http', url: 'https://fs.local' } })
    ).rejects.toThrow(/Ya hay un servidor/)
    let overview = await apply({ kind: 'mcpSet', name: 'files', previousName: 'fs', server: { type: 'http', url: 'https://fs.local' } })
    expect(Object.keys((await mcp()).mcpServers)).toEqual(['files', 'z', 'web'])
    expect(overview.mcp.servers.map((s) => [s.name, s.kind, s.summary])).toEqual([
      ['files', 'http', 'https://fs.local'],
      ['z', 'sse', 'https://z'],
      ['web', 'http', 'https://example.com/mcp']
    ])

    // Borrado.
    overview = await apply({ kind: 'mcpSet', name: 'z', server: null })
    expect(Object.keys((await mcp()).mcpServers)).toEqual(['files', 'web'])
    expect(overview.mcp.error).toBeNull()
  })

  it('una entrada con url pero sin type es un error', async () => {
    const preview = await service.preview(repo, {
      kind: 'text',
      ref: { kind: 'mcp' },
      content: json({ mcpServers: { a: { url: 'https://a' }, b: { type: 'http' } } })
    })
    expect(preview.errors).toEqual([
      '.mcp.json: mcpServers.a.type: tiene url pero no type: Claude Code lo leería como stdio. Añade "type": "http"',
      '.mcp.json: mcpServers.b.url: es obligatorio en un servidor http'
    ])
  })
})

describe('overview', () => {
  it('resume CLAUDE.md, settings, orquestador, agentes, skills, mcp y hooks', async () => {
    await write('CLAUDE.md', '# Hola\n')
    await write('.claude/settings.json', json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } }))
    await write('.claude/settings.local.json', '{ roto')
    await write('.claude/agents/orquestador.md', '---\nname: orquestador\ndescription: Dirige\nmodel: inherit\n---\n')
    await write('.claude/agents/malo.md', '---\nname: malo\n---\n')
    await write('.claude/agents/sub/no.md', '---\nname: no\ndescription: d\n---\n')
    await write('.claude/skills/vacia/README.md', 'sin SKILL.md\n')
    await write('.mcp.json', json({ mcpServers: { a: { command: 'npx', args: ['x'] } } }))
    const o = await service.overview(repo)
    expect(o.projectPath).toBe(repo)
    expect(o.claudeMd).toEqual([
      { file: 'CLAUDE.md', exists: true },
      { file: '.claude/CLAUDE.md', exists: false },
      { file: 'CLAUDE.local.md', exists: false }
    ])
    expect(o.settings[0]).toEqual({ scope: 'shared', exists: true, error: null })
    expect(o.settings[1]?.error).toMatch(/JSON no válido/)
    expect(o.orchestrator).toEqual({
      file: 'orquestador',
      relPath: '.claude/agents/orquestador.md',
      name: 'orquestador',
      description: 'Dirige',
      model: 'inherit',
      error: null
    })
    expect(o.agents).toEqual([
      expect.objectContaining({ file: 'malo', name: 'malo', error: 'description: es obligatorio' })
    ])
    expect(o.skills).toEqual([])
    expect(o.mcp).toEqual({
      exists: true,
      error: null,
      servers: [{ name: 'a', kind: 'stdio', summary: 'npx x', config: { command: 'npx', args: ['x'] } }]
    })
    expect(o.hooks).toEqual([
      { scope: 'shared', event: 'Stop', groupIndex: 0, hookIndex: 0, matcher: '', hook: { type: 'command', command: 'x' } }
    ])
  })

  it('read devuelve el contenido y su huella', async () => {
    await write('CLAUDE.local.md', 'local\n')
    const snap = await service.read(repo, { kind: 'claudeMd', file: 'CLAUDE.local.md' })
    expect(snap).toMatchObject({ relPath: 'CLAUDE.local.md', exists: true, content: 'local\n' })
    expect(snap.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(await service.read(repo, { kind: 'mcp' })).toEqual({ ref: { kind: 'mcp' }, relPath: '.mcp.json', exists: false, content: '', hash: null })
  })
})

describe('rutas que escapan', () => {
  it('no lee ni escribe a través de una junction o enlace', async () => {
    const outside = join(tmp, 'outside')
    await fs.mkdir(join(outside, 'agents'), { recursive: true })
    await fs.writeFile(join(outside, 'settings.json'), '{}')
    await fs.symlink(outside, p('.claude'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(service.read(repo, { kind: 'settings', scope: 'shared' })).rejects.toThrow(/sale de su carpeta/)
    await expect(apply({ kind: 'agentSave', file: 'x', frontmatter: { name: 'x', description: 'd' }, body: '' })).rejects.toThrow(
      /sale de su carpeta/
    )
    expect(await fs.readdir(join(outside, 'agents'))).toEqual([])
    expect(await fs.readFile(join(outside, 'settings.json'), 'utf8')).toBe('{}')
    const o = await service.overview(repo)
    expect(o.settings[0]?.error).toMatch(/sale de su carpeta/)
    expect(o.agents).toEqual([])
  })
})

describe('enlaces simbólicos de archivo dentro del repo', () => {
  it('CLAUDE.md -> AGENTS.md: escribe en AGENTS.md y el enlace sigue siendo un enlace', async (ctx) => {
    await write('AGENTS.md', '# Antes\n')
    try {
      await fs.symlink('AGENTS.md', p('CLAUDE.md'), 'file')
    } catch (error) {
      // Windows sin modo desarrollador ni administrador no deja crear enlaces de archivo.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip()
      throw error
    }
    expect(await writeTarget(p('CLAUDE.md'))).toBe(await fs.realpath(p('AGENTS.md')))
    await apply({ kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.md' }, content: '# Después\n' })
    expect((await fs.lstat(p('CLAUDE.md'))).isSymbolicLink()).toBe(true)
    expect(await read('AGENTS.md')).toBe('# Después\n')

    // Un enlace de archivo que sale del repo se sigue rechazando.
    await fs.writeFile(join(tmp, 'fuera.md'), 'x')
    await fs.symlink(join(tmp, 'fuera.md'), p('CLAUDE.local.md'), 'file')
    await expect(apply({ kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.local.md' }, content: 'y' })).rejects.toThrow(
      /sale de su carpeta/
    )
    expect(await fs.readFile(join(tmp, 'fuera.md'), 'utf8')).toBe('x')
  })

  it('ruta de código sin permiso para crear enlaces: simula CLAUDE.md -> AGENTS.md', async () => {
    await write('AGENTS.md', '# Antes\n')
    await write('CLAUDE.md', '# Antes\n')
    const link = p('CLAUDE.md')
    const targetReal = await fs.realpath(p('AGENTS.md'))
    const realLstat = fs.lstat.bind(fs)
    const realRealpath = fs.realpath.bind(fs)
    const lstat = vi.spyOn(fs, 'lstat').mockImplementation((async (path: string) => {
      const st = await realLstat(path)
      return path === link ? Object.assign(Object.create(Object.getPrototypeOf(st)), st, { isSymbolicLink: () => true }) : st
    }) as typeof fs.lstat)
    const realpath = vi.spyOn(fs, 'realpath').mockImplementation((async (path: string) =>
      path === link ? targetReal : realRealpath(path)) as typeof fs.realpath)
    try {
      await apply({ kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.md' }, content: '# Después\n' })
    } finally {
      lstat.mockRestore()
      realpath.mockRestore()
    }
    expect(await read('AGENTS.md')).toBe('# Después\n')
    expect(await read('CLAUDE.md')).toBe('# Antes\n')
  })

  it('un archivo normal se escribe en su ruta', async () => {
    await write('CLAUDE.md', 'x')
    expect(await writeTarget(p('CLAUDE.md'))).toBe(p('CLAUDE.md'))
    expect(await writeTarget(p('no-existe.md'))).toBe(p('no-existe.md'))
  })
})

describe('renombrar una skill', () => {
  it('si el renombrado de la carpeta falla, el SKILL.md viejo queda intacto', async () => {
    const original = '---\nname: deploy\n---\n# Deploy\n'
    await write('.claude/skills/deploy/SKILL.md', original)
    const edit: ConfigEdit = { kind: 'skillSave', dir: 'publicar', previousDir: 'deploy', frontmatter: { name: 'publicar' }, body: '# P\n' }
    const preview = await service.preview(repo, edit)
    const realRename = fs.rename.bind(fs)
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(from).endsWith('deploy')) throw Object.assign(new Error('falla simulada'), { code: 'EXDEV' })
      return realRename(from, to)
    })
    try {
      await expect(service.apply(repo, edit, preview.baseHashes)).rejects.toThrow('falla simulada')
    } finally {
      spy.mockRestore()
    }
    expect(await read('.claude/skills/deploy/SKILL.md')).toBe(original)
    expect(await exists('.claude/skills/publicar')).toBe(false)
  })
})

describe('YAML con valores que no son JSON', () => {
  it('alias circulares, !!binary y !!set: error en español, sin escribir', async () => {
    const circular = '---\nname: a\ndescription: d\nx: &x [*x]\n---\ncuerpo\n'
    await write('.claude/agents/a.md', circular)
    await expect(apply({ kind: 'agentSave', file: 'a', frontmatter: { model: 'opus' }, body: 'cuerpo\n' })).rejects.toThrow(
      /YAML no válido: tiene valores que no son texto/
    )
    for (const extra of ['x: !!binary Zm9v', 'x: !!set {a}']) {
      await expect(
        apply({ kind: 'text', ref: { kind: 'agent', file: 'a' }, content: `---\nname: a\ndescription: d\n${extra}\n---\n` })
      ).rejects.toThrow(/YAML no válido/)
    }
    expect(await read('.claude/agents/a.md')).toBe(circular)
    const o = await service.overview(repo)
    expect(o.agents[0]?.error).toMatch(/YAML no válido/)
  })
})

describe('carpetas prohibidas dinámicas (cuentas)', () => {
  it('una cuenta añadida después de crear el servicio también queda prohibida', async () => {
    const forbidden: string[] = []
    const svc = new ConfigService({
      getDisabledHooks: () => [],
      setDisabledHooks: () => undefined,
      forbiddenDirs: () => forbidden
    })
    await write('.claude/settings.json', '{}\n')
    await expect(svc.read(repo, { kind: 'settings', scope: 'shared' })).resolves.toMatchObject({ exists: true })
    // La carpeta de una cuenta nueva coincide con el `.claude` del repo (p. ej. un enlace): ya no se toca.
    forbidden.push(join(repo, '.claude'))
    await expect(svc.read(repo, { kind: 'settings', scope: 'shared' })).rejects.toThrow(
      'Orquesta no toca la configuración de usuario de Claude Code.'
    )
  })
})

describe('cualquier raíz: space y equipo', () => {
  const SPACE_ID = '31111111-2222-4333-8444-555555555555'
  let space: ConfigRoot
  let machine: ConfigRoot
  const at = (root: ConfigRoot, rel: string) => join(root.dir, ...rel.split('/'))
  const writeAt = async (root: ConfigRoot, rel: string, content: string) => {
    await fs.mkdir(join(at(root, rel), '..'), { recursive: true })
    await fs.writeFile(at(root, rel), content, 'utf8')
  }
  const applyAt = async (root: ConfigRoot, edit: ConfigEdit) => {
    const preview = await service.previewAt(root, edit)
    return service.applyAt(root, edit, preview.baseHashes)
  }

  beforeEach(async () => {
    space = { dir: join(tmp, 'space'), level: { kind: 'space', spaceId: SPACE_ID } }
    machine = { dir: join(tmp, 'equipo'), level: { kind: 'machine' } }
    await fs.mkdir(space.dir)
    await fs.mkdir(machine.dir)
  })

  it('el resumen solo enseña lo que existe en el nivel: CLAUDE.md y el settings compartido', async () => {
    await writeAt(space, 'CLAUDE.md', '# Space\n')
    await writeAt(space, 'CLAUDE.local.md', 'no cuenta\n')
    await writeAt(space, '.claude/settings.json', json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 's' }] }] } }))
    await writeAt(space, '.claude/settings.local.json', json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'l' }] }] } }))
    await writeAt(space, '.claude/agents/revisor.md', '---\nname: revisor\ndescription: Revisa\n---\n')
    await writeAt(space, '.claude/skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Despliega\n---\n')
    await writeAt(space, '.mcp.json', json({ mcpServers: { a: { command: 'npx' } } }))
    const o = await service.overviewAt(space)
    expect(o).not.toHaveProperty('projectPath')
    expect(o.claudeMd).toEqual([{ file: 'CLAUDE.md', exists: true }])
    expect(o.settings).toEqual([{ scope: 'shared', exists: true, error: null }])
    expect(o.hooks.map((h) => h.hook['command'])).toEqual(['s'])
    expect(o.agents.map((a) => a.name)).toEqual(['revisor'])
    expect(o.skills.map((sk) => sk.name)).toEqual(['deploy'])
    expect(o.mcp.servers.map((m) => m.name)).toEqual(['a'])
    // El equipo, sin nada: todo vacío y sin errores.
    const m = await service.overviewAt(machine)
    expect(m.claudeMd).toEqual([{ file: 'CLAUDE.md', exists: false }])
    expect(m.settings).toEqual([{ scope: 'shared', exists: false, error: null }])
  })

  it('lo que el nivel no tiene no se lee ni se edita (levelRefError y levelEditError)', async () => {
    await expect(service.readAt(space, { kind: 'claudeMd', file: 'CLAUDE.local.md' })).rejects.toThrow(/solo existe en un repo/)
    await expect(service.readAt(machine, { kind: 'settings', scope: 'local' })).rejects.toThrow(LEVEL_SETTINGS_LOCAL_MESSAGE)
    for (const edit of [
      { kind: 'text', ref: { kind: 'claudeMd', file: '.claude/CLAUDE.md' }, content: 'x' },
      { kind: 'text', ref: { kind: 'settings', scope: 'local' }, content: '{}' },
      { kind: 'settingsSet', scope: 'local', changes: [{ path: ['model'], value: 'opus' }] },
      { kind: 'hookAdd', scope: 'local', event: 'Stop', matcher: '', hook: { type: 'command', command: 'x' } }
    ] satisfies ConfigEdit[]) {
      const preview = await service.previewAt(machine, edit)
      expect(preview.errors, edit.kind).toHaveLength(1)
      expect(preview.changes).toEqual([])
      await expect(service.applyAt(machine, edit, preview.baseHashes)).rejects.toThrow()
    }
    expect(await fs.readdir(machine.dir)).toEqual([])
    // En el repo, los mismos sí valen.
    const ok = await service.preview(repo, { kind: 'settingsSet', scope: 'local', changes: [{ path: ['model'], value: 'opus' }] })
    expect(ok.errors).toEqual([])
  })

  it('escribe en la raíz del nivel, con un solo aviso: lo heredado llega al lanzar', async () => {
    const edit: ConfigEdit = { kind: 'settingsSet', scope: 'shared', changes: [{ path: ['model'], value: 'opus' }] }
    const preview = await service.previewAt(space, edit)
    expect(preview.errors).toEqual([])
    expect(preview.warnings).toEqual([WARN_INHERITED])
    await service.applyAt(space, edit, preview.baseHashes)
    expect(JSON.parse(await fs.readFile(at(space, '.claude/settings.json'), 'utf8'))).toEqual({ model: 'opus' })
    expect(await exists('.claude/settings.json')).toBe(false)
    // Agentes y skills, también con el aviso; sin cambios, ninguno.
    const agent: ConfigEdit = { kind: 'agentSave', file: 'a', frontmatter: { name: 'a', description: 'd' }, body: '' }
    expect((await service.previewAt(machine, agent)).warnings).toEqual([WARN_INHERITED])
    await applyAt(machine, agent)
    expect((await service.previewAt(machine, agent)).warnings).toEqual([])
    expect((await service.overviewAt(machine)).agents.map((a) => a.file)).toEqual(['a'])
  })

  it('los hooks desactivados van con su nivel y no se mezclan entre niveles', async () => {
    const hooks = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } }
    await writeAt(space, '.claude/settings.json', json(hooks))
    await write('.claude/settings.json', json(hooks))
    const o = await applyAt(space, { kind: 'hookDisable', scope: 'shared', event: 'Stop', groupIndex: 0, hookIndex: 0 })
    expect(disabled.map((h) => h.level)).toEqual([{ kind: 'space', spaceId: SPACE_ID }])
    expect(o.disabledHooks).toEqual(disabled)
    expect((await service.overview(repo)).disabledHooks).toEqual([])
    expect((await service.overviewAt(machine)).disabledHooks).toEqual([])
    expect((await service.overviewAt({ ...space, level: { kind: 'space', spaceId: IDS[0] as string } })).disabledHooks).toEqual([])
    // Reactivarlo desde otro nivel no vale; desde el suyo, sí.
    const disabledId = disabled[0]?.id as string
    await expect(apply({ kind: 'hookEnable', disabledId })).rejects.toThrow(/ya no existe/)
    await expect(applyAt(machine, { kind: 'hookEnable', disabledId })).rejects.toThrow(/ya no existe/)
    await applyAt(space, { kind: 'hookEnable', disabledId })
    expect(JSON.parse(await fs.readFile(at(space, '.claude/settings.json'), 'utf8'))).toEqual(hooks)
    expect(disabled).toEqual([])
  })

  it('un space en la carpeta de usuario: su .claude es el de la cuenta y no se toca', async () => {
    const home: ConfigRoot = { dir: join(tmp, 'home'), level: { kind: 'space', spaceId: SPACE_ID } }
    await writeAt(home, '.claude/settings.json', json({ theme: 'dark' }))
    await writeAt(home, '.claude/agents/mio.md', '---\nname: mio\ndescription: d\n---\n')
    const svc = new ConfigService({
      getDisabledHooks: () => [],
      setDisabledHooks: () => undefined,
      forbiddenDirs: [join(home.dir, '.claude')]
    })
    await expect(svc.readAt(home, { kind: 'settings', scope: 'shared' })).rejects.toThrow(/configuración de usuario/)
    const preview = await svc.previewAt(home, { kind: 'settingsSet', scope: 'shared', changes: [{ path: ['x'], value: 1 }] })
    expect(preview.errors[0]).toMatch(/configuración de usuario/)
    const o = await svc.overviewAt(home)
    expect(o.settings[0]?.error).toMatch(/configuración de usuario/)
    expect(o.agents).toEqual([])
    // Su CLAUDE.md (fuera de .claude) sí es del space.
    await svc.applyAt(home, { kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.md' }, content: '# Space\n' }, { 'CLAUDE.md': null })
    expect(await fs.readFile(at(home, 'CLAUDE.md'), 'utf8')).toBe('# Space\n')
  })

  it('una raíz que ya no existe da un error claro', async () => {
    const gone: ConfigRoot = { dir: join(tmp, 'borrado'), level: { kind: 'space', spaceId: SPACE_ID } }
    await expect(service.readAt(gone, { kind: 'claudeMd', file: 'CLAUDE.md' })).rejects.toThrow('Esa carpeta ya no existe.')
  })
})
