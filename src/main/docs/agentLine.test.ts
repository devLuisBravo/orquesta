import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { levelKey } from '@shared/cascade'
import { DEFAULT_DOCS_LEVEL_SETTINGS } from '@shared/docs'
import type { DocsLevelSettings } from '@shared/docs'
import type { Space } from '@shared/types'
import { INSTRUCTIONS_TEXT_MAX } from '../cascade/cascadeService'
import { buildClaudeArgs } from '../agents/buildArgs'
import { docsAgentInfo, withDocsLine } from './agentLine'
import { DocsRoots } from './roots'

let base: string
let space: Space
let repo: string
let vault: string
let settings: Record<string, DocsLevelSettings>

function deps(): Parameters<typeof docsAgentInfo>[0] {
  const getDocsLevel = (level: Parameters<typeof levelKey>[0]): DocsLevelSettings => settings[levelKey(level)] ?? DEFAULT_DOCS_LEVEL_SETTINGS
  const roots = new DocsRoots({
    userDataDir: join(base, 'userData'),
    getSpaces: () => [space],
    getDocsLevel,
    folderRules: () => ({ platform: process.platform, homeDir: base, excluded: [join(base, 'userData')] }),
    scan: async () => []
  })
  return { roots, getSpaces: () => [space], getDocsLevel }
}

beforeEach(async () => {
  base = await fs.mkdtemp(join(tmpdir(), 'orq-docsline-'))
  const spaceDir = join(base, 'space')
  repo = join(spaceDir, 'repo')
  vault = join(base, 'Boveda')
  await fs.mkdir(join(repo, '.git'), { recursive: true })
  await fs.mkdir(join(repo, 'docs'), { recursive: true })
  await fs.mkdir(join(spaceDir, 'docs'), { recursive: true })
  await fs.mkdir(vault)
  space = { id: '11111111-1111-4111-8111-111111111111', path: spaceDir, name: 'space', addedAt: '' }
  settings = {}
})

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true })
})

describe('docsAgentInfo', () => {
  it('says nothing by default', async () => {
    expect(await docsAgentInfo(deps(), repo)).toEqual({ line: null, dirs: [] })
  })

  it('only marked levels with a folder; repo relative, the rest absolute; stable text', async () => {
    settings['machine'] = { dir: vault, tellAgents: true, grantAccess: true }
    settings[`repo:${repo}`] = { ...DEFAULT_DOCS_LEVEL_SETTINGS, tellAgents: true }
    // El space marcado pero sin carpeta no sale.
    settings[`space:${space.id}`] = { dir: 'notas', tellAgents: true, grantAccess: true }
    const info = await docsAgentInfo(deps(), repo)
    expect(info.line).toBe(`Docs: repo docs/ · equipo ${vault}`)
    expect(info.dirs).toEqual([vault])
    expect(await docsAgentInfo(deps(), repo)).toEqual(info)
    // Unas decenas de tokens: muy por debajo del tope de `--rules` de Grok.
    expect(withDocsLine('x'.repeat(100), info.line).length).toBeLessThan(INSTRUCTIONS_TEXT_MAX)
  })

  it('appends the line and passes the docs folders to --add-dir', () => {
    expect(withDocsLine('', 'Docs: repo docs/')).toBe('Docs: repo docs/')
    expect(withDocsLine('A', null)).toBe('A')
    expect(withDocsLine('A', 'Docs: x')).toBe('A\n\nDocs: x')
    const args = buildClaudeArgs({ sessionId: 's', title: null, addDir: 'C:/heredado', extraDirs: ['D:/Boveda'], appendSystemPromptFile: 'p.md' })
    expect(args.slice(args.indexOf('--add-dir'))).toEqual(['--add-dir', 'C:/heredado', 'D:/Boveda', '--append-system-prompt-file', 'p.md'])
  })
})
