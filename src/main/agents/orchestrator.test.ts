import { promises as fs, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AGENT_DEFAULTS, SUMMARY_INSTRUCTION } from '@shared/types'
import { buildClaudeArgs, buildResumeArgs } from './buildArgs'
import { appendedSystemPrompt, InstructionsFile, mergeEnv, ORCHESTRATOR_INSTRUCTIONS_FILE, orchestratorEnv, wantsInstructions } from './orchestrator'

let dir = ''

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orquesta-orch-'))
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('orchestratorEnv y wantsInstructions', () => {
  it('solo las variables no null', () => {
    expect(orchestratorEnv({ ...DEFAULT_AGENT_DEFAULTS, maxConcurrentSubagents: 3, maxSpawnDepth: null, subagentModel: 'sonnet' })).toEqual({
      CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3',
      CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet'
    })
    expect(orchestratorEnv({ ...DEFAULT_AGENT_DEFAULTS, maxConcurrentSubagents: null, maxSpawnDepth: null, subagentModel: null })).toEqual({})
  })

  it('instrucciones: no con kind orchestrator ni vacías', () => {
    expect(wantsInstructions('claude', DEFAULT_AGENT_DEFAULTS)).toBe(true)
    expect(wantsInstructions('orchestrator', DEFAULT_AGENT_DEFAULTS)).toBe(false)
    expect(wantsInstructions('claude', { ...DEFAULT_AGENT_DEFAULTS, instructions: ' \n' })).toBe(false)
  })

  it('prompt añadido: instrucciones (con el modo y sin --agent) + resumen, separados por una línea en blanco', () => {
    const d = { ...DEFAULT_AGENT_DEFAULTS, instructions: '  Reparte.  ', summary: true }
    expect(appendedSystemPrompt('claude', true, d)).toBe(`Reparte.\n\n${SUMMARY_INSTRUCTION}`)
    expect(appendedSystemPrompt('claude', false, d)).toBe(SUMMARY_INSTRUCTION)
    expect(appendedSystemPrompt('orchestrator', true, d)).toBe(SUMMARY_INSTRUCTION)
    expect(appendedSystemPrompt('claude', true, { ...d, summary: false })).toBe('Reparte.')
    expect(appendedSystemPrompt('claude', false, { ...d, summary: false })).toBe('')
    expect(appendedSystemPrompt('orchestrator', true, { ...d, summary: false })).toBe('')
  })

  it('mergeEnv sustituye la misma variable con otra capitalización', () => {
    expect(mergeEnv({ claude_code_subagent_model: 'opus', A: '1' }, { CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet' })).toEqual({
      A: '1',
      CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet'
    })
  })
})

describe('--append-system-prompt-file', () => {
  it('al lanzar y al reanudar, solo si se da', () => {
    expect(buildClaudeArgs({ sessionId: 's', title: 't', appendSystemPromptFile: '/u/o.md' })).toEqual([
      '--session-id', 's', '--name', 't', '--append-system-prompt-file', '/u/o.md'
    ])
    expect(buildClaudeArgs({ sessionId: 's', title: 't' })).not.toContain('--append-system-prompt-file')
    expect(buildResumeArgs({ sessionId: 's', appendSystemPromptFile: '/u/o.md' })).toEqual([
      '--resume', 's', '--append-system-prompt-file', '/u/o.md'
    ])
  })
})

describe('InstructionsFile', () => {
  it('escribe el archivo y no lo reescribe si no cambió', async () => {
    const file = new InstructionsFile(join(dir, 'userData'))
    const path = file.ensure('Hola\nvarias líneas "con comillas"')
    expect(path).toBe(join(dir, 'userData', ORCHESTRATOR_INSTRUCTIONS_FILE))
    expect(await fs.readFile(path as string, 'utf8')).toBe('Hola\nvarias líneas "con comillas"')
    const before = (await fs.stat(path as string)).mtimeMs

    const spy = vi.fn()
    const fresh = new InstructionsFile(join(dir, 'userData'), {
      readFileSync: (p, e) => readFileSync(p, e),
      writeFileSync: spy,
      renameSync: spy,
      rmSync: spy,
      mkdirSync: spy
    })
    // Otra instancia (otro arranque) con el mismo texto: lo lee y no escribe.
    expect(fresh.ensure('Hola\nvarias líneas "con comillas"')).toBe(path)
    expect(spy).not.toHaveBeenCalled()
    expect(file.ensure('Hola\nvarias líneas "con comillas"')).toBe(path)
    expect((await fs.stat(path as string)).mtimeMs).toBe(before)

    expect(file.ensure('Otro texto')).toBe(path)
    expect(await fs.readFile(path as string, 'utf8')).toBe('Otro texto')
    expect((await fs.readdir(join(dir, 'userData'))).filter((n) => n.includes('.tmp-'))).toEqual([])
  })

  it('si no se puede escribir, devuelve null', () => {
    const fail = (): never => {
      throw Object.assign(new Error('no'), { code: 'ENOSPC' })
    }
    const file = new InstructionsFile(dir, {
      readFileSync: fail,
      writeFileSync: fail,
      renameSync: fail,
      rmSync: () => undefined,
      mkdirSync: () => undefined
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(file.ensure('x')).toBeNull()
    error.mockRestore()
  })
})
