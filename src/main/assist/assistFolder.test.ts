import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ASSIST_DENY_RULES } from '@shared/assist'
import { ASSIST_AGENTS_MD, AssistFolder } from './assistFolder'

let root: string
let gitCalls: string[][]
const fakeGit = async (_dir: string, args: string[]): Promise<boolean> => {
  gitCalls.push(args)
  if (args[0] === 'init') await fs.mkdir(join(root, 'assist', '.git'), { recursive: true })
  return true
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'orquesta-assist-'))
  gitCalls = []
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('AssistFolder', () => {
  it('crea las plantillas, notas/ y un git local sin remoto', async () => {
    const folder = new AssistFolder(root, fakeGit)
    await folder.ensure()
    const dir = join(root, 'assist')
    expect(await fs.readFile(join(dir, 'AGENTS.md'), 'utf8')).toBe(ASSIST_AGENTS_MD)
    expect(await fs.readFile(join(dir, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n')
    const settings = JSON.parse(await fs.readFile(join(dir, '.claude', 'settings.json'), 'utf8'))
    expect(settings.permissions.deny).toEqual([...ASSIST_DENY_RULES])
    expect(settings.permissions.allow).toBeUndefined()
    expect(await fs.readFile(join(dir, '.grok', 'config.toml'), 'utf8')).toContain('"Bash"')
    expect((await fs.stat(join(dir, 'notas', 'diario'))).isDirectory()).toBe(true)
    expect(await fs.readFile(join(dir, 'notas', 'perfil.md'), 'utf8')).toContain('# Perfil')
    expect(gitCalls[0]).toEqual(['init', '-q'])
    expect(gitCalls.some((a) => a.includes('remote') || a.includes('push'))).toBe(false)
  })

  it('no pisa lo que el usuario editó', async () => {
    const folder = new AssistFolder(root, fakeGit)
    await folder.ensure()
    const agents = join(root, 'assist', 'AGENTS.md')
    const settings = join(root, 'assist', '.claude', 'settings.json')
    await fs.writeFile(agents, 'mío', 'utf8')
    await fs.writeFile(settings, '{ "permissions": { "deny": [] }, "x": 1 }', 'utf8')
    gitCalls = []
    await folder.ensure()
    expect(await fs.readFile(agents, 'utf8')).toBe('mío')
    expect(await fs.readFile(settings, 'utf8')).toBe('{ "permissions": { "deny": [] }, "x": 1 }')
    expect(gitCalls.some((a) => a[0] === 'init')).toBe(false)
  })

  it('el diario anterior a un día, recortado', async () => {
    const folder = new AssistFolder(root, fakeGit)
    await folder.ensure()
    const diary = join(root, 'assist', 'notas', 'diario')
    expect(await folder.previousDiary('2026-12-15')).toBeNull()
    await fs.writeFile(join(diary, '2026-12-13.md'), 'viejo', 'utf8')
    await fs.writeFile(join(diary, '2026-12-14.md'), `ayer ${'x'.repeat(3000)}`, 'utf8')
    await fs.writeFile(join(diary, '2026-12-15.md'), 'hoy', 'utf8')
    await fs.writeFile(join(diary, 'otra.md'), 'nada', 'utf8')
    const prev = await folder.previousDiary('2026-12-15')
    expect(prev?.day).toBe('2026-12-14')
    expect(prev?.text.startsWith('ayer')).toBe(true)
    expect(prev?.text.length).toBeLessThanOrEqual(1500)
  })
})
