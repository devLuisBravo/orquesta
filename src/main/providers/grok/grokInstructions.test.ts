import { describe, expect, it } from 'vitest'
import { DEFAULT_AGENT_DEFAULTS } from '@shared/types'
import { GROK_ORCHESTRATOR_INSTRUCTIONS, grokAgentDefaults } from './grokInstructions'

describe('grokAgentDefaults', () => {
  it('las de Claude por defecto pasan a las de Grok, sin herramienta Agent ni Opus o Sonnet', () => {
    const grok = grokAgentDefaults(DEFAULT_AGENT_DEFAULTS)
    expect(grok).toEqual({ ...DEFAULT_AGENT_DEFAULTS, instructions: GROK_ORCHESTRATOR_INSTRUCTIONS })
    expect(GROK_ORCHESTRATOR_INSTRUCTIONS).toContain('spawn_subagent')
    expect(GROK_ORCHESTRATOR_INSTRUCTIONS).not.toMatch(/Agent\)|Opus|Sonnet/)
  })

  it('las escritas a mano, tal cual', () => {
    const custom = { ...DEFAULT_AGENT_DEFAULTS, instructions: 'Reparte el trabajo.' }
    expect(grokAgentDefaults(custom)).toBe(custom)
  })
})
