// Contrato de los ajustes por IA: qué lee cada proveedor, `AGENTS.md`, subagentes de Grok y «Nuevos agentes» por
// proveedor (`cascade.ts`), con sus esquemas.
import { describe, expect, it } from 'vitest'
import {
  applyProviderDefaultsChange,
  hasProviderSettings,
  LEVEL_GROK_AGENTS_MESSAGE,
  levelEditError,
  levelRefError,
  providerDefaultsError,
  providerDefaultsView,
  resolveProviderDefaults,
  type ConfigLevel
} from './cascade'
import { isAgentsMdBridge } from './config'
import { HOST_INVOKE } from './ipc'
import { CAP_PROVIDER_SETTINGS } from './protocol'
import { COMMON_SETTINGS_SURFACES, PROVIDER_INFO, providersReading, SETTINGS_SURFACES } from './providers'
import { ConfigEditSchema, ConfigFileRefSchema, hostInvokeArgSchemas } from './schemas'

const SPACE_ID = 'aaaaaaaa-2222-4333-8444-555555555555'
const repo: ConfigLevel = { kind: 'repo', projectPath: 'C:\\dev\\x' }
const space: ConfigLevel = { kind: 'space', spaceId: SPACE_ID }
const machine: ConfigLevel = { kind: 'machine' }

describe('settingsSurfaces', () => {
  it('lo común lo leen Claude y Grok; subagentes de cada uno; orquestador y límites, solo Claude', () => {
    for (const surface of COMMON_SETTINGS_SURFACES) expect(providersReading(surface)).toEqual(['claude', 'grok'])
    expect(PROVIDER_INFO.claude.settingsSurfaces.subagents?.files).toEqual(['.claude/agents'])
    expect(PROVIDER_INFO.grok.settingsSurfaces.subagents?.files).toEqual(['.grok/agents'])
    expect(providersReading('orchestrator')).toEqual(['claude'])
    expect(providersReading('limits')).toEqual(['claude'])
    expect(PROVIDER_INFO.grok.settingsSurfaces.instructions?.files).toContain('AGENTS.md')
    expect(PROVIDER_INFO.grok.settingsSurfaces.hooks?.note).toBeTruthy()
    expect(SETTINGS_SURFACES).toHaveLength(8)
  })
})

describe('AGENTS.md y subagentes de Grok', () => {
  it('isAgentsMdBridge: solo @AGENTS.md (o @./AGENTS.md) y líneas en blanco', () => {
    expect(isAgentsMdBridge('@AGENTS.md')).toBe(true)
    expect(isAgentsMdBridge('\uFEFF\r\n@./AGENTS.md\r\n\r\n')).toBe(true)
    expect(isAgentsMdBridge('')).toBe(false)
    expect(isAgentsMdBridge('@AGENTS.md\n# Más\n')).toBe(false)
  })

  it('AGENTS.md vale en todos los niveles; los subagentes de Grok, solo en el repo', () => {
    for (const kind of ['machine', 'space', 'repo'] as const) expect(levelRefError(kind, { kind: 'agentsMd' })).toBeNull()
    expect(levelRefError('repo', { kind: 'grokAgent', file: 'x' })).toBeNull()
    expect(levelRefError('space', { kind: 'grokAgent', file: 'x' })).toBe(LEVEL_GROK_AGENTS_MESSAGE)
    expect(levelEditError('machine', { kind: 'agentCopyToGrok', file: 'x' })).toBe(LEVEL_GROK_AGENTS_MESSAGE)
    expect(levelEditError('space', { kind: 'delete', ref: { kind: 'grokAgent', file: 'x' } })).toBe(LEVEL_GROK_AGENTS_MESSAGE)
    expect(levelEditError('machine', { kind: 'migrateToAgentsMd' })).toBeNull()
  })

  it('esquemas: las referencias y los cambios nuevos, sin rutas', () => {
    expect(ConfigFileRefSchema.safeParse({ kind: 'agentsMd' }).success).toBe(true)
    expect(ConfigFileRefSchema.safeParse({ kind: 'grokAgent', file: 'revisor' }).success).toBe(true)
    expect(ConfigFileRefSchema.safeParse({ kind: 'grokAgent', file: '../x' }).success).toBe(false)
    expect(ConfigEditSchema.safeParse({ kind: 'migrateToAgentsMd' }).success).toBe(true)
    expect(ConfigEditSchema.safeParse({ kind: 'agentCopyToGrok', file: 'a', overwrite: true }).success).toBe(true)
    expect(ConfigEditSchema.safeParse({ kind: 'agentCopyToGrok', file: 'a/b' }).success).toBe(false)
    expect(
      ConfigEditSchema.safeParse({ kind: 'grokAgentSave', file: 'a', frontmatter: { name: 'a' }, body: 'x' }).success
    ).toBe(true)
  })

  it('hasProviderSettings mira la capacidad del anfitrión', () => {
    expect(hasProviderSettings([CAP_PROVIDER_SETTINGS])).toBe(true)
    expect(hasProviderSettings(['config-levels'])).toBe(false)
    expect(hasProviderSettings(undefined)).toBe(false)
  })
})

describe('«Nuevos agentes» por proveedor', () => {
  it('manda el nivel más bajo y el diálogo; sin nada, lo de su CLI', () => {
    expect(resolveProviderDefaults({}).value).toEqual({ model: null, effort: null, permissionMode: null })
    const r = resolveProviderDefaults({
      machine: { model: 'grok-4.5', effort: 'low' },
      space: { effort: 'high' },
      repo: { permissionMode: 'plan', model: null },
      dialog: { effort: 'max' }
    })
    expect(r.value).toEqual({ model: null, effort: 'max', permissionMode: 'plan' })
    expect(r.origin).toEqual({ model: 'repo', effort: 'dialog', permissionMode: 'repo' })
  })

  it('cambios: fijar y quitar; la vista ignora lo de debajo', () => {
    expect(applyProviderDefaultsChange({ model: 'a', effort: 'low' }, { set: { effort: 'high' }, unset: ['model'] })).toEqual({
      effort: 'high'
    })
    const layers = { machine: { model: 'm' }, space: { model: 's' }, repo: { model: 'r' } }
    const view = providerDefaultsView('grok', space, layers, 'self')
    expect(view.own).toEqual({ model: 's' })
    expect(view.resolved.model).toBe('s')
    expect(view.inherited.model).toBe('m')
    expect(view.spaceName).toBe('self')
    expect(providerDefaultsView('grok', machine, layers).inheritedOrigin.model).toBe('cli')
    expect(providerDefaultsView('grok', repo, layers).origin.model).toBe('repo')
  })

  it('catálogos del proveedor: Grok no admite acceptEdits', () => {
    expect(providerDefaultsError('grok', { effort: 'minimal', permissionMode: 'bypassPermissions' })).toBeNull()
    expect(providerDefaultsError('grok', { permissionMode: 'acceptEdits' })).toMatch(/permisos/)
  })

  it('canales: nunca Claude', () => {
    const get = hostInvokeArgSchemas[HOST_INVOKE.providerDefaultsGetLevel]
    expect(get.safeParse(['grok', repo]).success).toBe(true)
    expect(get.safeParse(['claude', repo]).success).toBe(false)
    const set = hostInvokeArgSchemas[HOST_INVOKE.providerDefaultsSetLevel]
    expect(set.safeParse(['grok', machine, { set: { model: 'grok-4.5' }, unset: ['effort'] }]).success).toBe(true)
    expect(set.safeParse(['grok', machine, { set: { model: 'x' }, unset: ['model'] }]).success).toBe(false)
    expect(set.safeParse(['grok', machine, { set: { isolation: 'auto' }, unset: [] }]).success).toBe(false)
  })
})
