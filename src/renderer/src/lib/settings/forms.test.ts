import { describe, expect, it } from 'vitest'
import { AGENT_TEMPLATE, SUBAGENT_ENV } from '@shared/config'
import { agentFileFor, agentFormFromData, buildAgentFrontmatter, formTools, validateAgentForm } from './agentForm'
import { buildSkillFrontmatter, skillFormFromData, validateSkillForm } from './skillForm'
import { limitsChanges, limitsFromSettings, validateLimits } from './limitsForm'
import { buildCommandHook, groupByEvent, hookFormFromEntry, hookSummary, validateHookForm } from './hookForm'
import { buildMcpServer, mcpFormFromConfig, parseKeyValueLines, validateMcpForm } from './mcpForm'

describe('agentForm', () => {
  const data = {
    name: 'revisor',
    description: 'Revisa',
    tools: 'Read, Grep, mcp__github__search',
    isolation: 'worktree',
    permissionMode: 'plan'
  }

  it('rellena el formulario separando herramientas conocidas y otras', () => {
    const v = agentFormFromData(data, 'cuerpo\n')
    expect(v.knownTools).toEqual(['Read', 'Grep'])
    expect(v.otherTools).toBe('mcp__github__search')
    expect(v.isolation).toBe(true)
    expect(v.background).toBe(false)
    expect(formTools(v)).toEqual(['Read', 'Grep', 'mcp__github__search'])
  })

  it('al editar, lo que no cambia lleva el original y lo vaciado va a null', () => {
    const initial = agentFormFromData(data, '')
    const values = { ...initial, isolation: false, model: 'opus' }
    const fm = buildAgentFrontmatter(initial, values, data)
    expect(fm).toEqual({
      name: 'revisor',
      description: 'Revisa',
      model: 'opus',
      effort: null,
      tools: 'Read, Grep, mcp__github__search',
      isolation: null,
      memory: null,
      background: null,
      color: null
    })
    expect(fm).not.toHaveProperty('permissionMode')
  })

  it('conserva el formato de lista de tools y quita tools si se vacía', () => {
    const original = { name: 'a', description: 'b', tools: ['Read'] }
    const initial = agentFormFromData(original, '')
    expect(buildAgentFrontmatter(initial, { ...initial, knownTools: ['Read', 'Edit'] }, original).tools).toEqual([
      'Read',
      'Edit'
    ])
    expect(buildAgentFrontmatter(initial, { ...initial, knownTools: [] }, original).tools).toBeNull()
  })

  it('al crear manda todas las claves del formulario', () => {
    const values = agentFormFromData(AGENT_TEMPLATE.frontmatter, AGENT_TEMPLATE.body)
    const fm = buildAgentFrontmatter(null, { ...values, background: true }, {})
    expect(fm.name).toBe('nuevo-agente')
    expect(fm.model).toBe('inherit')
    expect(fm.background).toBe(true)
    expect(fm.tools).toBeNull()
  })

  it('valida nombre, descripción y archivo', () => {
    const v = agentFormFromData({ name: 'a:b', description: ' ' }, '')
    const errors = validateAgentForm(v, { file: 'x.md', takenFiles: [], currentFile: null })
    expect(errors).toHaveLength(3)
    const ok = agentFormFromData({ name: 'Revisor', description: 'd' }, '')
    expect(validateAgentForm(ok, { file: 'revisor', takenFiles: ['Revisor'], currentFile: null })).toEqual([
      'Ya existe el agente revisor.md.'
    ])
    expect(validateAgentForm(ok, { file: 'revisor', takenFiles: ['revisor'], currentFile: 'revisor' })).toEqual([])
    expect(agentFileFor('Revisor de código')).toBe('revisor-de-codigo')
  })
})

describe('skillForm', () => {
  it('el nombre por defecto es la carpeta y no añade name si no cambia', () => {
    const initial = skillFormFromData('deploy', { description: 'd' }, 'b')
    expect(initial.name).toBe('deploy')
    expect(buildSkillFrontmatter(initial, initial, { description: 'd' })).toEqual({ name: null, description: 'd' })
    expect(buildSkillFrontmatter(initial, { ...initial, name: 'release' }, {}).name).toBe('release')
  })

  it('valida el nombre de carpeta', () => {
    const v = { name: 'Mal Nombre', description: '', body: '' }
    expect(validateSkillForm(v, [], null)).toHaveLength(1)
    expect(validateSkillForm({ ...v, name: 'deploy' }, ['deploy'], null)).toEqual(['Ya existe la skill deploy.'])
    expect(validateSkillForm({ ...v, name: 'deploy' }, ['deploy'], 'deploy')).toEqual([])
  })
})

describe('limitsForm', () => {
  const settings = {
    model: 'opus',
    env: { [SUBAGENT_ENV.maxConcurrent]: 4, [SUBAGENT_ENV.model]: 'inherit', OTHER: 'x' }
  }

  it('lee env y model; inherit = por defecto', () => {
    expect(limitsFromSettings(settings)).toEqual({
      maxConcurrent: '4',
      maxDepth: '',
      subagentModel: '',
      subagentEffort: '',
      model: 'opus'
    })
  })

  it('solo cambia lo tocado, con env como texto y null para quitar', () => {
    const initial = limitsFromSettings(settings)
    const changes = limitsChanges(initial, { ...initial, maxConcurrent: '', maxDepth: '2', model: '' })
    expect(changes).toEqual([
      { path: ['env', SUBAGENT_ENV.maxConcurrent], value: null },
      { path: ['env', SUBAGENT_ENV.maxDepth], value: '2' },
      { path: ['model'], value: null }
    ])
    expect(limitsChanges(initial, initial)).toEqual([])
  })

  it('valida enteros y esfuerzo', () => {
    const v = limitsFromSettings({})
    expect(validateLimits({ ...v, maxDepth: '0', subagentEffort: 'mucho' })).toHaveLength(2)
  })
})

describe('hookForm', () => {
  const entry = {
    event: 'PostToolUse',
    matcher: 'Edit|Write',
    hook: { type: 'command', command: 'npm run lint', timeout: 30, shell: 'bash' as const }
  }

  it('ida y vuelta conservando shell', () => {
    const v = hookFormFromEntry(entry)
    expect(v).toEqual({ event: 'PostToolUse', matcher: 'Edit|Write', command: 'npm run lint', timeout: '30', async: false })
    expect(buildCommandHook({ ...v, async: true }, entry.hook)).toEqual({
      type: 'command',
      command: 'npm run lint',
      timeout: 30,
      async: true,
      shell: 'bash'
    })
  })

  it('valida evento, comando y timeout', () => {
    expect(validateHookForm({ event: 'Nope', matcher: '', command: '', timeout: '1.5', async: false })).toHaveLength(3)
  })

  it('resume hooks que no son de comando y agrupa por evento', () => {
    expect(hookSummary({ type: 'prompt', prompt: 'hola' })).toBe('prompt: {"prompt":"hola"}')
    const groups = groupByEvent([{ event: 'Stop' }, { event: 'SessionStart' }, { event: 'Stop' }])
    expect(groups.map((g) => [g.event, g.items.length])).toEqual([
      ['SessionStart', 1],
      ['Stop', 2]
    ])
  })
})

describe('mcpForm', () => {
  it('stdio: ida y vuelta', () => {
    const config = { command: 'npx', args: ['-y', 'server'], env: { TOKEN: 'abc' } }
    const v = mcpFormFromConfig('gh', config)
    expect(v).not.toBeNull()
    expect(v?.args).toBe('-y\nserver')
    expect(v?.env).toBe('TOKEN=abc')
    expect(buildMcpServer(v!, config)).toEqual(config)
  })

  it('http: cabeceras y validación', () => {
    const v = mcpFormFromConfig('api', { type: 'http', url: 'https://x.dev/mcp', headers: { Authorization: 'Bearer t' } })
    expect(v?.headers).toBe('Authorization: Bearer t')
    expect(buildMcpServer(v!)).toEqual({ type: 'http', url: 'https://x.dev/mcp', headers: { Authorization: 'Bearer t' } })
    expect(validateMcpForm({ ...v!, url: 'ftp://x' }, ['api'], 'api')).toEqual([
      'La URL debe empezar por http:// o https://.'
    ])
    expect(validateMcpForm(v!, ['api'], null)).toEqual(['Ya existe el servidor api.'])
  })

  it('sse y desconocidos solo en vista cruda', () => {
    expect(mcpFormFromConfig('old', { type: 'sse', url: 'https://x' })).toBeNull()
  })

  it('líneas clave=valor', () => {
    expect(parseKeyValueLines('A=1\n\nB = dos=2', '=')).toEqual({ ok: true, value: { A: '1', B: 'dos=2' } })
    expect(parseKeyValueLines('sin', '=').ok).toBe(false)
  })
})
