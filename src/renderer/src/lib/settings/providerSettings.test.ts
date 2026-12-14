// Ajustes por IA en la interfaz: secciones por nivel y por IA, chips, aviso de «Pasar a AGENTS.md», qué IAs tienen
// pestaña y los «Nuevos agentes» de Grok.
import { describe, expect, it } from 'vitest'
import { providerDefaultsView, type ConfigLevel } from '@shared/cascade'
import type { ConfigOverview } from '@shared/config'
import { CAP_CONFIG_LEVELS, CAP_PROVIDER_SETTINGS } from '@shared/protocol'
import type { AccountInfo, AccountsState, HostInfo } from '@shared/types'
import {
  editProviderDraft,
  isEmptyProviderChange,
  providerDraftChange,
  providerDraftFromView,
  providerFieldState,
  providerLaunchChoices,
  providerSaveAsDefault,
  resetProviderField
} from './providerDefaults'
import {
  claudeMdIsBridge,
  levelSectionGroups,
  levelSections,
  sectionLabel,
  sectionReaders,
  sectionStatus,
  showMigrateNotice
} from './sections'
import { machineProviderSettings, settingsProviders } from './settingsProviders'

const both = { levels: true, local: true, providerSettings: true, providers: ['claude', 'grok'] as const }

describe('secciones por IA', () => {
  it('sin ajustes por IA, las de siempre y sin grupos', () => {
    const groups = levelSectionGroups('repo', { levels: true, local: true, providerSettings: false, providers: ['grok'] })
    expect(groups).toHaveLength(1)
    expect(groups[0].id).toBeNull()
    expect(groups[0].sections[0]).toBe('claudeMd')
    expect(levelSections('repo', { levels: false, local: true, providerSettings: true })[0]).toBe('claudeMd')
  })

  it('con ellos: «Común» con Instrucciones la primera y un grupo por IA', () => {
    const groups = levelSectionGroups('repo', both)
    expect(groups.map((g) => g.id)).toEqual(['common', 'claude', 'grok'])
    expect(groups[0].sections).toEqual(['instructions', 'account', 'skills', 'mcp', 'hooks'])
    expect(groups[1].sections).toEqual(['claudeMd', 'newAgents', 'limits', 'orchestrator', 'agents'])
    expect(groups[2].sections).toEqual(['grokNewAgents', 'grokAgents'])
  })

  it('por nivel: Límites y subagentes de Grok solo en el repo; Cuenta solo en esta máquina', () => {
    const space = levelSections('space', { ...both, local: false })
    expect(space).not.toContain('limits')
    expect(space).not.toContain('grokAgents')
    expect(space).not.toContain('account')
    expect(space).toContain('grokNewAgents')
    expect(levelSections('machine', both)).toContain('account')
  })

  it('solo las IAs que tienes; sin ninguna, Claude', () => {
    expect(levelSectionGroups('repo', { ...both, providers: ['grok'] }).map((g) => g.id)).toEqual(['common', 'grok'])
    expect(levelSectionGroups('repo', { ...both, providers: [] }).map((g) => g.id)).toEqual(['common', 'claude'])
  })

  it('los agentes de Claude se llaman «Subagentes» en los grupos', () => {
    expect(sectionLabel('agents', true)).toBe('Subagentes')
    expect(sectionLabel('agents', false)).toBe('Agentes')
  })
})

describe('chips', () => {
  it('las comunes, con las IAs que tienes y la nota de Grok en el tooltip', () => {
    const readers = sectionReaders('hooks', ['claude', 'grok'])
    expect(readers.map((r) => r.provider)).toEqual(['claude', 'grok'])
    expect(readers[0].tip).toBe('Lo lee Claude Code')
    expect(readers[1].tip).toMatch(/^Grok: Con diferencias/)
    expect(sectionReaders('instructions', ['claude']).map((r) => r.provider)).toEqual(['claude'])
  })

  it('ninguna en las que no son comunes', () => {
    expect(sectionReaders('agents', ['claude', 'grok'])).toEqual([])
    expect(sectionReaders('account', ['claude', 'grok'])).toEqual([])
  })
})

const overview = (instructions?: ConfigOverview['instructions']): ConfigOverview =>
  ({
    claudeMd: [{ file: 'CLAUDE.md', exists: true }],
    settings: [],
    agents: [],
    skills: [],
    mcp: { exists: false, error: null, servers: [] },
    orchestrator: null,
    hooks: [],
    disabledHooks: [],
    ...(instructions ? { instructions } : {})
  }) as unknown as ConfigOverview

describe('«Pasar a AGENTS.md»', () => {
  it('el aviso sale solo con un CLAUDE.md propio (canMigrate)', () => {
    expect(showMigrateNotice(overview({ agentsMd: false, claudeMdIsBridge: false, canMigrate: true }))).toBe(true)
    expect(showMigrateNotice(overview({ agentsMd: true, claudeMdIsBridge: true, canMigrate: false }))).toBe(false)
    expect(showMigrateNotice(overview())).toBe(false)
    expect(showMigrateNotice(null)).toBe(false)
  })

  it('el puente se dice en corto en CLAUDE.md y el estado de Instrucciones', () => {
    const bridged = overview({ agentsMd: true, claudeMdIsBridge: true, canMigrate: false })
    expect(claudeMdIsBridge(bridged)).toBe(true)
    expect(sectionStatus('claudeMd', bridged).text).toBe('remite a AGENTS.md')
    expect(sectionStatus('instructions', bridged)).toEqual({ text: 'AGENTS.md ✓', tone: 'ok' })
    const pending = overview({ agentsMd: false, claudeMdIsBridge: false, canMigrate: true })
    expect(sectionStatus('instructions', pending).text).toBe('solo en CLAUDE.md')
    expect(sectionStatus('instructions', pending, { inherited: 1 }).text).toBe('solo en CLAUDE.md · 1 heredado')
  })
})

describe('qué IAs tienen pestaña', () => {
  const host: HostInfo = {
    platform: 'win32',
    appVersion: '1.4.0',
    claudePath: 'C:\\claude.exe',
    claudeVersion: '2.1',
    providers: [
      { id: 'claude', version: '2.1', path: 'C:\\claude.exe' },
      { id: 'grok', version: null, path: null }
    ]
  }
  const account = (over: Partial<AccountInfo>): AccountInfo => ({
    id: 'a',
    name: 'a',
    provider: 'claude',
    primary: false,
    auth: null,
    limits: null,
    agents: 0,
    login: null,
    ...over
  })
  const state = (accounts: AccountInfo[]): AccountsState => ({
    accounts,
    defaultAccountId: accounts[0]?.id ?? '',
    spaceAccounts: {},
    repoAccounts: {},
    authOverrides: [],
    versionWarning: null
  })

  it('su CLI está o usas alguna de sus cuentas', () => {
    expect(settingsProviders(host, null)).toEqual(['claude'])
    expect(settingsProviders(host, state([account({ id: 'g', provider: 'grok' })]))).toEqual(['claude', 'grok'])
    const noClaude = { ...host, claudePath: null, providers: [{ id: 'claude' as const, version: null, path: null }] }
    expect(settingsProviders(noClaude, state([account({ id: 'g', provider: 'grok' })]))).toEqual(['grok'])
  })

  it('sin saber nada, Claude', () => {
    expect(settingsProviders(null, null)).toEqual(['claude'])
  })

  it('la capacidad del anfitrión', () => {
    const machines = [
      { machineId: 'm1', hostCaps: [CAP_CONFIG_LEVELS, CAP_PROVIDER_SETTINGS] },
      { machineId: 'm2', hostCaps: [CAP_CONFIG_LEVELS] }
    ]
    expect(machineProviderSettings(machines, 'm1')).toBe(true)
    expect(machineProviderSettings(machines, 'm2')).toBe(false)
    expect(machineProviderSettings(machines, 'x')).toBe(false)
  })
})

describe('«Nuevos agentes» de Grok', () => {
  const repo: ConfigLevel = { kind: 'repo', projectPath: 'C:\\dev\\x' }
  const machine: ConfigLevel = { kind: 'machine' }
  const layers = { machine: { model: 'grok-4.5', effort: 'low' as const }, space: { effort: 'high' as const }, repo: {} }

  it('el borrador parte de lo resuelto; editar fija el campo aquí y ↺ lo devuelve al heredado', () => {
    const view = providerDefaultsView('grok', repo, layers, 'self')
    const draft = providerDraftFromView(view)
    expect(draft.form).toEqual({ model: 'grok-4.5', effort: 'high', permissionMode: '' })
    expect(draft.own).toEqual([])
    expect(providerFieldState(view, draft, 'effort').origin).toBe('del space self')
    expect(providerFieldState(view, draft, 'permissionMode').origin).toBe('de Grok')
    expect(isEmptyProviderChange(providerDraftChange(view, draft))).toBe(true)

    const edited = editProviderDraft(draft, { permissionMode: 'plan' })
    expect(providerDraftChange(view, edited)).toEqual({ set: { permissionMode: 'plan' }, unset: [] })
    expect(providerFieldState(view, edited, 'permissionMode').resetTip).toMatch(/^Usar el heredado/)
    const reset = resetProviderField(view, edited, 'permissionMode')
    expect(reset.form.permissionMode).toBe('')
    expect(isEmptyProviderChange(providerDraftChange(view, reset))).toBe(true)
  })

  it('quitar lo propio de un nivel lo devuelve a heredarse', () => {
    const view = providerDefaultsView('grok', repo, { ...layers, repo: { model: 'grok-x' } })
    const draft = resetProviderField(view, providerDraftFromView(view), 'model')
    expect(providerDraftChange(view, draft)).toEqual({ set: {}, unset: ['model'] })
  })

  it('en la máquina, ↺ solo si no es ya lo de su CLI', () => {
    const view = providerDefaultsView('grok', machine, layers)
    const draft = providerDraftFromView(view)
    expect(providerFieldState(view, draft, 'model').resetTip).toBe('Usar el de Grok')
    const cleared = editProviderDraft(draft, { model: '' })
    expect(providerFieldState(view, cleared, 'model').resetTip).toBeNull()
  })

  it('el diálogo: lo resuelto sin lo que su catálogo no admite; «predeterminado», los tres en la máquina', () => {
    expect(providerLaunchChoices('grok', { model: ' grok-4.5 ', effort: 'high', permissionMode: 'acceptEdits' })).toEqual({
      model: 'grok-4.5',
      effort: 'high',
      permissionMode: null
    })
    expect(providerSaveAsDefault({ model: '', effort: null, permissionMode: 'plan' })).toEqual({
      set: { model: null, effort: null, permissionMode: 'plan' },
      unset: []
    })
  })
})
