import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HOOK_EVENTS } from '../agents/activity'
import { REQUEST_EXPIRE_MS } from '../agents/requests'
import {
  buildSessionSettings,
  findNode,
  PERMISSION_HOOK_TIMEOUT_S,
  quoteCommandPath,
  SESSION_SETTINGS_FILE,
  STATUSLINE_FILE,
  STATUSLINE_SOURCE,
  writeSessionFiles,
  writeSessionSettings
} from './sessionSettings'

let dir = ''

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orquesta session '))
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

type HookEntry = {
  type: string
  url: string
  timeout: number
  headers: Record<string, string>
  allowedEnvVars: string[]
  onFailure?: unknown
}

describe('buildSessionSettings', () => {
  const settings = buildSessionSettings({ port: 43210, statusLineCommand: 'cmd' }) as {
    hooks: Record<string, { matcher?: string; hooks: HookEntry[] }[]>
    statusLine: { type: string; command: string }
  }

  it('Claude lee siempre AGENTS.md junto a CLAUDE.md (pluginConfigs del plugin integrado)', () => {
    expect((settings as Record<string, unknown>)['pluginConfigs']).toEqual({
      'cc-plugin-agents-md@builtin': { options: { instructionFiles: 'claude-md-and-agents-md' } }
    })
  })

  it('dictado por voz en modo tap; sin idioma si no se pide', () => {
    expect((settings as Record<string, unknown>)['voice']).toEqual({ enabled: true, mode: 'tap' })
    expect('language' in settings).toBe(false)
    expect(buildSessionSettings({ port: 1, statusLineCommand: 'c', voiceLanguage: 'spanish' })['language']).toBe('spanish')
    expect('language' in buildSessionSettings({ port: 1, statusLineCommand: 'c', voiceLanguage: null })).toBe(false)
  })

  it('los 11 eventos del plan (con PostToolUseFailure), sin SessionStart', () => {
    expect(Object.keys(settings.hooks).sort()).toEqual([...HOOK_EVENTS].sort())
    expect(Object.keys(settings.hooks)).toHaveLength(11)
    expect(settings.hooks['PostToolUseFailure']).toBeDefined()
    expect(settings.hooks['SessionStart']).toBeUndefined()
  })

  it('hook http a 127.0.0.1 por evento, timeout 5 (600 en PermissionRequest), cabeceras con $VAR y allowedEnvVars; sin onFailure', () => {
    for (const event of HOOK_EVENTS) {
      const groups = settings.hooks[event] ?? []
      expect(groups).toHaveLength(1)
      expect(groups[0]?.matcher).toBeUndefined()
      const h = groups[0]?.hooks[0] as HookEntry
      expect(h).toEqual({
        type: 'http',
        url: `http://127.0.0.1:43210/hook/${event}`,
        timeout: event === 'PermissionRequest' ? 600 : 5,
        headers: { Authorization: 'Bearer $ORQUESTA_TOKEN', 'X-Orquesta-Agent': '$ORQUESTA_AGENT_ID' },
        allowedEnvVars: ['ORQUESTA_TOKEN', 'ORQUESTA_AGENT_ID']
      })
      expect('onFailure' in h).toBe(false)
    }
  })

  it('PermissionRequest: 600 s (el de Claude Code); la app suelta la petición un poco antes del plazo', () => {
    expect(PERMISSION_HOOK_TIMEOUT_S).toBe(600)
    expect(settings.hooks['PermissionRequest']?.[0]?.hooks[0]?.timeout).toBe(600)
    expect(REQUEST_EXPIRE_MS).toBeLessThan(PERMISSION_HOOK_TIMEOUT_S * 1000)
    expect(REQUEST_EXPIRE_MS).toBeGreaterThan((PERMISSION_HOOK_TIMEOUT_S - 30) * 1000)
  })

  it('statusLine de tipo command', () => {
    expect(settings.statusLine).toEqual({ type: 'command', command: 'cmd' })
  })
})

describe('quoteCommandPath', () => {
  it('Windows: barras / y comillas dobles (espacios incluidos)', () => {
    expect(quoteCommandPath('C:\\Program Files\\nodejs\\node.exe', 'win32')).toBe('"C:/Program Files/nodejs/node.exe"')
  })
  it('macOS/Linux: comillas simples, sin expansión', () => {
    expect(quoteCommandPath('/Users/l/Library/Application Support/Orquesta/statusline.cjs', 'darwin')).toBe(
      "'/Users/l/Library/Application Support/Orquesta/statusline.cjs'"
    )
    expect(quoteCommandPath("/x/it's $HOME", 'linux')).toBe("'/x/it'\\''s $HOME'")
  })
})

describe('findNode', () => {
  it('Windows: primer node.exe del PATH (ignora entradas relativas y comillas)', async () => {
    const seen: string[] = []
    const node = await findNode({ Path: 'relativa;"C:\\Program Files\\nodejs\\";C:\\otra' }, 'win32', async (p) => {
      seen.push(p)
      return p === 'C:\\Program Files\\nodejs\\node.exe'
    })
    expect(node).toBe('C:\\Program Files\\nodejs\\node.exe')
    expect(seen).toEqual(['C:\\Program Files\\nodejs\\node.exe'])
  })
  it('Unix y sin node → null', async () => {
    expect(await findNode({ PATH: '/usr/bin:/opt/node/bin' }, 'linux', async (p) => p === '/opt/node/bin/node')).toBe(
      '/opt/node/bin/node'
    )
    expect(await findNode({ PATH: '/usr/bin' }, 'linux', async () => false)).toBeNull()
  })
})

describe('writeSessionFiles', () => {
  it('con node: escribe settings y statusline.cjs; comando con comillas y ruta con espacios; sin token', async () => {
    const files = await writeSessionFiles({
      userDataDir: dir,
      port: 5555,
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      electronPath: 'C:\\x\\electron.exe',
      platform: 'win32'
    })
    expect(files.settingsPath).toBe(join(dir, SESSION_SETTINGS_FILE))
    const statusLinePath = join(dir, STATUSLINE_FILE)
    expect(await fs.readFile(statusLinePath, 'utf8')).toBe(STATUSLINE_SOURCE)
    const raw = await fs.readFile(files.settingsPath, 'utf8')
    const parsed = JSON.parse(raw) as { statusLine: { command: string } }
    expect(parsed.statusLine.command).toBe(`"C:/Program Files/nodejs/node.exe" "${statusLinePath.replace(/\\/g, '/')}"`)
    expect(parsed.statusLine.command).toContain(' session ')
    expect(raw).not.toMatch(/[0-9a-f]{64}/)
    expect(raw).toContain('$ORQUESTA_TOKEN')
    expect((await fs.readdir(dir)).filter((f) => f.includes('.tmp-'))).toEqual([])
  })

  it('sin node en Windows: envoltorio .cmd con ELECTRON_RUN_AS_NODE=1', async () => {
    const files = await writeSessionFiles({
      userDataDir: dir,
      port: 5555,
      nodePath: null,
      electronPath: 'C:\\Program Files\\Orquesta\\Orquesta.exe',
      platform: 'win32'
    })
    const wrapper = join(dir, 'statusline.cmd')
    expect(files.statusLineCommand).toBe(`"${wrapper.replace(/\\/g, '/')}"`)
    const content = await fs.readFile(wrapper, 'utf8')
    expect(content).toContain('set ELECTRON_RUN_AS_NODE=1')
    expect(content).toContain(`"C:\\Program Files\\Orquesta\\Orquesta.exe" "${join(dir, STATUSLINE_FILE)}"`)
  })

  it('sin node en macOS/Linux: envoltorio .sh', async () => {
    const files = await writeSessionFiles({
      userDataDir: dir,
      port: 5555,
      nodePath: null,
      electronPath: '/Applications/Orquesta.app/Contents/MacOS/Orquesta',
      platform: 'darwin'
    })
    const content = await fs.readFile(join(dir, 'statusline.sh'), 'utf8')
    expect(content).toMatch(/^#!\/bin\/sh\nELECTRON_RUN_AS_NODE=1 exec '\/Applications\/Orquesta.app\/Contents\/MacOS\/Orquesta' '/)
    expect(files.statusLineCommand).toBe(`'${join(dir, 'statusline.sh')}'`)
  })

  it('voz e idioma: el idioma se escribe y se puede regenerar solo el settings', async () => {
    const base = { userDataDir: dir, nodePath: '/usr/bin/node', electronPath: '/e', platform: 'linux' as const, port: 3333 }
    const files = await writeSessionFiles({ ...base, voiceLanguage: 'spanish' })
    const read = async (): Promise<Record<string, unknown>> => JSON.parse(await fs.readFile(files.settingsPath, 'utf8'))
    expect(await read()).toMatchObject({ voice: { enabled: true, mode: 'tap' }, language: 'spanish' })
    await writeSessionSettings(files.settingsPath, { port: 3333, statusLineCommand: files.statusLineCommand, voiceLanguage: 'english' })
    const after = await read()
    expect(after['language']).toBe('english')
    expect(after['statusLine']).toEqual({ type: 'command', command: files.statusLineCommand })
    await writeSessionSettings(files.settingsPath, { port: 3333, statusLineCommand: files.statusLineCommand, voiceLanguage: null })
    expect('language' in (await read())).toBe(false)
  })

  it('se regenera en cada arranque con el puerto nuevo', async () => {
    const base = { userDataDir: dir, nodePath: '/usr/bin/node', electronPath: '/e', platform: 'linux' as const }
    await writeSessionFiles({ ...base, port: 1111 })
    const files = await writeSessionFiles({ ...base, port: 2222 })
    const raw = await fs.readFile(files.settingsPath, 'utf8')
    expect(raw).toContain('127.0.0.1:2222')
    expect(raw).not.toContain('127.0.0.1:1111')
  })
})
