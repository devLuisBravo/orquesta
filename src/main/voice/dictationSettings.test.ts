import { describe, expect, it } from 'vitest'
import {
  buildDictationArgs,
  buildDictationSettings,
  DICTATION_HOOK_PATH,
  DICTATION_TOKEN_ENV,
  parseClaudeVersion,
  supportsDictation
} from './dictationSettings'

describe('buildDictationSettings', () => {
  const settings = buildDictationSettings({ port: 4567, voiceLanguage: 'spanish' })

  it('dictado en modo tap con el idioma, sin status line ni más hooks que UserPromptSubmit', () => {
    expect(settings['voice']).toEqual({ enabled: true, mode: 'tap' })
    expect(settings['language']).toBe('spanish')
    expect(settings).not.toHaveProperty('statusLine')
    expect(Object.keys(settings['hooks'] as object)).toEqual(['UserPromptSubmit'])
  })

  it('el hook va a la ruta del dictado, bloquea si falla y lleva el token por el entorno (nunca en el archivo)', () => {
    const hooks = settings['hooks'] as Record<string, { hooks: Record<string, unknown>[] }[]>
    const hook = hooks['UserPromptSubmit']?.[0]?.hooks[0]
    expect(hook).toMatchObject({
      type: 'http',
      url: `http://127.0.0.1:4567${DICTATION_HOOK_PATH}`,
      onFailure: 'block',
      headers: { Authorization: `Bearer $${DICTATION_TOKEN_ENV}` },
      allowedEnvVars: [DICTATION_TOKEN_ENV]
    })
    expect(JSON.stringify(settings)).not.toMatch(/[0-9a-f]{32}/)
  })

  it('sin idioma no pone `language`', () => {
    expect(buildDictationSettings({ port: 1, voiceLanguage: null })).not.toHaveProperty('language')
  })
})

describe('buildDictationArgs', () => {
  it('su settings, haiku, sin herramientas, sin MCP y sin comandos', () => {
    expect(buildDictationArgs('C:\\d\\settings.json')).toEqual([
      '--settings',
      'C:\\d\\settings.json',
      '--model',
      'haiku',
      '--tools',
      '',
      '--strict-mcp-config',
      '--disable-slash-commands'
    ])
  })
})

describe('supportsDictation', () => {
  it('desde 2.1.295 (onFailure)', () => {
    expect(parseClaudeVersion('2.1.346 (Claude Code)')).toEqual([2, 1, 346])
    expect(supportsDictation('2.1.346 (Claude Code)')).toBe(true)
    expect(supportsDictation('2.1.295 (Claude Code)')).toBe(true)
    expect(supportsDictation('2.1.294 (Claude Code)')).toBe(false)
    expect(supportsDictation('2.0.999')).toBe(false)
    expect(supportsDictation('3.0.0')).toBe(true)
  })

  it('una versión que no se entiende se da por buena', () => {
    expect(supportsDictation(null)).toBe(true)
    expect(supportsDictation('dev')).toBe(true)
  })
})
