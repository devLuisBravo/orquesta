import { describe, expect, it } from 'vitest'
import type { ProjectInspection } from '@shared/types'
import { agentDefaults, nextAgentTitle, renamedTitle } from './newAgent'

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
    const d = agentDefaults(null, [])
    expect(d).toEqual({ title: 'Agente 1', kind: 'claude', worktree: false, color: 'violet' })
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

  it('título y color a partir de los agentes del proyecto', () => {
    const d = agentDefaults(inspection(), [
      { id: 'a', title: 'Agente 1', color: 'violet' },
      { id: 'b', title: 'Otro', color: 'teal' }
    ])
    expect(d.title).toBe('Agente 2')
    expect(d.color).toBe('pink')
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
