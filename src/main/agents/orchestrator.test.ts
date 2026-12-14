import { promises as fs, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AGENT_DEFAULTS, SUMMARY_INSTRUCTION } from '@shared/types'
import { buildClaudeArgs, buildResumeArgs } from './buildArgs'
import {
  appendedSystemPrompt,
  composeSystemPrompt,
  InstructionsFile,
  mergeEnv,
  orchestratorEnv,
  promptFileName,
  PROMPTS_DIR,
  wantsInstructions
} from './orchestrator'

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

describe('composeSystemPrompt', () => {
  const MACHINE = { from: { kind: 'machine' as const }, fromName: null, text: '  Usa pnpm.\n' }
  const SPACE = { from: { kind: 'space' as const, spaceId: 's' }, fromName: 'self', text: 'Commits en inglés.' }

  it('sin nada heredado, exactamente lo de siempre', () => {
    expect(composeSystemPrompt([], 'Reparte.')).toBe('Reparte.')
    expect(composeSystemPrompt([], '')).toBe('')
    expect(composeSystemPrompt([{ ...MACHINE, text: ' \n' }], 'Reparte.')).toBe('Reparte.')
  })

  it('equipo y space con su cabecera (manda el repo) y después lo propio tras ---', () => {
    const text = composeSystemPrompt([MACHINE, SPACE], 'Reparte.')
    expect(text).toBe(
      [
        '# Instrucciones del equipo',
        '> Vienen de los ajustes del equipo en Orquesta. Si las instrucciones del repo o del space (AGENTS.md o CLAUDE.md) dicen otra cosa, mandan esas.',
        'Usa pnpm.',
        '# Instrucciones del space self',
        '> Vienen de los ajustes del space en Orquesta. Si las instrucciones del repo (AGENTS.md o CLAUDE.md) dicen otra cosa, mandan esas.',
        'Commits en inglés.',
        '---',
        'Reparte.'
      ].join('\n\n')
    )
    expect(composeSystemPrompt([MACHINE], '')).toBe(
      '# Instrucciones del equipo\n\n> Vienen de los ajustes del equipo en Orquesta. Si las instrucciones del repo o del space (AGENTS.md o CLAUDE.md) dicen otra cosa, mandan esas.\n\nUsa pnpm.'
    )
  })
})

describe('InstructionsFile', () => {
  it('un archivo por contenido: no lo reescribe y otro texto va a otro archivo', async () => {
    const file = new InstructionsFile(join(dir, 'userData'))
    const text = 'Hola\nvarias líneas "con comillas"'
    const path = file.ensure(text)
    expect(path).toBe(join(dir, 'userData', PROMPTS_DIR, promptFileName(text)))
    expect(promptFileName(text)).toMatch(/^[0-9a-f]{16}\.md$/)
    expect(await fs.readFile(path as string, 'utf8')).toBe(text)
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
    expect(fresh.ensure(text)).toBe(path)
    expect(spy).not.toHaveBeenCalled()
    expect(file.ensure(text)).toBe(path)
    expect((await fs.stat(path as string)).mtimeMs).toBe(before)

    // Otro texto no pisa el del agente que ya lo usa.
    const other = file.ensure('Otro texto')
    expect(other).not.toBe(path)
    expect(await fs.readFile(other as string, 'utf8')).toBe('Otro texto')
    expect(await fs.readFile(path as string, 'utf8')).toBe(text)
    expect((await fs.readdir(join(dir, 'userData', PROMPTS_DIR))).filter((n) => n.includes('.tmp-'))).toEqual([])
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
