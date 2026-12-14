import { describe, expect, it } from 'vitest'
import { canonicalJson, emptyOptOuts } from '@shared/cascade'
import type { AgentFileSummary, HookEntry, McpServerSummary, SkillSummary } from '@shared/config'
import { DEFAULT_AGENT_DEFAULTS } from '@shared/types'
import {
  dialogLayer,
  emptySnapshot,
  hookFingerprint,
  hooksObject,
  levelInstructionsText,
  launchFlags,
  mcpFingerprint,
  mergeSettings,
  resolveCascade,
  sha256Hex,
  withoutRepoDefined,
  withoutUnsafeModes,
  type CascadeInput,
  type LevelSnapshot
} from './resolve'

const SPACE_ID = '11111111-2222-4333-8444-555555555555'
const SPACE = { kind: 'space', spaceId: SPACE_ID } as const
const REPO = { kind: 'repo', projectPath: 'C:\\dev\\self\\app' } as const

function agent(file: string, name: string | null = null): AgentFileSummary {
  return { file, relPath: `.claude/agents/${file}.md`, name, description: null, model: null, error: null }
}

function skill(dir: string, name: string | null = null): SkillSummary {
  return { dir, relPath: `.claude/skills/${dir}/SKILL.md`, name, description: null, onlySkillMd: true, error: null }
}

function mcp(name: string, command: string): McpServerSummary {
  return { name, kind: 'stdio', summary: command, config: { command, args: ['--x'] } }
}

function hook(event: string, command: string, matcher = ''): HookEntry {
  return { scope: 'shared', event, groupIndex: 0, hookIndex: 0, matcher, hook: { type: 'command', command } }
}

function snap(root: string, partial: Partial<LevelSnapshot> = {}): LevelSnapshot {
  return { ...emptySnapshot(root), ...partial }
}

function input(partial: Partial<CascadeInput> = {}): CascadeInput {
  return {
    level: REPO,
    machine: null,
    space: null,
    repo: snap('C:\\dev\\self\\app'),
    optOuts: { space: null, repo: null },
    approvals: { machine: {}, space: {} },
    agentDefaults: { machine: DEFAULT_AGENT_DEFAULTS, space: null, repo: null, dialog: null },
    ...partial
  }
}

describe('huellas', () => {
  it('sha256 en hex del JSON canónico (sin importar el orden de las claves)', () => {
    expect(mcpFingerprint({ command: 'a', args: ['1'] })).toBe(mcpFingerprint({ args: ['1'], command: 'a' }))
    expect(mcpFingerprint({ command: 'a' })).toBe(sha256Hex(canonicalJson({ command: 'a' })))
    expect(mcpFingerprint({ command: 'a' })).toMatch(/^[0-9a-f]{64}$/)
    expect(hookFingerprint(hook('Stop', 'x'))).toBe(sha256Hex(canonicalJson({ event: 'Stop', matcher: '', hook: { type: 'command', command: 'x' } })))
    expect(hookFingerprint(hook('Stop', 'x'))).not.toBe(hookFingerprint(hook('Stop', 'x', 'Bash')))
  })
})

describe('mergeSettings', () => {
  it('objetos campo a campo, listas sumadas sin repetir y escalares del de encima', () => {
    const base = { model: 'opus', env: { A: '1', B: '1' }, permissions: { allow: ['Read', 'Bash(ls)'], defaultMode: 'plan' } }
    const over = { model: 'sonnet', env: { B: '2', C: '2' }, permissions: { allow: ['Bash(ls)', 'Edit'] } }
    expect(mergeSettings(base, over)).toEqual({
      model: 'sonnet',
      env: { A: '1', B: '2', C: '2' },
      permissions: { allow: ['Read', 'Bash(ls)', 'Edit'], defaultMode: 'plan' }
    })
    // No toca sus argumentos.
    expect(base.env).toEqual({ A: '1', B: '1' })
  })

  it('las claves enteras no se funden y __proto__ nunca se copia', () => {
    const merged = mergeSettings(
      { fallbackModel: ['a', 'b'], statusLine: { type: 'command', command: 'x', padding: 1 } },
      JSON.parse('{"fallbackModel":["c"],"statusLine":{"type":"command","command":"y"},"__proto__":{"polluted":true}}')
    )
    expect(merged).toEqual({ fallbackModel: ['c'], statusLine: { type: 'command', command: 'y' } })
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype)
  })
})

describe('withoutRepoDefined', () => {
  it('quita los escalares y las claves enteras que define el repo; deja las listas; env variable a variable', () => {
    const inherited = {
      model: 'opus',
      effortLevel: 'high',
      env: { A: 'equipo', B: 'equipo' },
      permissions: { allow: ['Bash(npm *)'], deny: ['Read(.env)'], defaultMode: 'acceptEdits' },
      fallbackModel: ['sonnet'],
      hooks: { Stop: [] },
      sandbox: { enabled: true }
    }
    const repo = {
      model: 'haiku',
      env: { B: 'repo' },
      permissions: { allow: ['Edit'], defaultMode: 'plan' },
      fallbackModel: ['opus'],
      sandbox: { enabled: false }
    }
    expect(withoutRepoDefined(inherited, repo)).toEqual({
      effortLevel: 'high',
      env: { A: 'equipo' },
      permissions: { allow: ['Bash(npm *)'], deny: ['Read(.env)'] }
    })
  })

  it('un objeto que el repo pisa con otro tipo se quita', () => {
    expect(withoutRepoDefined({ env: { A: '1' }, list: [1] }, { env: 'raro', list: { x: 1 } })).toEqual({})
  })
})

describe('withoutUnsafeModes', () => {
  it('quita auto y bypassPermissions de lo heredado y deja el resto', () => {
    expect(withoutUnsafeModes({ permissions: { defaultMode: 'bypassPermissions', allow: ['Edit'] } })).toEqual({
      permissions: { allow: ['Edit'] }
    })
    expect(withoutUnsafeModes({ model: 'opus', permissions: { defaultMode: 'auto' } })).toEqual({ model: 'opus' })
    expect(withoutUnsafeModes({ permissions: { defaultMode: 'acceptEdits' } })).toEqual({
      permissions: { defaultMode: 'acceptEdits' }
    })
  })
})

describe('hooksObject', () => {
  it('agrupa por evento y matcher, en orden, y sin matcher si es vacío', () => {
    expect(hooksObject([hook('Stop', 'a'), hook('PreToolUse', 'b', 'Bash'), hook('Stop', 'c'), hook('PreToolUse', 'd', 'Edit')])).toEqual({
      Stop: [{ hooks: [{ type: 'command', command: 'a' }, { type: 'command', command: 'c' }] }],
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'b' }] },
        { matcher: 'Edit', hooks: [{ type: 'command', command: 'd' }] }
      ]
    })
  })
})

describe('resolveCascade: sin nada heredado', () => {
  it('nada que pasar y una vista vacía', () => {
    const { launch, view } = resolveCascade(input())
    expect(launch).toEqual({
      settings: {},
      mcpServers: {},
      agents: [],
      skills: [],
      instructions: [],
      upperInstructions: [],
      orchestratorAgent: null
    })
    expect(view.inherited).toEqual([])
    expect(view.claudeMd).toEqual([])
    expect(view.settings).toEqual([])
    expect(view.optOuts).toEqual(emptyOptOuts())
    expect(view.ownMcp).toEqual([])
  })

  it('un equipo vacío tampoco añade nada', () => {
    const { launch } = resolveCascade(input({ machine: snap('C:\\u\\equipo') }))
    expect(launch.settings).toEqual({})
    expect(launch.instructions).toEqual([])
  })
})

describe('resolveCascade: equipo, space y repo', () => {
  const MACHINE_ROOT = 'C:\\u\\cascade\\equipo'
  const SPACE_ROOT = 'C:\\dev\\self'
  const machine = snap(MACHINE_ROOT, {
    claudeMd: 'Usa pnpm.\nSiempre.\n',
    settings: [{ model: 'opus', env: { A: 'equipo', B: 'equipo' }, permissions: { allow: ['Bash(git *)'] } }],
    agents: [agent('revisor'), agent('orquestador', 'orquestador'), agent('doc', 'escritor')],
    skills: [skill('deploy'), skill('lint')],
    mcp: [mcp('github', 'gh-mcp'), mcp('db', 'db-mcp'), mcp('pendiente', 'p')],
    hooks: [hook('Stop', 'notify'), hook('PreToolUse', 'guard', 'Bash')]
  })
  const space = snap(SPACE_ROOT, {
    claudeMd: 'Commits en inglés.',
    settings: [{ env: { B: 'space' }, permissions: { allow: ['Edit'] } }],
    agents: [agent('revisor', null)],
    skills: [skill('lint')],
    mcp: [mcp('github', 'gh-mcp-space')],
    hooks: [hook('Stop', 'notify'), hook('Stop', 'space-only')]
  })
  const repo = snap('C:\\dev\\self\\app', {
    settings: [{ env: { A: 'repo' } }, { model: 'sonnet' }],
    agents: [agent('escritor-local', 'escritor')],
    skills: [skill('deploy')],
    mcp: [mcp('db', 'otro')]
  })
  const base = input({
    machine,
    space: { spaceId: SPACE_ID, name: 'self', files: space, containsRepo: true },
    repo,
    approvals: {
      machine: {
        github: mcpFingerprint(machine.mcp[0]!.config),
        db: mcpFingerprint(machine.mcp[1]!.config)
      },
      space: { github: mcpFingerprint(space.mcp[0]!.config) }
    }
  })

  it('agentes y skills por nombre: gana el más bajo y se copia solo lo que queda', () => {
    const { launch, view } = resolveCascade(base)
    expect(launch.agents).toEqual([
      { name: 'orquestador', from: { kind: 'machine' }, root: MACHINE_ROOT, relPath: '.claude/agents/orquestador.md' },
      { name: 'revisor', from: SPACE, root: SPACE_ROOT, relPath: '.claude/agents/revisor.md' }
    ])
    expect(launch.skills).toEqual([{ name: 'lint', from: SPACE, root: SPACE_ROOT, relPath: '.claude/skills/lint' }])
    expect(launch.orchestratorAgent).toBe('orquestador')
    const agents = view.inherited.filter((i) => i.section === 'agents').map((i) => [i.name, i.from.kind, i.overriddenBy])
    expect(agents).toEqual([
      ['revisor', 'machine', 'space'],
      ['orquestador', 'machine', null],
      ['escritor', 'machine', 'repo'],
      ['revisor', 'space', null]
    ])
    const skills = view.inherited.filter((i) => i.section === 'skills').map((i) => [i.name, i.from.kind, i.overriddenBy])
    expect(skills).toEqual([
      ['deploy', 'machine', 'repo'],
      ['lint', 'machine', 'space'],
      ['lint', 'space', null]
    ])
    expect(view.inherited.find((i) => i.section === 'agents' && i.from.kind === 'space')?.fromName).toBe('self')
  })

  it('MCP: solo los aprobados con su huella, sin los que define el repo; gana el del space', () => {
    const { launch, view } = resolveCascade(base)
    expect(launch.mcpServers).toEqual({ github: { command: 'gh-mcp-space', args: ['--x'] } })
    const servers = view.inherited.filter((i) => i.section === 'mcp')
    expect(servers.map((i) => [i.name, i.from.kind, i.overriddenBy, i.section === 'mcp' && i.approved])).toEqual([
      ['github', 'machine', 'space', true],
      ['db', 'machine', 'repo', true],
      ['pendiente', 'machine', null, false],
      ['github', 'space', null, true]
    ])
    // Cambiado fuera de la app: la huella aprobada ya no es la suya y queda pendiente.
    const changed = resolveCascade({ ...base, approvals: { ...base.approvals, space: { github: 'f'.repeat(64) } } })
    expect(changed.launch.mcpServers).toEqual({})
  })

  it('settings: equipo y space fundidos, sin lo que define el repo (env variable a variable); hooks sumados', () => {
    const { launch, view } = resolveCascade(base)
    expect(launch.settings).toEqual({
      env: { B: 'space' },
      permissions: { allow: ['Bash(git *)', 'Edit'] },
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'notify' }, { type: 'command', command: 'space-only' }] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard' }] }]
      }
    })
    expect(view.settings).toEqual([
      { from: { kind: 'machine' }, fromName: null, keys: ['model', 'env', 'permissions'] },
      { from: SPACE, fromName: 'self', keys: ['env', 'permissions'] }
    ])
    const notify = view.inherited.find((i) => i.section === 'hooks' && i.from.kind === 'machine' && i.name === hookFingerprint(hook('Stop', 'notify')))
    expect(notify?.overriddenBy).toBe('space')
  })

  it('«No usar aquí»: lo del space vale para sus repos; el del repo, solo en él', () => {
    const optOuts = {
      space: { ...emptyOptOuts(), agents: ['orquestador'], hooks: [hookFingerprint(hook('PreToolUse', 'guard', 'Bash'))] },
      repo: { ...emptyOptOuts(), mcp: ['github'], skills: ['lint'] }
    }
    const { launch, view } = resolveCascade({ ...base, optOuts })
    expect(launch.agents.map((a) => a.name)).toEqual(['revisor'])
    expect(launch.orchestratorAgent).toBeNull()
    expect(launch.skills).toEqual([])
    expect(launch.mcpServers).toEqual({})
    expect(launch.settings['hooks']).toEqual({
      Stop: [{ hooks: [{ type: 'command', command: 'notify' }, { type: 'command', command: 'space-only' }] }]
    })
    const orch = view.inherited.find((i) => i.section === 'agents' && i.name === 'orquestador')
    expect(orch?.optedOutAt).toBe('space')
    const lint = view.inherited.find((i) => i.section === 'skills' && i.from.kind === 'space')
    expect(lint?.optedOutAt).toBe('repo')
    expect(view.optOuts).toEqual(optOuts.repo)
  })

  it('instrucciones: el CLAUDE.md del equipo siempre; el del space solo si el repo está fuera de su carpeta', () => {
    const inside = resolveCascade(base)
    expect(inside.launch.instructions).toEqual([{ from: { kind: 'machine' }, fromName: null, text: 'Usa pnpm.\nSiempre.' }])
    expect(inside.view.claudeMd).toEqual([
      { from: { kind: 'machine' }, fromName: null, lines: 2 },
      { from: SPACE, fromName: 'self', lines: 1 }
    ])
    const outside = resolveCascade({ ...base, space: { ...base.space!, containsRepo: false } })
    expect(outside.launch.instructions.map((i) => i.from.kind)).toEqual(['machine', 'space'])
  })

  it('AGENTS.md: el pluginConfigs ya no lo añade la cascada (va siempre en el settings de sesión)', () => {
    const { launch } = resolveCascade({ ...base, repo: { ...repo, settings: [] } })
    expect(launch.settings).not.toHaveProperty('pluginConfigs')
  })

  it('instrucciones de encima: CLAUDE.md y AGENTS.md de cada nivel; el puente @AGENTS.md no se repite', () => {
    const withAgents = {
      ...base,
      machine: { ...machine, claudeMd: '@AGENTS.md\n', agentsMd: 'Común del equipo.\n' },
      space: { ...base.space!, files: { ...space, agentsMd: 'Común del space.' } }
    }
    const { launch, view } = resolveCascade(withAgents)
    // Claude lee solo las del space (el repo está dentro): en el prompt, solo las del equipo, sin el puente.
    expect(launch.instructions).toEqual([{ from: { kind: 'machine' }, fromName: null, text: 'Común del equipo.' }])
    // Grok no sube por encima del repo: le llegan todas.
    expect(launch.upperInstructions).toEqual([
      { from: { kind: 'machine' }, fromName: null, text: 'Común del equipo.' },
      { from: SPACE, fromName: 'self', text: 'Commits en inglés.\n\nComún del space.' }
    ])
    expect(view.agentsMd).toEqual([
      { from: { kind: 'machine' }, fromName: null, lines: 1 },
      { from: SPACE, fromName: 'self', lines: 1 }
    ])
    expect(levelInstructionsText({ claudeMd: null, agentsMd: null })).toBe('')
  })

  it('un space sin carpeta propia (la del repo): solo hereda del equipo, pero cuentan su nombre y sus «No usar aquí»', () => {
    const { launch, view } = resolveCascade({
      ...base,
      space: { spaceId: SPACE_ID, name: 'self', files: null, containsRepo: true },
      optOuts: { space: { ...emptyOptOuts(), skills: ['lint'] }, repo: null }
    })
    expect(view.inherited.every((i) => i.from.kind === 'machine')).toBe(true)
    expect(view.claudeMd).toEqual([{ from: { kind: 'machine' }, fromName: null, lines: 2 }])
    expect(launch.skills).toEqual([])
    expect(view.agentDefaults.spaceName).toBe('self')
  })
})

describe('resolveCascade: vistas del equipo y del space', () => {
  const machine = snap('C:\\u\\equipo', { mcp: [mcp('github', 'gh')], agents: [agent('a')], claudeMd: 'x' })
  const space = snap('C:\\dev\\self', { mcp: [mcp('local', 'l')], agents: [agent('a')] })

  it('equipo: nada heredado y sus MCP con su aprobación', () => {
    const { view } = resolveCascade(
      input({
        level: { kind: 'machine' },
        machine,
        repo: null,
        approvals: { machine: { github: mcpFingerprint(machine.mcp[0]!.config) }, space: {} }
      })
    )
    expect(view.inherited).toEqual([])
    expect(view.claudeMd).toEqual([])
    expect(view.ownMcp).toEqual([{ name: 'github', fingerprint: mcpFingerprint(machine.mcp[0]!.config), approved: true }])
    expect(view.agentDefaults.level).toEqual({ kind: 'machine' })
  })

  it('space: lo del equipo (sustituido por el space si lo define) y sus propios MCP', () => {
    const { view } = resolveCascade(
      input({
        level: SPACE,
        machine,
        space: { spaceId: SPACE_ID, name: 'self', files: space, containsRepo: true },
        repo: null,
        optOuts: { space: { ...emptyOptOuts(), mcp: ['github'] }, repo: null }
      })
    )
    expect(view.inherited.map((i) => [i.section, i.name, i.overriddenBy, i.optedOutAt])).toEqual([
      ['agents', 'a', 'space', null],
      ['mcp', 'github', null, 'space']
    ])
    expect(view.ownMcp).toEqual([{ name: 'local', fingerprint: mcpFingerprint(space.mcp[0]!.config), approved: false }])
    expect(view.optOuts.mcp).toEqual(['github'])
    expect(view.claudeMd).toEqual([{ from: { kind: 'machine' }, fromName: null, lines: 1 }])
  })
})

describe('«Nuevos agentes» y flags', () => {
  it('el settings del repo gana a «Nuevos agentes» y entonces no se pasa el flag; el diálogo manda sobre todo', () => {
    const repo = snap('C:\\dev\\app', {
      settings: [{ model: 'sonnet', effortLevel: 'low', env: { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '7' } }]
    })
    const resolved = resolveCascade(
      input({ repo, agentDefaults: { machine: DEFAULT_AGENT_DEFAULTS, space: { permissionMode: 'plan' }, repo: null, dialog: null } })
    ).agentDefaults
    expect(resolved.origin.model).toBe('repoFile')
    expect(resolved.origin.permissionMode).toBe('space')
    const flags = launchFlags(resolved)
    expect(flags).toMatchObject({ model: null, effort: null, permissionMode: 'plan', orchestrate: true })
    expect(flags.defaults.maxConcurrentSubagents).toBeNull()
    expect(flags.defaults.instructions).toBe(DEFAULT_AGENT_DEFAULTS.instructions)

    const dialog = resolveCascade(
      input({ repo, agentDefaults: { machine: DEFAULT_AGENT_DEFAULTS, space: null, repo: null, dialog: { model: 'opus', orchestrate: false } } })
    ).agentDefaults
    expect(launchFlags(dialog)).toMatchObject({ model: 'opus', effort: null, orchestrate: false })
  })

  it('sin settings en el repo: los valores del equipo, del space y del repo, por campo', () => {
    const resolved = resolveCascade(
      input({
        agentDefaults: {
          machine: { ...DEFAULT_AGENT_DEFAULTS, model: null },
          space: { effort: 'max', maxSpawnDepth: 2 },
          repo: { effort: 'low' },
          dialog: null
        }
      })
    ).agentDefaults
    const flags = launchFlags(resolved)
    expect(flags).toMatchObject({ model: null, effort: 'low', permissionMode: null })
    expect(flags.defaults).toMatchObject({ maxConcurrentSubagents: 3, maxSpawnDepth: 2 })
    expect(resolved.origin).toMatchObject({ model: 'machine', effort: 'repo', maxSpawnDepth: 'space' })
  })

  describe('el settings del equipo y del space', () => {
    const MACHINE_ROOT = 'C:\\u\\cascade\\equipo'
    const SPACE_ROOT = 'C:\\dev\\self'
    const machine = snap(MACHINE_ROOT, { settings: [{ model: 'sonnet', permissions: { defaultMode: 'plan' } }] })
    const space = snap(SPACE_ROOT, { settings: [{ effortLevel: 'low', env: { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '4' } }] })
    const spaceOf = (files: LevelSnapshot): CascadeInput['space'] => ({ spaceId: SPACE_ID, name: 'self', files, containsRepo: true })
    const withSpace = (agentDefaults: CascadeInput['agentDefaults'], repo = snap('C:\\dev\\self\\app')) =>
      resolveCascade(input({ machine, space: spaceOf(space), repo, agentDefaults }))

    it('cuenta justo encima de «Nuevos agentes» de su nivel; con ese origen no hay flag: el valor va en --settings', () => {
      const { agentDefaults, launch, view } = withSpace({
        machine: DEFAULT_AGENT_DEFAULTS,
        space: { effort: 'max', maxSpawnDepth: 2 },
        repo: null,
        dialog: null
      })
      expect(agentDefaults.value).toMatchObject({ model: 'sonnet', permissionMode: 'plan', effort: 'low', maxSpawnDepth: 4 })
      expect(agentDefaults.origin).toMatchObject({
        model: 'machineFile',
        permissionMode: 'machineFile',
        effort: 'spaceFile',
        maxSpawnDepth: 'spaceFile',
        maxConcurrentSubagents: 'machine'
      })
      expect(view.agentDefaults.origin).toMatchObject({ model: 'machineFile', effort: 'spaceFile' })
      expect(launch.settings).toEqual({
        model: 'sonnet',
        effortLevel: 'low',
        permissions: { defaultMode: 'plan' },
        env: { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '4' }
      })
      const flags = launchFlags(agentDefaults, launch.settings)
      expect(flags).toMatchObject({ model: null, effort: null, permissionMode: null })
      expect(flags.defaults).toMatchObject({ maxSpawnDepth: null, maxConcurrentSubagents: DEFAULT_AGENT_DEFAULTS.maxConcurrentSubagents })
    })

    it('lo fijado en un nivel más bajo manda sobre el settings de encima, y entonces va el flag', () => {
      const { agentDefaults, launch } = withSpace({
        machine: DEFAULT_AGENT_DEFAULTS,
        space: { model: 'haiku' },
        repo: { effort: 'medium' },
        dialog: null
      })
      expect(agentDefaults.origin).toMatchObject({ model: 'space', effort: 'repo', permissionMode: 'machineFile' })
      expect(launchFlags(agentDefaults, launch.settings)).toMatchObject({ model: 'haiku', effort: 'medium', permissionMode: null })
      // Y el settings del repo, sobre todo lo de encima (sin flag y sin el heredado en --settings).
      const repoSets = withSpace(
        { machine: DEFAULT_AGENT_DEFAULTS, space: { model: 'haiku' }, repo: null, dialog: null },
        snap('C:\\dev\\self\\app', { settings: [{ model: 'fable' }] })
      )
      expect(repoSets.agentDefaults.origin.model).toBe('repoFile')
      expect(repoSets.launch.settings).not.toHaveProperty('model')
      expect(launchFlags(repoSets.agentDefaults, repoSets.launch.settings).model).toBeNull()
    })

    it('`auto` y `bypassPermissions` del equipo o del space no cuentan, como desde un repo', () => {
      const bypass = resolveCascade(
        input({
          machine: snap(MACHINE_ROOT, { settings: [{ permissions: { defaultMode: 'bypassPermissions' } }] }),
          space: spaceOf(snap(SPACE_ROOT, { settings: [{ permissions: { defaultMode: 'auto' } }] })),
          agentDefaults: {
            machine: { ...DEFAULT_AGENT_DEFAULTS, permissionMode: 'acceptEdits' },
            space: null,
            repo: null,
            dialog: null
          }
        })
      )
      expect(bypass.agentDefaults.origin.permissionMode).toBe('machine')
      expect(launchFlags(bypass.agentDefaults, bypass.launch.settings).permissionMode).toBe('acceptEdits')
    })

    it('si no va en --settings (el repo define la clave aunque no valga), se pasa el flag', () => {
      // `bypassPermissions` no vale desde el repo, pero el repo define `defaultMode`: se quita del heredado.
      const { agentDefaults, launch } = resolveCascade(
        input({
          space: spaceOf(snap(SPACE_ROOT, { settings: [{ permissions: { defaultMode: 'plan' } }] })),
          repo: snap('C:\\dev\\self\\app', { settings: [{ permissions: { defaultMode: 'bypassPermissions' } }] })
        })
      )
      expect(agentDefaults.origin.permissionMode).toBe('spaceFile')
      expect(launch.settings).toEqual({})
      expect(launchFlags(agentDefaults, launch.settings).permissionMode).toBe('plan')
      // Sin lo heredado a mano, se da por hecho que va en él.
      expect(launchFlags(agentDefaults).permissionMode).toBeNull()
    })
  })

  it('dialogLayer: solo lo que trae la petición', () => {
    expect(dialogLayer({})).toEqual({})
    expect(dialogLayer({ model: 'opus', orchestrate: false })).toEqual({ model: 'opus', orchestrate: false })
    expect(dialogLayer({ effort: 'high', permissionMode: 'plan' })).toEqual({ effort: 'high', permissionMode: 'plan' })
  })
})
