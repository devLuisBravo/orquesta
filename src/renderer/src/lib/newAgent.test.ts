import { describe, expect, it } from 'vitest'
import { AGENT_COLORS, DEFAULT_AGENT_DEFAULTS, type AgentDefaults, type ProjectInspection } from '@shared/types'
import { agentDefaults, defaultWorktree, launchRequest, nextAgentTitle, renamedTitle } from './newAgent'

const NO_PREFS: AgentDefaults = {
  ...DEFAULT_AGENT_DEFAULTS,
  model: null,
  effort: null,
  permissionMode: null,
  isolation: 'auto',
  orchestrate: false
}

function inspection(patch: Partial<ProjectInspection> = {}): ProjectInspection {
  return {
    projectPath: '/repo',
    orchestrator: null,
    hasCommits: true,
    currentBranch: 'main',
    worktreeBase: { mode: 'fresh', modeSource: 'default', ref: 'origin/main', fellBackToLocal: false },
    liveAgentCount: 0,
    takenWorktreeSlugs: [],
    ...patch
  }
}

describe('nextAgentTitle', () => {
  it('empieza en 1 y salta los ocupados', () => {
    expect(nextAgentTitle([])).toBe('Agente 1')
    expect(nextAgentTitle(['Agente 1', 'Agente 2'])).toBe('Agente 3')
    expect(nextAgentTitle(['Agente 2', 'Revisión UI'])).toBe('Agente 1')
    expect(nextAgentTitle(['Agente 1', 'Agente 3'])).toBe('Agente 2')
  })

  it('ignora mayúsculas y espacios, pero no títulos parecidos', () => {
    expect(nextAgentTitle([' agente 1 ', 'AGENTE  2'])).toBe('Agente 3')
    expect(nextAgentTitle(['Agente 1b', 'Mi Agente 1'])).toBe('Agente 1')
  })
})

describe('agentDefaults', () => {
  it('sin inspección: Claude normal, sin worktree', () => {
    const d = agentDefaults(null, [], NO_PREFS, [], () => 0)
    expect(d).toEqual({
      title: 'Agente 1',
      kind: 'claude',
      worktree: false,
      color: 'violet',
      model: null,
      effort: null,
      permissionMode: null,
      orchestrate: false
    })
  })

  it('orquestador si existe orquestador.md', () => {
    const d = agentDefaults(inspection({ orchestrator: { agentName: 'orquestador', file: '/x' } }), [])
    expect(d.kind).toBe('orchestrator')
  })

  it('worktree solo con otro agente vivo y commits', () => {
    expect(agentDefaults(inspection({ liveAgentCount: 1 }), []).worktree).toBe(true)
    expect(agentDefaults(inspection({ liveAgentCount: 0 }), []).worktree).toBe(false)
    expect(agentDefaults(inspection({ liveAgentCount: 2, hasCommits: false }), []).worktree).toBe(false)
  })

  it('parte de los predeterminados de la app', () => {
    const d = agentDefaults(inspection(), [], { ...NO_PREFS, model: 'opus', effort: 'high', orchestrate: true })
    expect(d).toMatchObject({ model: 'opus', effort: 'high', permissionMode: null, orchestrate: true })
  })

  it('título y color a partir de los agentes del proyecto', () => {
    const d = agentDefaults(
      inspection(),
      [
        { id: 'a', title: 'Agente 1', color: 'violet' },
        { id: 'b', title: 'Otro', color: 'teal' }
      ],
      NO_PREFS,
      [],
      () => 0
    )
    expect(d.title).toBe('Agente 2')
    expect(d.color).toBe('pink')
  })

  it('el color evita también los de agentes vivos de otros proyectos', () => {
    const agents = [{ id: 'a', title: 'Agente 1', color: 'violet' as const }]
    for (let i = 0; i < 10; i++) {
      const d = agentDefaults(inspection(), agents, NO_PREFS, ['teal', 'pink'], () => i / 10)
      expect(['violet', 'teal', 'pink']).not.toContain(d.color)
    }
  })

  it('nunca repite el color de un vivo aunque los cerrados del proyecto ocupen el resto', () => {
    // Un vivo (violeta) y siete cerrados con los demás colores: antes contaban igual y salía violeta 1 de cada 8.
    const closed = AGENT_COLORS.filter((c) => c !== 'violet').map((color, i) => ({ id: `c${i}`, title: `C${i}`, color }))
    const agents = [{ id: 'v', title: 'Agente 1', color: 'violet' as const }, ...closed]
    for (let i = 0; i < 16; i++) {
      expect(agentDefaults(inspection(), agents, NO_PREFS, ['violet'], () => i / 16).color).not.toBe('violet')
    }
  })
})

describe('defaultWorktree', () => {
  it('auto, siempre y nunca', () => {
    expect(defaultWorktree(inspection({ liveAgentCount: 0 }), 'auto')).toBe(false)
    expect(defaultWorktree(inspection({ liveAgentCount: 1 }), 'auto')).toBe(true)
    expect(defaultWorktree(inspection({ liveAgentCount: 0 }), 'always')).toBe(true)
    expect(defaultWorktree(inspection({ liveAgentCount: 3 }), 'never')).toBe(false)
  })

  it('sin commits o sin inspección, nunca', () => {
    expect(defaultWorktree(inspection({ hasCommits: false }), 'always')).toBe(false)
    expect(defaultWorktree(null, 'always')).toBe(false)
  })
})

describe('launchRequest', () => {
  it('omite modelo, esfuerzo y permisos si son null', () => {
    const values = agentDefaults(inspection(), [], NO_PREFS, [], () => 0)
    expect(launchRequest('/repo', values)).toEqual({
      projectPath: '/repo',
      title: 'Agente 1',
      kind: 'claude',
      worktree: false,
      color: 'violet',
      orchestrate: false
    })
  })

  it('incluye los que no son null', () => {
    const values = agentDefaults(inspection(), [], {
      ...NO_PREFS,
      model: 'sonnet',
      effort: 'low',
      permissionMode: 'plan',
      orchestrate: true
    })
    expect(launchRequest('/repo', values)).toMatchObject({
      model: 'sonnet',
      effort: 'low',
      permissionMode: 'plan',
      orchestrate: true
    })
  })

  it('con la cascada en main, nada de «Nuevos agentes»: los resuelve main', () => {
    const values = agentDefaults(inspection(), [], { ...NO_PREFS, model: 'sonnet', orchestrate: true }, [], () => 0)
    expect(launchRequest('/repo', values, true)).toEqual({
      projectPath: '/repo',
      title: 'Agente 1',
      kind: 'claude',
      worktree: false,
      color: 'violet'
    })
  })
})

describe('renamedTitle', () => {
  it('vacío o igual no cambia; recorta a 120', () => {
    expect(renamedTitle('   ', 'A')).toBeNull()
    expect(renamedTitle(' A ', 'A')).toBeNull()
    expect(renamedTitle(' B ', 'A')).toBe('B')
    expect(renamedTitle('x'.repeat(200), 'A')).toHaveLength(120)
  })
})
