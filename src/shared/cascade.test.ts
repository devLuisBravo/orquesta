import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  agentDefaultsView,
  applyAgentDefaultsChange,
  canonicalJson,
  cascadeItemName,
  AGENT_DEFAULTS_ORIGINS,
  hasConfigLevels,
  inheritedKinds,
  isSettingsFileOrigin,
  LEVEL_SETTINGS_LOCAL_MESSAGE,
  levelEditError,
  levelKey,
  levelRank,
  levelRefError,
  parseLevelKey,
  repoFileDefaults,
  resolveAgentDefaults,
  sameLevel,
  type ConfigLevel
} from './cascade'
import { HOST_INVOKE } from './ipc'
import { CAP_CONFIG_LEVELS } from './protocol'
import { AgentDefaultsChangeSchema, ConfigLevelSchema, hostInvokeArgSchemas } from './schemas'
import { AGENT_DEFAULTS_KEYS, DEFAULT_AGENT_DEFAULTS, type AgentDefaults, type AgentDefaultsKey } from './types'

const SPACE_ID = 'aaaaaaaa-2222-4333-8444-555555555555'
const REPO = 'C:\\dev\\self\\orquesta'
const FINGERPRINT = 'a'.repeat(64)

const machine: ConfigLevel = { kind: 'machine' }
const space: ConfigLevel = { kind: 'space', spaceId: SPACE_ID }
const repo: ConfigLevel = { kind: 'repo', projectPath: REPO }

describe('niveles', () => {
  it('AGENT_DEFAULTS_KEYS son exactamente los campos de AgentDefaults', () => {
    expect([...AGENT_DEFAULTS_KEYS].sort()).toEqual(Object.keys(DEFAULT_AGENT_DEFAULTS).sort())
    expectTypeOf<AgentDefaultsKey>().toEqualTypeOf<keyof AgentDefaults>()
  })

  it('levelKey y parseLevelKey van y vuelven', () => {
    expect(levelKey(machine)).toBe('machine')
    expect(levelKey(space)).toBe(`space:${SPACE_ID}`)
    expect(levelKey(repo)).toBe(`repo:${REPO}`)
    for (const level of [machine, space, repo]) expect(parseLevelKey(levelKey(level))).toEqual(level)
    for (const bad of ['', 'space:', 'repo:', 'equipo', 'Machine']) expect(parseLevelKey(bad)).toBeNull()
  })

  it('sameLevel: las rutas con la comparación que se le pase', () => {
    const lower = { kind: 'repo', projectPath: REPO.toLowerCase() } as const
    expect(sameLevel(repo, lower)).toBe(false)
    expect(sameLevel(repo, lower, (a, b) => a.toLowerCase() === b.toLowerCase())).toBe(true)
    expect(sameLevel(machine, { kind: 'machine' })).toBe(true)
    expect(sameLevel(space, { kind: 'space', spaceId: SPACE_ID })).toBe(true)
    expect(sameLevel(space, { kind: 'space', spaceId: 'bbbbbbbb-2222-4333-8444-555555555555' })).toBe(false)
    expect(sameLevel(space, machine)).toBe(false)
    expect(sameLevel(repo, space)).toBe(false)
  })

  it('manda el más bajo y cada uno hereda de los de encima, del más cercano al más lejano', () => {
    expect(levelRank('repo')).toBeGreaterThan(levelRank('space'))
    expect(levelRank('space')).toBeGreaterThan(levelRank('machine'))
    expect(inheritedKinds('repo')).toEqual(['space', 'machine'])
    expect(inheritedKinds('space')).toEqual(['machine'])
    expect(inheritedKinds('machine')).toEqual([])
  })

  it('hasConfigLevels: solo con la capacidad en el welcome', () => {
    expect(hasConfigLevels([CAP_CONFIG_LEVELS])).toBe(true)
    expect(hasConfigLevels(['otra', CAP_CONFIG_LEVELS])).toBe(true)
    expect(hasConfigLevels([])).toBe(false)
    expect(hasConfigLevels(undefined)).toBe(false)
    expect(hasConfigLevels(null)).toBe(false)
  })
})

describe('qué hay en cada nivel', () => {
  it('fuera del repo, solo CLAUDE.md y el settings compartido', () => {
    for (const kind of ['machine', 'space'] as const) {
      expect(levelRefError(kind, { kind: 'claudeMd', file: 'CLAUDE.md' })).toBeNull()
      expect(levelRefError(kind, { kind: 'claudeMd', file: 'CLAUDE.local.md' })).toMatch(/solo existe en un repo/)
      expect(levelRefError(kind, { kind: 'claudeMd', file: '.claude/CLAUDE.md' })).toMatch(/solo existe en un repo/)
      expect(levelRefError(kind, { kind: 'settings', scope: 'shared' })).toBeNull()
      expect(levelRefError(kind, { kind: 'settings', scope: 'local' })).toBe(LEVEL_SETTINGS_LOCAL_MESSAGE)
      expect(levelRefError(kind, { kind: 'agent', file: 'revisor' })).toBeNull()
      expect(levelRefError(kind, { kind: 'mcp' })).toBeNull()
    }
    expect(levelRefError('repo', { kind: 'claudeMd', file: 'CLAUDE.local.md' })).toBeNull()
    expect(levelRefError('repo', { kind: 'settings', scope: 'local' })).toBeNull()
  })

  it('levelEditError: los cambios que tocan un archivo que el nivel no tiene', () => {
    const hook = { type: 'command', command: 'echo' } as const
    expect(levelEditError('space', { kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.local.md' }, content: '' })).not.toBeNull()
    expect(levelEditError('space', { kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.md' }, content: '' })).toBeNull()
    expect(levelEditError('machine', { kind: 'settingsSet', scope: 'local', changes: [{ path: ['model'], value: 'opus' }] })).toBe(
      LEVEL_SETTINGS_LOCAL_MESSAGE
    )
    expect(levelEditError('machine', { kind: 'hookAdd', scope: 'local', event: 'Stop', matcher: '', hook })).toBe(
      LEVEL_SETTINGS_LOCAL_MESSAGE
    )
    expect(levelEditError('machine', { kind: 'hookAdd', scope: 'shared', event: 'Stop', matcher: '', hook })).toBeNull()
    expect(levelEditError('repo', { kind: 'hookDisable', scope: 'local', event: 'Stop', groupIndex: 0, hookIndex: 0 })).toBeNull()
    expect(levelEditError('space', { kind: 'mcpSet', name: 'docs', server: null })).toBeNull()
  })
})

describe('lo heredado', () => {
  it('cascadeItemName: el name del frontmatter o, sin él, el archivo o la carpeta', () => {
    expect(cascadeItemName({ name: 'revisor', file: 'revisor-v2' })).toBe('revisor')
    expect(cascadeItemName({ name: null, file: 'revisor-v2' })).toBe('revisor-v2')
    expect(cascadeItemName({ name: '  ', dir: 'deploy' })).toBe('deploy')
    expect(cascadeItemName({ name: ' publicar ', dir: 'deploy' })).toBe('publicar')
  })

  it('canonicalJson: el mismo texto sea cual sea el orden de las claves', () => {
    const a = canonicalJson({ type: 'stdio', command: 'npx', args: ['-y', 'srv'], env: { B: '2', A: '1' } })
    const b = canonicalJson({ env: { A: '1', B: '2' }, args: ['-y', 'srv'], command: 'npx', type: 'stdio' })
    expect(a).toBe(b)
    expect(a).toBe('{"args":["-y","srv"],"command":"npx","env":{"A":"1","B":"2"},"type":"stdio"}')
    // El orden de las listas sí cuenta.
    expect(canonicalJson(['b', 'a'])).not.toBe(canonicalJson(['a', 'b']))
    expect(canonicalJson({ n: 1, t: true, z: null, s: 'é"' })).toBe('{"n":1,"s":"é\\"","t":true,"z":null}')
  })
})

describe('«Nuevos agentes» en cascada', () => {
  it('sin capas, los de fábrica', () => {
    const { value, origin } = resolveAgentDefaults({})
    expect(value).toEqual(DEFAULT_AGENT_DEFAULTS)
    expect(Object.values(origin).every((o) => o === 'factory')).toBe(true)
  })

  it('campo a campo, manda la capa más baja; null es un valor y undefined no fija nada', () => {
    const { value, origin } = resolveAgentDefaults({
      machine: { ...DEFAULT_AGENT_DEFAULTS, model: 'opus', effort: 'high', maxConcurrentSubagents: 3 },
      space: { model: 'sonnet', summary: false },
      repo: { model: null, effort: undefined },
      repoFile: { effort: 'low' },
      dialog: { permissionMode: 'plan' }
    })
    expect(value).toMatchObject({ model: null, effort: 'low', summary: false, permissionMode: 'plan', maxConcurrentSubagents: 3 })
    expect(origin).toMatchObject({
      model: 'repo',
      effort: 'repoFile',
      summary: 'space',
      permissionMode: 'dialog',
      maxConcurrentSubagents: 'machine',
      isolation: 'machine'
    })
  })

  it('el settings de cada nivel va justo encima de lo fijado en él y por debajo del nivel de abajo', () => {
    const { value, origin } = resolveAgentDefaults({
      machine: { ...DEFAULT_AGENT_DEFAULTS, model: 'opus', effort: 'high', permissionMode: 'acceptEdits' },
      machineFile: { model: 'sonnet', effort: 'low', permissionMode: 'plan', maxSpawnDepth: 4 },
      space: { model: 'haiku', maxSpawnDepth: 2 },
      spaceFile: { maxSpawnDepth: 5 },
      repo: { effort: 'max' }
    })
    expect(value).toMatchObject({ model: 'haiku', effort: 'max', permissionMode: 'plan', maxSpawnDepth: 5 })
    expect(origin).toMatchObject({ model: 'space', effort: 'repo', permissionMode: 'machineFile', maxSpawnDepth: 'spaceFile' })
    // El settings de un nivel pierde con lo fijado en uno más bajo, y gana a lo fijado en el suyo.
    expect(resolveAgentDefaults({ spaceFile: { model: 'a' }, repo: { model: 'b' } }).origin.model).toBe('repo')
    expect(resolveAgentDefaults({ space: { model: 'a' }, spaceFile: { model: 'b' } }).origin.model).toBe('spaceFile')
  })

  it('isSettingsFileOrigin: solo los settings de cada nivel', () => {
    expect(AGENT_DEFAULTS_ORIGINS.filter(isSettingsFileOrigin)).toEqual(['repoFile', 'spaceFile', 'machineFile'])
  })

  it('applyAgentDefaultsChange: fija, quita y descarta lo desconocido', () => {
    const own = { model: 'sonnet', summary: false, raro: 1 } as Partial<AgentDefaults>
    expect(applyAgentDefaultsChange(own, { set: { effort: 'max' }, unset: ['summary'] })).toEqual({ model: 'sonnet', effort: 'max' })
    expect(applyAgentDefaultsChange(own, { set: { model: null }, unset: [] })).toEqual({ model: null, summary: false })
    // En el equipo, quitar = el de fábrica.
    const machineNext = applyAgentDefaultsChange({ ...DEFAULT_AGENT_DEFAULTS, model: 'haiku' }, { set: {}, unset: ['model'] })
    expect(resolveAgentDefaults({ machine: machineNext }).value.model).toBe(DEFAULT_AGENT_DEFAULTS.model)
  })

  it('agentDefaultsView: lo propio, lo resuelto y lo heredado de cada nivel', () => {
    const layers = {
      machine: { ...DEFAULT_AGENT_DEFAULTS, model: 'opus' },
      space: { model: 'sonnet', effort: 'medium' as const },
      repo: { effort: 'max' as const },
      repoFile: { model: 'haiku' },
      dialog: { model: 'fable' }
    }

    const m = agentDefaultsView(machine, layers, 'self')
    expect(m.own).toEqual(layers.machine)
    expect(m.resolved.model).toBe('opus')
    expect(m.origin.model).toBe('machine')
    expect(m.inherited).toEqual(DEFAULT_AGENT_DEFAULTS)
    expect(m.inheritedOrigin.model).toBe('factory')
    expect(m.spaceName).toBeNull()

    const s = agentDefaultsView(space, layers, 'self')
    expect(s.own).toEqual({ model: 'sonnet', effort: 'medium' })
    expect(s.resolved).toMatchObject({ model: 'sonnet', effort: 'medium' })
    expect(s.inherited).toMatchObject({ model: 'opus', effort: DEFAULT_AGENT_DEFAULTS.effort })
    expect(s.inheritedOrigin.model).toBe('machine')
    expect(s.spaceName).toBe('self')

    // En el repo cuentan sus settings (ganan a su parche); el diálogo nunca entra en una vista.
    const r = agentDefaultsView(repo, layers, 'self')
    expect(r.own).toEqual({ effort: 'max' })
    expect(r.resolved).toMatchObject({ model: 'haiku', effort: 'max' })
    expect(r.origin).toMatchObject({ model: 'repoFile', effort: 'repo' })
    expect(r.inherited).toMatchObject({ model: 'haiku', effort: 'medium' })
    expect(r.inheritedOrigin).toMatchObject({ model: 'repoFile', effort: 'space' })
  })

  it('agentDefaultsView: el settings de cada nivel cuenta en él y en los de debajo', () => {
    const layers = {
      machine: { ...DEFAULT_AGENT_DEFAULTS, model: 'opus', effort: 'high' as const },
      machineFile: { model: 'sonnet' },
      space: { effort: 'medium' as const },
      spaceFile: { effort: 'low' as const, permissionMode: 'plan' as const },
      repo: { model: 'haiku' },
      dialog: { effort: 'max' as const }
    }

    // En el equipo, su settings manda sobre lo fijado en él, y sigue ahí al volver al de fábrica.
    const m = agentDefaultsView(machine, layers)
    expect(m.resolved).toMatchObject({ model: 'sonnet', effort: 'high' })
    expect(m.origin).toMatchObject({ model: 'machineFile', effort: 'machine' })
    expect(m.inherited).toMatchObject({ model: 'sonnet', effort: DEFAULT_AGENT_DEFAULTS.effort })
    expect(m.inheritedOrigin).toMatchObject({ model: 'machineFile', effort: 'factory' })

    const s = agentDefaultsView(space, layers, 'self')
    expect(s.own).toEqual({ effort: 'medium' })
    expect(s.resolved).toMatchObject({ model: 'sonnet', effort: 'low', permissionMode: 'plan' })
    expect(s.origin).toMatchObject({ model: 'machineFile', effort: 'spaceFile', permissionMode: 'spaceFile' })

    // En el repo, lo suyo manda sobre el settings de encima; el diálogo no entra.
    const r = agentDefaultsView(repo, layers, 'self')
    expect(r.resolved).toMatchObject({ model: 'haiku', effort: 'low' })
    expect(r.origin).toMatchObject({ model: 'repo', effort: 'spaceFile' })
    expect(r.inherited.model).toBe('sonnet')
    expect(r.inheritedOrigin.model).toBe('machineFile')
  })

  it('repoFileDefaults: model, effortLevel, defaultMode y las variables de subagentes; manda settings.local.json', () => {
    const shared = {
      model: 'sonnet',
      effortLevel: 'medium',
      permissions: { defaultMode: 'acceptEdits', allow: ['Bash(npm test)'] },
      env: { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '5', OTRA: 'x' }
    }
    const local = { model: 'claude-opus-5-5', env: { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: 2, CLAUDE_CODE_SUBAGENT_MODEL: 'haiku' } }
    expect(repoFileDefaults([shared, local])).toEqual({
      model: 'claude-opus-5-5',
      effort: 'medium',
      permissionMode: 'acceptEdits',
      maxConcurrentSubagents: 5,
      maxSpawnDepth: 2,
      subagentModel: 'haiku'
    })
    expect(repoFileDefaults([null, undefined, 7, 'texto', []])).toEqual({})
    expect(repoFileDefaults([{ permissions: { allow: [] }, env: {} }])).toEqual({})
  })

  it('repoFileDefaults: lo que el repo define y no se entiende queda en null (lo decide Claude Code)', () => {
    expect(
      repoFileDefaults([
        {
          model: '  ',
          effortLevel: 'ultra',
          permissions: { defaultMode: 'nuevo-modo' },
          env: {
            CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: 'muchos',
            CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '0',
            CLAUDE_CODE_SUBAGENT_MODEL: 'inherit'
          }
        }
      ])
    ).toEqual({
      model: null,
      effort: null,
      permissionMode: null,
      maxConcurrentSubagents: null,
      maxSpawnDepth: null,
      subagentModel: null
    })
  })

  it('repoFileDefaults: `auto` y `bypassPermissions` no valen desde un repo y no cuentan', () => {
    expect(repoFileDefaults([{ permissions: { defaultMode: 'auto' } }])).toEqual({})
    expect(repoFileDefaults([{ permissions: { defaultMode: 'bypassPermissions' } }])).toEqual({})
    // El de settings.json se queda si el local trae uno que no vale.
    expect(
      repoFileDefaults([{ permissions: { defaultMode: 'plan' } }, { permissions: { defaultMode: 'bypassPermissions' } }])
    ).toEqual({ permissionMode: 'plan' })
  })
})

describe('esquemas de los canales de niveles', () => {
  it('ConfigLevelSchema: cada nivel con lo suyo y nada más (nunca una ruta suelta)', () => {
    for (const level of [machine, space, repo]) expect(ConfigLevelSchema.safeParse(level).success).toBe(true)
    for (const bad of [
      { kind: 'machine', path: 'C:\\Users' },
      { kind: 'space', spaceId: 'no-uuid' },
      { kind: 'space', spaceId: SPACE_ID, path: 'C:\\dev' },
      { kind: 'repo', projectPath: '' },
      { kind: 'repo', projectPath: 'C:\\dev\nmal' },
      { kind: 'equipo' },
      null
    ]) {
      expect(ConfigLevelSchema.safeParse(bad).success).toBe(false)
    }
  })

  it('«No usar aquí» solo en un space o un repo, y un hook solo por su huella', () => {
    const optOut = hostInvokeArgSchemas[HOST_INVOKE.cascadeSetOptOut]
    expect(optOut.safeParse([space, 'skills', 'deploy', true]).success).toBe(true)
    expect(optOut.safeParse([repo, 'hooks', FINGERPRINT, false]).success).toBe(true)
    expect(optOut.safeParse([machine, 'skills', 'deploy', true]).success).toBe(false)
    expect(optOut.safeParse([repo, 'hooks', 'echo hola', true]).success).toBe(false)
    expect(optOut.safeParse([repo, 'otra', 'x', true]).success).toBe(false)
    expect(optOut.safeParse([repo, 'agents', '', true]).success).toBe(false)
  })

  it('aprobar un MCP solo en el equipo o un space, con una huella sha256', () => {
    const approve = hostInvokeArgSchemas[HOST_INVOKE.cascadeApproveMcp]
    expect(approve.safeParse([machine, 'docs', FINGERPRINT]).success).toBe(true)
    expect(approve.safeParse([space, 'docs', FINGERPRINT]).success).toBe(true)
    expect(approve.safeParse([repo, 'docs', FINGERPRINT]).success).toBe(false)
    expect(approve.safeParse([machine, 'docs', 'abc']).success).toBe(false)
    expect(approve.safeParse([machine, '../docs', FINGERPRINT]).success).toBe(false)
  })

  it('agent-defaults:set-level: campos válidos, nunca el mismo en set y unset, sin claves desconocidas', () => {
    expect(AgentDefaultsChangeSchema.safeParse({ set: { model: 'sonnet', effort: null }, unset: ['summary'] }).success).toBe(true)
    expect(AgentDefaultsChangeSchema.safeParse({ set: {}, unset: [] }).success).toBe(true)
    expect(AgentDefaultsChangeSchema.safeParse({ set: { model: 'sonnet' }, unset: ['model'] }).success).toBe(false)
    expect(AgentDefaultsChangeSchema.safeParse({ set: { raro: 1 }, unset: [] }).success).toBe(false)
    expect(AgentDefaultsChangeSchema.safeParse({ set: {}, unset: ['raro'] }).success).toBe(false)
    expect(AgentDefaultsChangeSchema.safeParse({ set: { maxSpawnDepth: 99 }, unset: [] }).success).toBe(false)
    expect(AgentDefaultsChangeSchema.safeParse({ set: {} }).success).toBe(false)
    const setLevel = hostInvokeArgSchemas[HOST_INVOKE.agentDefaultsSetLevel]
    expect(setLevel.safeParse([machine, { set: { isolation: 'always' }, unset: [] }]).success).toBe(true)
  })

  it('config:level-watch admite null (ninguno)', () => {
    expect(hostInvokeArgSchemas[HOST_INVOKE.configLevelWatch].safeParse([null]).success).toBe(true)
    expect(hostInvokeArgSchemas[HOST_INVOKE.configLevelWatch].safeParse([space]).success).toBe(true)
  })
})
