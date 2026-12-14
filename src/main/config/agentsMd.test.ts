import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LEVEL_GROK_AGENTS_MESSAGE } from '@shared/cascade'
import type { ConfigEdit } from '@shared/config'
import {
  ALREADY_MIGRATED_MESSAGE,
  claudeAgentToGrok,
  EMPTY_CLAUDE_MD_MESSAGE,
  migrateToAgentsMd,
  NO_CLAUDE_MD_MESSAGE,
  SYMLINK_MESSAGE
} from './agentsMd'
import { ConfigService, WARN_CLAUDE_MD } from './configService'
import type { ConfigRoot } from './paths'

describe('migrateToAgentsMd (texto)', () => {
  it('sin AGENTS.md: el contenido pasa entero y CLAUDE.md queda con @AGENTS.md', () => {
    expect(migrateToAgentsMd('# Reglas\n\n- a\n', null)).toEqual({
      kind: 'done',
      agentsMd: '# Reglas\n\n- a\n',
      claudeMd: '@AGENTS.md\n'
    })
  })

  it('con AGENTS.md: se añade al final, separado, con su fin de línea; las líneas @AGENTS.md no pasan', () => {
    const r = migrateToAgentsMd('@AGENTS.md\n\n# Solo Claude\n', '# Común\r\n\r\n')
    expect(r).toEqual({ kind: 'done', agentsMd: '# Común\r\n\r\n# Solo Claude\r\n', claudeMd: '@AGENTS.md\n' })
  })

  it('ya pasado, sin CLAUDE.md o vacío sin AGENTS.md', () => {
    expect(migrateToAgentsMd('@AGENTS.md\n', '# x\n')).toEqual({ kind: 'nothing' })
    expect(migrateToAgentsMd(null, '# x\n')).toEqual({ kind: 'error', message: NO_CLAUDE_MD_MESSAGE })
    expect(migrateToAgentsMd('\n', null)).toEqual({ kind: 'error', message: EMPTY_CLAUDE_MD_MESSAGE })
    // Vacío con AGENTS.md: solo se pone el puente (un CLAUDE.md vacío tapa el AGENTS.md con claude a mano).
    expect(migrateToAgentsMd('', '# x\n')).toEqual({ kind: 'done', agentsMd: '# x\n', claudeMd: '@AGENTS.md\n' })
  })

  it('conserva el BOM y el CRLF de CLAUDE.md', () => {
    expect(migrateToAgentsMd('\uFEFF# A\r\n', null)).toEqual({ kind: 'done', agentsMd: '\uFEFF# A\r\n', claudeMd: '\uFEFF@AGENTS.md\r\n' })
  })
})

describe('claudeAgentToGrok', () => {
  it('mismo cuerpo; solo name y description', () => {
    const src = '---\nname: revisor\ndescription: Revisa el código\ntools: Read, Grep\ncolor: blue\nmodel: opus\n---\n\nEres un revisor.\n'
    const r = claudeAgentToGrok(src)
    expect(r).toEqual({ ok: true, value: '---\nname: revisor\ndescription: Revisa el código\n---\n\nEres un revisor.\n' })
  })

  it('YAML roto: error', () => {
    expect(claudeAgentToGrok('---\nname: [x\n---\n').ok).toBe(false)
  })
})

describe('ConfigService: AGENTS.md, «Pasar a AGENTS.md» y subagentes de Grok', () => {
  let tmp: string
  let repo: string
  let service: ConfigService
  const p = (rel: string) => join(repo, ...rel.split('/'))
  const write = async (rel: string, content: string) => {
    await fs.mkdir(join(p(rel), '..'), { recursive: true })
    await fs.writeFile(p(rel), content, 'utf8')
  }
  const read = (rel: string) => fs.readFile(p(rel), 'utf8')
  const exists = (rel: string) =>
    fs.lstat(p(rel)).then(
      () => true,
      () => false
    )
  const apply = async (edit: ConfigEdit) => {
    const preview = await service.preview(repo, edit)
    return { preview, overview: await service.apply(repo, edit, preview.baseHashes) }
  }

  beforeEach(async () => {
    tmp = await fs.mkdtemp(join(tmpdir(), 'orq-agentsmd-'))
    repo = join(tmp, 'repo')
    await fs.mkdir(repo)
    service = new ConfigService({ getDisabledHooks: () => [], setDisabledHooks: () => undefined })
  })

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  it('AGENTS.md se lee y se escribe como CLAUDE.md', async () => {
    const before = await service.read(repo, { kind: 'agentsMd' })
    expect(before).toMatchObject({ relPath: 'AGENTS.md', exists: false })
    const { preview } = await apply({ kind: 'text', ref: { kind: 'agentsMd' }, content: '# Común\n' })
    expect(preview.changes.map((c) => [c.relPath, c.action])).toEqual([['AGENTS.md', 'create']])
    expect(preview.warnings).toEqual([WARN_CLAUDE_MD])
    expect(await read('AGENTS.md')).toBe('# Común\n')
  })

  it('pasar sin AGENTS.md: diff de los dos archivos; CLAUDE.local.md intacto', async () => {
    await write('CLAUDE.md', '# Reglas\n')
    await write('CLAUDE.local.md', '# Mías\n')
    expect((await service.overview(repo)).instructions).toEqual({ agentsMd: false, claudeMdIsBridge: false, canMigrate: true })
    const { preview, overview } = await apply({ kind: 'migrateToAgentsMd' })
    expect(preview.errors).toEqual([])
    expect(preview.changes.map((c) => [c.relPath, c.action])).toEqual([
      ['AGENTS.md', 'create'],
      ['CLAUDE.md', 'modify']
    ])
    expect(await read('AGENTS.md')).toBe('# Reglas\n')
    expect(await read('CLAUDE.md')).toBe('@AGENTS.md\n')
    expect(await read('CLAUDE.local.md')).toBe('# Mías\n')
    expect(overview.instructions).toEqual({ agentsMd: true, claudeMdIsBridge: true, canMigrate: false })
  })

  it('pasar con AGENTS.md: se añade al final', async () => {
    await write('CLAUDE.md', '# Solo Claude\n')
    await write('AGENTS.md', '# Común\n')
    await apply({ kind: 'migrateToAgentsMd' })
    expect(await read('AGENTS.md')).toBe('# Común\n\n# Solo Claude\n')
    expect(await read('CLAUDE.md')).toBe('@AGENTS.md\n')
  })

  it('ya pasado: sin cambios y con aviso; sin CLAUDE.md: error', async () => {
    await write('AGENTS.md', '# Común\n')
    expect((await service.preview(repo, { kind: 'migrateToAgentsMd' })).errors).toEqual([NO_CLAUDE_MD_MESSAGE])
    await write('CLAUDE.md', '@AGENTS.md\n')
    const preview = await service.preview(repo, { kind: 'migrateToAgentsMd' })
    expect(preview.changes).toEqual([])
    expect(preview.errors).toEqual([])
    expect(preview.warnings).toEqual([ALREADY_MIGRATED_MESSAGE])
  })

  it('si AGENTS.md cambió desde la vista previa, no escribe nada', async () => {
    await write('CLAUDE.md', '# Reglas\n')
    const preview = await service.preview(repo, { kind: 'migrateToAgentsMd' })
    await write('AGENTS.md', '# Otro\n')
    await expect(service.apply(repo, { kind: 'migrateToAgentsMd' }, preview.baseHashes)).rejects.toThrow(/cambió fuera/)
    expect(await read('CLAUDE.md')).toBe('# Reglas\n')
  })

  it('con CLAUDE.md enlazado no se convierte', async (ctx) => {
    await write('AGENTS.md', '# Común\n')
    try {
      await fs.symlink('AGENTS.md', p('CLAUDE.md'), 'file')
    } catch {
      ctx.skip()
    }
    expect((await service.preview(repo, { kind: 'migrateToAgentsMd' })).errors).toEqual([SYMLINK_MESSAGE])
    expect((await service.overview(repo)).instructions?.canMigrate).toBe(false)
  })

  it('copiar a Grok: vista previa, frontmatter de Grok y nunca pisa sin confirmar', async () => {
    await write('.claude/agents/revisor.md', '---\nname: revisor\ndescription: Revisa\ntools: Read\ncolor: red\n---\n\nCuerpo\n')
    const { preview, overview } = await apply({ kind: 'agentCopyToGrok', file: 'revisor' })
    expect(preview.changes.map((c) => [c.relPath, c.action])).toEqual([['.grok/agents/revisor.md', 'create']])
    expect(await read('.grok/agents/revisor.md')).toBe('---\nname: revisor\ndescription: Revisa\n---\n\nCuerpo\n')
    expect(overview.grokAgents?.map((a) => [a.file, a.name, a.relPath])).toEqual([['revisor', 'revisor', '.grok/agents/revisor.md']])
    // El original sigue en Claude.
    expect(overview.agents.map((a) => a.file)).toEqual(['revisor'])

    await write('.grok/agents/revisor.md', '---\nname: revisor\ndescription: Mío\n---\n')
    const again = await service.preview(repo, { kind: 'agentCopyToGrok', file: 'revisor' })
    expect(again.errors[0]).toMatch(/^Ya existe \.grok\/agents\/revisor\.md/)
    await expect(service.apply(repo, { kind: 'agentCopyToGrok', file: 'revisor' }, again.baseHashes)).rejects.toThrow(/Ya existe/)
    expect(await read('.grok/agents/revisor.md')).toContain('Mío')
    const { preview: forced } = await apply({ kind: 'agentCopyToGrok', file: 'revisor', overwrite: true })
    expect(forced.changes.map((c) => c.action)).toEqual(['modify'])
    expect(await read('.grok/agents/revisor.md')).toContain('Revisa')
  })

  it('subagentes de Grok: editar, renombrar y borrar con el mismo motor; solo en el repo', async () => {
    await apply({ kind: 'grokAgentSave', file: 'a', frontmatter: { name: 'a', description: 'A' }, body: '\nHola\n' })
    expect(await read('.grok/agents/a.md')).toBe('---\nname: a\ndescription: A\n---\n\nHola\n')
    await apply({ kind: 'grokAgentSave', file: 'b', previousFile: 'a', frontmatter: { name: 'b' }, body: '\nHola\n' })
    expect(await exists('.grok/agents/a.md')).toBe(false)
    expect(await read('.grok/agents/b.md')).toContain('name: b')
    await apply({ kind: 'delete', ref: { kind: 'grokAgent', file: 'b' } })
    expect(await exists('.grok/agents/b.md')).toBe(false)

    const space: ConfigRoot = { dir: repo, level: { kind: 'space', spaceId: '31111111-2222-4333-8444-555555555555' } }
    expect((await service.previewAt(space, { kind: 'agentCopyToGrok', file: 'x' })).errors).toEqual([LEVEL_GROK_AGENTS_MESSAGE])
    await expect(service.readAt(space, { kind: 'grokAgent', file: 'x' })).rejects.toThrow(LEVEL_GROK_AGENTS_MESSAGE)
    expect((await service.overviewAt(space)).grokAgents).toEqual([])
  })

  it('«Pasar a AGENTS.md» también en el space', async () => {
    const space: ConfigRoot = { dir: repo, level: { kind: 'space', spaceId: '31111111-2222-4333-8444-555555555555' } }
    await write('CLAUDE.md', '# Space\n')
    const preview = await service.previewAt(space, { kind: 'migrateToAgentsMd' })
    await service.applyAt(space, { kind: 'migrateToAgentsMd' }, preview.baseHashes)
    expect(await read('AGENTS.md')).toBe('# Space\n')
    expect(await read('CLAUDE.md')).toBe('@AGENTS.md\n')
  })
})
