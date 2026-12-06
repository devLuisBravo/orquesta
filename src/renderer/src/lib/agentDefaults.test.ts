import { describe, expect, it } from 'vitest'
import { DEFAULT_AGENT_DEFAULTS, DEFAULT_ORCHESTRATOR_INSTRUCTIONS } from '@shared/types'
import { ORCHESTRATOR_TEMPLATE } from '@shared/config'
import {
  defaultsFromForm,
  formFromDefaults,
  isolationToSave,
  personalOrchestratorTemplate,
  sameDefaultsForm,
  validateDefaultsForm
} from './agentDefaults'

describe('formulario de agentes nuevos', () => {
  it('ida y vuelta sin cambios', () => {
    expect(defaultsFromForm(formFromDefaults(DEFAULT_AGENT_DEFAULTS))).toEqual(DEFAULT_AGENT_DEFAULTS)
  })

  it('vacío = el de Claude Code, sin límite propio y heredan', () => {
    const form = {
      ...formFromDefaults(DEFAULT_AGENT_DEFAULTS),
      model: ' ',
      effort: '' as const,
      maxConcurrentSubagents: '',
      maxSpawnDepth: '',
      subagentModel: 'inherit'
    }
    expect(defaultsFromForm(form)).toMatchObject({
      model: null,
      effort: null,
      maxConcurrentSubagents: null,
      maxSpawnDepth: null,
      subagentModel: null
    })
  })

  it('números y modelos libres', () => {
    const form = {
      ...formFromDefaults(DEFAULT_AGENT_DEFAULTS),
      model: 'claude-opus-5-5',
      maxConcurrentSubagents: '7',
      maxSpawnDepth: '2',
      subagentModel: 'sonnet'
    }
    expect(validateDefaultsForm(form)).toEqual([])
    expect(defaultsFromForm(form)).toMatchObject({
      model: 'claude-opus-5-5',
      maxConcurrentSubagents: 7,
      maxSpawnDepth: 2,
      subagentModel: 'sonnet'
    })
  })

  it('valida rangos, IDs e instrucciones', () => {
    const base = formFromDefaults(DEFAULT_AGENT_DEFAULTS)
    expect(validateDefaultsForm({ ...base, maxConcurrentSubagents: '11' })).toHaveLength(1)
    expect(validateDefaultsForm({ ...base, maxConcurrentSubagents: '0' })).toHaveLength(1)
    expect(validateDefaultsForm({ ...base, maxSpawnDepth: '6' })).toHaveLength(1)
    expect(validateDefaultsForm({ ...base, maxSpawnDepth: '1.5' })).toHaveLength(1)
    expect(validateDefaultsForm({ ...base, model: 'opus 5' })).toHaveLength(1)
    expect(validateDefaultsForm({ ...base, instructions: '  ' })).toHaveLength(1)
    expect(validateDefaultsForm({ ...base, instructions: '  ', orchestrate: false })).toEqual([])
  })

  it('resumen al terminar: el del formulario', () => {
    const form = { ...formFromDefaults(DEFAULT_AGENT_DEFAULTS), summary: false }
    expect(defaultsFromForm(form).summary).toBe(false)
    expect(formFromDefaults({ ...DEFAULT_AGENT_DEFAULTS, summary: false }).summary).toBe(false)
  })

  it('instrucciones vacías sin modo orquestador: las de serie', () => {
    const form = { ...formFromDefaults(DEFAULT_AGENT_DEFAULTS), orchestrate: false, instructions: '' }
    expect(defaultsFromForm(form).instructions).toBe(DEFAULT_ORCHESTRATOR_INSTRUCTIONS)
  })
})

describe('sameDefaultsForm', () => {
  it('igual si coinciden todos los campos', () => {
    const form = formFromDefaults(DEFAULT_AGENT_DEFAULTS)
    expect(sameDefaultsForm(form, { ...form })).toBe(true)
    expect(sameDefaultsForm(form, { ...form, summary: !form.summary })).toBe(false)
    expect(sameDefaultsForm(form, { ...form, instructions: `${form.instructions} ` })).toBe(false)
    expect(sameDefaultsForm(form, { ...form, maxSpawnDepth: '2' })).toBe(false)
  })
})

describe('isolationToSave', () => {
  it('a mano: always o never; sin tocar: el actual', () => {
    expect(isolationToSave(false, true, 'auto')).toBe('always')
    expect(isolationToSave(true, false, 'auto')).toBe('never')
    expect(isolationToSave(true, true, 'auto')).toBe('auto')
    expect(isolationToSave(false, false, 'never')).toBe('never')
  })
})

describe('personalOrchestratorTemplate', () => {
  it('nombre y descripción de la plantilla, modelo e instrucciones propios', () => {
    const t = personalOrchestratorTemplate({ model: 'opus', instructions: 'Reparte.' })
    expect(t.frontmatter).toEqual({
      name: 'orquestador',
      description: ORCHESTRATOR_TEMPLATE.frontmatter.description,
      model: 'opus'
    })
    expect(t.body).toBe('\nReparte.\n')
  })

  it('sin modelo: inherit', () => {
    expect(personalOrchestratorTemplate({ model: null, instructions: 'x' }).frontmatter.model).toBe('inherit')
  })
})
