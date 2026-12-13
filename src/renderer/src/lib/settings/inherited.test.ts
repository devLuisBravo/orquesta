import { describe, expect, it } from 'vitest'
import { agentDefaultsView, emptyOptOuts, type CascadeView, type InheritedItem } from '@shared/cascade'
import type { ProjectConfigOverview } from '@shared/config'
import {
  copyFileEdit,
  copyHereBlock,
  copyMcpEdit,
  inheritedAgents,
  inheritedKey,
  inheritedLabel,
  inheritedOrchestrators,
  inheritedState,
  inheritedTip,
  optOutAction,
  pendingApproval,
  usedInheritedCount
} from './inherited'
import { inheritedCountOf, levelSectionStatus } from './levelStatus'
import { levelHasClaudeMd, levelSections, sectionOrDefault, sectionStatus } from './sections'

const base = { from: { kind: 'space', spaceId: 's1' } as const, fromName: 'self', overriddenBy: null, optedOutAt: null }
const agent = (file: string, extra: Partial<InheritedItem> = {}): InheritedItem =>
  ({
    ...base,
    section: 'agents',
    name: file,
    agent: { file, relPath: `.claude/agents/${file}.md`, name: file, description: null, model: null, error: null },
    ...extra
  }) as InheritedItem
const skill: InheritedItem = {
  ...base,
  from: { kind: 'machine' },
  fromName: null,
  section: 'skills',
  name: 'deploy',
  skill: { dir: 'deploy', relPath: '.claude/skills/deploy/SKILL.md', name: 'deploy', description: null, onlySkillMd: false, error: null }
}
const mcp: InheritedItem = {
  ...base,
  section: 'mcp',
  name: 'docs',
  server: { name: 'docs', kind: 'http', summary: 'https://x', config: { type: 'http', url: 'https://x' } },
  fingerprint: 'f'.repeat(64),
  approved: false
}
const hook: InheritedItem = {
  ...base,
  section: 'hooks',
  name: 'a'.repeat(64),
  hook: { scope: 'shared', event: 'Stop', groupIndex: 0, hookIndex: 0, matcher: '', hook: { type: 'prompt', prompt: 'x' } }
}

function view(inherited: InheritedItem[]): CascadeView {
  return {
    level: { kind: 'repo', projectPath: '/p' },
    claudeMd: [{ from: { kind: 'machine' }, fromName: null, lines: 12 }],
    settings: [],
    inherited,
    optOuts: emptyOptOuts(),
    ownMcp: [],
    agentDefaults: agentDefaultsView({ kind: 'repo', projectPath: '/p' }, {})
  }
}

describe('heredados', () => {
  it('estado: «No usar aquí» antes que sustituido', () => {
    expect(inheritedState({ overriddenBy: null, optedOutAt: null })).toBe('used')
    expect(inheritedState({ overriddenBy: 'repo', optedOutAt: null })).toBe('overridden')
    expect(inheritedState({ overriddenBy: 'repo', optedOutAt: 'space' })).toBe('optedOut')
  })

  it('texto discreto y tooltip', () => {
    expect(inheritedLabel(agent('revisor'))).toBe('heredado del space self')
    expect(inheritedLabel(skill)).toBe('heredado de la máquina')
    expect(inheritedTip(agent('revisor'), 'repo')).toBe('Heredado del space self. Se edita allí.')
    expect(inheritedTip(agent('revisor', { overriddenBy: 'repo' }), 'repo')).toBe(
      'Heredado del space self. Lo sustituye el del repo.'
    )
    expect(inheritedTip(agent('revisor', { optedOutAt: 'repo' }), 'repo')).toBe('Heredado del space self. No se usa aquí.')
    expect(inheritedTip(mcp, 'repo')).toContain('Pendiente de aprobar')
    expect(inheritedTip({ ...hook, overriddenBy: 'repo' }, 'repo')).toContain('Ya está igual más abajo')
  })

  it('«No usar aquí» / «Volver a usar» / nada', () => {
    const repo = { kind: 'repo', projectPath: '/p' } as const
    expect(optOutAction({ optedOutAt: null }, repo)).toEqual({ kind: 'off' })
    expect(optOutAction({ optedOutAt: 'repo' }, repo)).toEqual({ kind: 'on' })
    expect(optOutAction({ optedOutAt: 'space' }, repo).kind).toBe('none')
    expect(optOutAction({ optedOutAt: null }, { kind: 'machine' }).kind).toBe('none')
  })

  it('el orquestador va aparte y los pendientes no cuentan', () => {
    const v = view([agent('revisor'), agent('orquestador'), agent('viejo', { overriddenBy: 'repo' }), mcp, skill])
    expect(inheritedAgents(v).map((i) => i.name)).toEqual(['revisor', 'viejo'])
    expect(inheritedOrchestrators(v).map((i) => i.name)).toEqual(['orquestador'])
    expect(usedInheritedCount(v, 'agents')).toBe(1)
    expect(usedInheritedCount(v, 'mcp')).toBe(0)
    expect(usedInheritedCount(v, 'skills')).toBe(1)
    expect(pendingApproval(mcp)).toBe(true)
    expect(pendingApproval(skill)).toBe(false)
  })

  it('«Cambiar solo aquí»: qué se copia y cuándo no se puede', () => {
    expect(copyHereBlock(agent('revisor'))).toBeNull()
    expect(copyHereBlock(skill)).toContain('más archivos')
    expect(copyHereBlock(hook)).toContain('No es un hook de comando')
    const a = agent('revisor')
    if (a.section === 'agents') {
      expect(copyFileEdit(a, 'hola')).toEqual({ kind: 'text', ref: { kind: 'agent', file: 'revisor' }, content: 'hola' })
    }
    if (mcp.section === 'mcp') {
      expect(copyMcpEdit(mcp)).toEqual({ kind: 'mcpSet', name: 'docs', server: { type: 'http', url: 'https://x' } })
    }
  })

  it('clave estable por nivel de origen', () => {
    expect(inheritedKey(agent('x'))).not.toBe(inheritedKey({ ...agent('x'), from: { kind: 'machine' } } as InheritedItem))
  })
})

describe('estado de las secciones con lo heredado', () => {
  const overview: ProjectConfigOverview = {
    projectPath: '/p',
    claudeMd: [
      { file: 'CLAUDE.md', exists: true },
      { file: '.claude/CLAUDE.md', exists: false },
      { file: 'CLAUDE.local.md', exists: false }
    ],
    settings: [{ scope: 'shared', exists: false, error: null }],
    orchestrator: null,
    agents: [],
    skills: [],
    mcp: { exists: false, error: null, servers: [] },
    hooks: [],
    disabledHooks: []
  }

  it('cuenta lo heredado que llega a los agentes', () => {
    const v = view([agent('revisor'), agent('orquestador'), skill])
    expect(inheritedCountOf('agents', v)).toBe(1)
    expect(inheritedCountOf('orchestrator', v)).toBe(1)
    expect(inheritedCountOf('claudeMd', v)).toBe(1)
    expect(inheritedCountOf('limits', v)).toBeUndefined()
    expect(inheritedCountOf('agents', null)).toBeUndefined()
  })

  it('«Nuevos agentes» y «Cuenta» no necesitan el resumen de archivos', () => {
    const v = view([])
    expect(levelSectionStatus('newAgents', null, v)?.text).toBe('todo heredado')
    expect(levelSectionStatus('newAgents', null, null)).toBeNull()
    expect(levelSectionStatus('account', null, null, 'Trabajo')?.text).toBe('Trabajo')
    expect(levelSectionStatus('agents', null, v)).toBeNull()
    expect(levelSectionStatus('agents', overview, v)?.text).toBeTruthy()
  })
})

describe('secciones de cada nivel', () => {
  it('sin niveles, las de siempre', () => {
    expect(levelSections('repo', { levels: false, local: true })).toEqual([
      'claudeMd',
      'limits',
      'orchestrator',
      'agents',
      'hooks',
      'skills',
      'mcp'
    ])
  })

  it('con niveles: «Nuevos agentes» en todos, «Límites» solo en el repo y «Cuenta» solo en esta máquina', () => {
    expect(levelSections('repo', { levels: true, local: true })).toEqual([
      'claudeMd',
      'newAgents',
      'account',
      'limits',
      'orchestrator',
      'agents',
      'hooks',
      'skills',
      'mcp'
    ])
    expect(levelSections('space', { levels: true, local: false })).not.toContain('limits')
    expect(levelSections('space', { levels: true, local: false })).not.toContain('account')
    expect(levelSections('machine', { levels: true, local: true })).toContain('account')
  })

  it('una sección que no está en el nivel cae en la primera', () => {
    const space = levelSections('space', { levels: true, local: true })
    expect(sectionOrDefault('limits', space)).toBe('claudeMd')
    expect(sectionOrDefault('mcp', space)).toBe('mcp')
  })

  it('CLAUDE.local.md solo en el repo', () => {
    expect(levelHasClaudeMd('repo', 'CLAUDE.local.md')).toBe(true)
    expect(levelHasClaudeMd('space', 'CLAUDE.local.md')).toBe(false)
    expect(levelHasClaudeMd('machine', 'CLAUDE.md')).toBe(true)
  })

  it('lo heredado se suma al estado', () => {
    const o: ProjectConfigOverview = {
      projectPath: '/p',
      claudeMd: [{ file: 'CLAUDE.md', exists: false }],
      settings: [],
      orchestrator: null,
      agents: [],
      skills: [],
      mcp: { exists: false, error: null, servers: [] },
      hooks: [],
      disabledHooks: []
    }
    expect(sectionStatus('agents', o, { inherited: 2 })).toEqual({ text: '2 heredados', tone: 'ok' })
    expect(sectionStatus('skills', o, { inherited: 1 })).toEqual({ text: '1 heredada', tone: 'ok' })
    expect(sectionStatus('orchestrator', o, { inherited: 1 })).toEqual({ text: 'heredado', tone: 'ok' })
    expect(sectionStatus('agents', o)).toEqual({ text: 'ninguno', tone: 'empty' })
  })
})
