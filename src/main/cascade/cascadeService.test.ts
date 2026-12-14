import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AGENT_DEFAULTS, SUMMARY_INSTRUCTION, type AgentRecord, type HostSettings, type Space } from '@shared/types'
import { ConfigService } from '../config/configService'
import { ConfigWatcher } from '../config/configWatcher'
import { ConfigLevels, machineConfigDir } from '../config/levels'
import { GROK_ORCHESTRATOR_INSTRUCTIONS } from '../providers/grok/grokInstructions'
import { AppStore } from '../store/appStore'
import {
  CascadeService,
  INSTRUCTIONS_TEXT_MAX,
  MCP_CHANGED_MESSAGE,
  MCP_GONE_MESSAGE,
  PRUNE_EVERY_MS,
  SESSION_SETTINGS_ERROR
} from './cascadeService'
import { cascadePaths, LaunchFiles } from './launchFiles'
import { mcpFingerprint } from './resolve'

const SPACE_ID = '31111111-2222-4333-8444-555555555555'
const AGENT_ID = 'aaaaaaaa-2222-4333-8444-555555555555'
const GITHUB = { command: 'gh-mcp', args: ['--stdio'] }

let tmp: string
let userData: string
let equipo: string
let spaceDir: string
let repo: string
let store: AppStore
let watcher: ConfigWatcher
let launchFiles: LaunchFiles
let service: CascadeService
let sessionPath: string
let changed: [Partial<HostSettings>, HostSettings][]
let now: number
let inUse: string[]

const SESSION = () => ({ settingsPath: sessionPath, token: 't', port: 9 })
const repoLevel = () => ({ kind: 'repo', projectPath: repo }) as const
const SPACE = { kind: 'space', spaceId: SPACE_ID } as const

async function writeIn(dir: string, rel: string, content: string): Promise<void> {
  const abs = join(dir, ...rel.split('/'))
  await fs.mkdir(join(abs, '..'), { recursive: true })
  await fs.writeFile(abs, content, 'utf8')
}

const json = async (path: string | null): Promise<unknown> => JSON.parse(await fs.readFile(path as string, 'utf8'))

function newService(): CascadeService {
  const config = new ConfigService({ getDisabledHooks: () => [], setDisabledHooks: () => undefined })
  const levels = new ConfigLevels({ userDataDir: userData, getSpaces: () => store.getSpaces(), config, watcher })
  return new CascadeService({
    store,
    levels,
    config,
    launchFiles,
    dirsInUse: () => inUse,
    onHostSettingsChanged: (patch, settings) => changed.push([patch, settings]),
    now: () => now
  })
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(join(tmpdir(), 'orq-cascade-'))
  userData = join(tmp, 'userData')
  equipo = machineConfigDir(userData)
  spaceDir = join(tmp, 'mi space')
  repo = join(spaceDir, 'app')
  await fs.mkdir(join(repo, '.git'), { recursive: true })
  sessionPath = join(userData, 'claude-session-settings.json')
  await writeIn(userData, 'claude-session-settings.json', JSON.stringify({
    hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:9/hook' }] }] },
    statusLine: { type: 'command', command: 'orquesta-status' }
  }))
  store = new AppStore(userData)
  await store.load()
  const space: Space = { id: SPACE_ID, path: spaceDir, name: 'self', addedAt: '2026-12-12T00:00:00.000Z' }
  store.addSpace(space)
  watcher = new ConfigWatcher({ emit: () => undefined, debounceMs: 50 })
  launchFiles = new LaunchFiles({ dir: cascadePaths(userData).run })
  changed = []
  now = 1_000_000
  inUse = []
  service = newService()
})

afterEach(async () => {
  await watcher.close()
  await launchFiles.clearAll()
  await store.flush()
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** Equipo y space con un poco de todo; el repo, con AGENTS.md y su propio model. */
async function configureLevels(): Promise<void> {
  await writeIn(equipo, 'CLAUDE.md', 'Usa pnpm.\n')
  await writeIn(equipo, '.claude/settings.json', JSON.stringify({
    env: { EQUIPO: '1', COMPARTIDA: 'equipo' },
    permissions: { deny: ['Read(./.env)'] },
    hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'fmt' }] }] }
  }))
  await writeIn(equipo, '.claude/agents/revisor.md', '---\nname: revisor\ndescription: Revisa\n---\nRevisa.')
  await writeIn(equipo, '.claude/skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Despliega\n---\nDespliega.')
  await writeIn(equipo, '.mcp.json', JSON.stringify({ mcpServers: { github: GITHUB, otro: { command: 'x' } } }))
  await writeIn(spaceDir, 'CLAUDE.md', 'Commits en inglés.\n')
  await writeIn(spaceDir, '.claude/settings.json', JSON.stringify({ env: { COMPARTIDA: 'space' }, permissions: { allow: ['Bash(git *)'] } }))
  await writeIn(repo, 'AGENTS.md', '# Agentes\n')
  await writeIn(repo, '.claude/settings.json', JSON.stringify({ model: 'sonnet', env: { EQUIPO: 'repo' } }))
  store.setMcpApproval({ kind: 'machine' }, 'github', mcpFingerprint(GITHUB))
}

describe('CascadeService.prepareLaunch', () => {
  it('sin nada heredado: el settings de la sesión, sin --mcp-config ni --add-dir, y el prompt de siempre por contenido', async () => {
    const prepared = await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })
    // Instalación nueva: sin --model ni --effort, decide la CLI.
    expect(prepared.plan).toMatchObject({ model: null, effort: null, permissionMode: null, orchestrate: true })
    const cascade = prepared.plan.cascade
    expect(cascade).toMatchObject({ settingsPath: null, mcpConfigPath: null, addDir: null })
    expect(cascade.env).toEqual({ CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3' })
    expect(await fs.readFile(cascade.promptPath as string, 'utf8')).toBe(
      `${DEFAULT_AGENT_DEFAULTS.instructions.trim()}\n\n${SUMMARY_INSTRUCTION}`
    )
    expect(prepared.orchestratorAgent).toBeNull()
    expect(prepared.view.inherited).toEqual([])
  })

  it('con equipo y space: un --settings con todo, MCP aprobados, copias para --add-dir y las instrucciones del equipo', async () => {
    await configureLevels()
    store.setHostSettings({ agentDefaults: { ...DEFAULT_AGENT_DEFAULTS, model: 'opus', effort: 'high' } })
    const prepared = await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })
    const { plan } = prepared
    // El model lo fija el settings del repo: no se pasa --model aunque el equipo lo fije.
    expect(plan).toMatchObject({ model: null, effort: 'high', orchestrate: true })

    expect(await json(plan.cascade.settingsPath)).toEqual({
      env: { COMPARTIDA: 'space' },
      permissions: { deny: ['Read(./.env)'], allow: ['Bash(git *)'] },
      hooks: {
        PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'fmt' }] }],
        Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:9/hook' }] }]
      },
      // Orquesta pide siempre que Claude lea AGENTS.md (también va en el settings de sesión).
      pluginConfigs: { 'cc-plugin-agents-md@builtin': { options: { instructionFiles: 'claude-md-and-agents-md' } } },
      statusLine: { type: 'command', command: 'orquesta-status' }
    })
    expect(await json(plan.cascade.mcpConfigPath)).toEqual({ mcpServers: { github: GITHUB } })
    const addDir = plan.cascade.addDir as string
    expect(await fs.readdir(join(addDir, '.claude', 'agents'))).toEqual(['revisor.md'])
    expect(await fs.readFile(join(addDir, '.claude', 'skills', 'deploy', 'SKILL.md'), 'utf8')).toContain('Despliega.')

    const prompt = await fs.readFile(plan.cascade.promptPath as string, 'utf8')
    expect(prompt.startsWith('# Instrucciones del equipo')).toBe(true)
    expect(prompt).toContain('Usa pnpm.')
    // El repo está dentro de la carpeta del space: su CLAUDE.md lo lee Claude Code solo.
    expect(prompt).not.toContain('Commits en inglés.')
    expect(prompt.endsWith(SUMMARY_INSTRUCTION)).toBe(true)

    const mcp = prepared.view.inherited.filter((i) => i.section === 'mcp').map((i) => [i.name, i.section === 'mcp' && i.approved])
    expect(mcp).toEqual([['github', true], ['otro', false]])
  })

  it('el diálogo manda; «No usar aquí» del repo quita lo heredado del lanzamiento', async () => {
    await configureLevels()
    await service.setOptOut(repoLevel(), 'agents', 'revisor', true)
    await service.setOptOut(repoLevel(), 'mcp', 'github', true)
    const prepared = await service.prepareLaunch({
      projectPath: repo,
      kind: 'claude',
      dialog: { model: 'opus', orchestrate: false },
      session: SESSION()
    })
    expect(prepared.plan).toMatchObject({ model: 'opus', orchestrate: false })
    expect(prepared.plan.cascade.mcpConfigPath).toBeNull()
    expect(prepared.plan.cascade.env).toEqual({})
    const addDir = prepared.plan.cascade.addDir as string
    await expect(fs.stat(join(addDir, '.claude', 'agents'))).rejects.toThrow()
    expect(prepared.view.optOuts.agents).toEqual(['revisor'])
  })

  it('un orquestador.md heredado se ofrece para --agent', async () => {
    await writeIn(equipo, '.claude/agents/orquestador.md', '---\nname: orquestador\ndescription: Reparte\n---\nReparte.')
    const prepared = await service.prepareLaunch({ projectPath: repo, kind: 'orchestrator', dialog: {}, session: SESSION() })
    expect(prepared.orchestratorAgent).toBe('orquestador')
    // Con --agent no van las instrucciones del orquestador; el resumen sí.
    expect(await fs.readFile(prepared.plan.cascade.promptPath as string, 'utf8')).toBe(SUMMARY_INSTRUCTION)
  })

  it('un space cuya carpeta es el repo: su settings y su CLAUDE.md son del repo, no se repiten', async () => {
    await fs.mkdir(join(spaceDir, '.git'), { recursive: true })
    await writeIn(spaceDir, 'CLAUDE.md', 'Del repo.\n')
    await writeIn(spaceDir, '.claude/settings.json', JSON.stringify({ env: { A: '1' } }))
    const prepared = await service.prepareLaunch({ projectPath: spaceDir, kind: 'claude', dialog: {}, session: SESSION() })
    expect(prepared.plan.cascade.settingsPath).toBeNull()
    expect(await fs.readFile(prepared.plan.cascade.promptPath as string, 'utf8')).not.toContain('Del repo.')
    expect(prepared.view.settings).toEqual([])
    expect(prepared.view.claudeMd).toEqual([])
  })

  it('el settings del equipo y del space cuenta justo encima de su nivel: sin flag, el valor va en el --settings', async () => {
    await writeIn(equipo, '.claude/settings.json', JSON.stringify({ model: 'sonnet' }))
    await writeIn(spaceDir, '.claude/settings.json', JSON.stringify({ effortLevel: 'low' }))
    const prepared = await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })
    expect(prepared.plan).toMatchObject({ model: null, effort: null })
    expect(await json(prepared.plan.cascade.settingsPath)).toMatchObject({ model: 'sonnet', effortLevel: 'low' })
    expect(prepared.view.agentDefaults.origin).toMatchObject({ model: 'machineFile', effort: 'spaceFile' })
    // `agent-defaults:get-level` ve lo mismo que la vista de la cascada, en cada nivel.
    expect(await service.agentDefaults(repoLevel())).toEqual(prepared.view.agentDefaults)
    expect(await service.agentDefaults(SPACE)).toEqual((await service.view(SPACE)).agentDefaults)
    expect((await service.agentDefaults({ kind: 'machine' })).origin.model).toBe('machineFile')
    // Lo fijado en el space manda sobre el settings del equipo: entonces sí va el flag.
    await service.setAgentDefaults(SPACE, { set: { model: 'haiku' }, unset: [] })
    const lower = await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })
    expect(lower.plan).toMatchObject({ model: 'haiku', effort: null })
  })

  it('sin el settings de la sesión, con settings heredados, no lanza', async () => {
    await configureLevels()
    await fs.rm(sessionPath)
    await expect(service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })).rejects.toThrow(
      SESSION_SETTINGS_ERROR
    )
  })

  it('poda run/ de vez en cuando, sin tocar las carpetas de los agentes vivos', async () => {
    const prune = vi.spyOn(launchFiles, 'prune')
    inUse = ['/vivo']
    await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })
    await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })
    expect(prune).toHaveBeenCalledTimes(1)
    expect(prune).toHaveBeenCalledWith(['/vivo'])
    now += PRUNE_EVERY_MS
    await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })
    expect(prune).toHaveBeenCalledTimes(2)
  })
})

describe('CascadeService.prepareResume', () => {
  const record = (extra: Partial<AgentRecord> = {}): AgentRecord => ({
    id: AGENT_ID,
    title: 'a',
    projectPath: repo,
    kind: 'claude',
    agentName: null,
    worktree: null,
    branch: 'main',
    model: null,
    effort: null,
    permissionMode: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    lastStatus: 'closed',
    ...extra
  })

  it('la cascada de ahora con el modo orquestador del registro', async () => {
    await configureLevels()
    const orch = await service.prepareResume(record({ orchestrate: true }), SESSION())
    expect(orch.env).toEqual({ CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3' })
    expect(orch.mcpConfigPath).not.toBeNull()
    expect(await fs.readFile(orch.promptPath as string, 'utf8')).toContain(DEFAULT_AGENT_DEFAULTS.instructions.trim())
    const plain = await service.prepareResume(record(), SESSION())
    expect(plain.env).toEqual({})
    expect(await fs.readFile(plain.promptPath as string, 'utf8')).not.toContain(DEFAULT_AGENT_DEFAULTS.instructions.trim())
  })

  it('un repo que ya no es de ningún space: el equipo y el repo', async () => {
    await configureLevels()
    store.removeSpace(SPACE_ID)
    const cascade = await service.prepareResume(record(), SESSION())
    const settings = (await json(cascade.settingsPath)) as Record<string, unknown>
    expect(settings['env']).toEqual({ COMPARTIDA: 'equipo' })
    expect(settings['permissions']).toEqual({ deny: ['Read(./.env)'] })
  })
})

describe('CascadeService: canales', () => {
  it('cascade:view en el equipo, el space y el repo', async () => {
    await configureLevels()
    const machine = await service.view({ kind: 'machine' })
    expect(machine.inherited).toEqual([])
    expect(machine.ownMcp.map((m) => [m.name, m.approved])).toEqual([['github', true], ['otro', false]])
    const space = await service.view(SPACE)
    expect(space.inherited.map((i) => [i.section, i.name])).toEqual([
      ['agents', 'revisor'],
      ['skills', 'deploy'],
      ['mcp', 'github'],
      ['mcp', 'otro'],
      ['hooks', expect.stringMatching(/^[0-9a-f]{64}$/)]
    ])
    const repoView = await service.view(repoLevel())
    expect(repoView.claudeMd.map((c) => c.from.kind)).toEqual(['machine', 'space'])
    expect(repoView.agentDefaults.resolved.model).toBe('sonnet')
    expect(repoView.agentDefaults.origin.model).toBe('repoFile')
  })

  it('«No usar aquí» en el space vale para sus repos; volver a usar lo devuelve', async () => {
    await configureLevels()
    const view = await service.setOptOut(SPACE, 'skills', 'deploy', true)
    expect(view.optOuts.skills).toEqual(['deploy'])
    const fromRepo = (await service.view(repoLevel())).inherited.find((i) => i.section === 'skills')
    expect(fromRepo?.optedOutAt).toBe('space')
    await service.setOptOut(SPACE, 'skills', 'deploy', false)
    expect((await service.view(repoLevel())).inherited.find((i) => i.section === 'skills')?.optedOutAt).toBeNull()
  })

  it('cascade:approve-mcp con la huella vista; si cambió o ya no está, falla', async () => {
    await configureLevels()
    const otro = mcpFingerprint({ command: 'x' })
    await expect(service.approveMcp({ kind: 'machine' }, 'otro', 'f'.repeat(64))).rejects.toThrow(MCP_CHANGED_MESSAGE)
    await expect(service.approveMcp({ kind: 'machine' }, 'nada', otro)).rejects.toThrow(MCP_GONE_MESSAGE)
    const view = await service.approveMcp({ kind: 'machine' }, 'otro', otro)
    expect(view.ownMcp.find((m) => m.name === 'otro')?.approved).toBe(true)
    // Cambia fuera de la app: deja de estar aprobado.
    await writeIn(equipo, '.mcp.json', JSON.stringify({ mcpServers: { github: GITHUB, otro: { command: 'y' } } }))
    expect((await service.view({ kind: 'machine' })).ownMcp.find((m) => m.name === 'otro')?.approved).toBe(false)
  })

  it('agent-defaults: en el equipo cambia HostSettings y avisa; en el space y el repo, su parche', async () => {
    const machine = await service.setAgentDefaults({ kind: 'machine' }, { set: { model: 'sonnet' }, unset: ['effort'] })
    expect(store.getHostSettings().agentDefaults).toMatchObject({ model: 'sonnet', effort: DEFAULT_AGENT_DEFAULTS.effort })
    expect(changed).toHaveLength(1)
    expect(changed[0]?.[0]).toEqual({ agentDefaults: store.getHostSettings().agentDefaults })
    expect(machine.resolved.model).toBe('sonnet')
    expect(machine.origin.model).toBe('machine')

    const space = await service.setAgentDefaults(SPACE, { set: { effort: 'max' }, unset: [] })
    expect(store.getAgentDefaultsPatch(SPACE)).toEqual({ effort: 'max' })
    expect(space.resolved.effort).toBe('max')
    expect(space.origin.effort).toBe('space')

    await writeIn(repo, '.claude/settings.json', JSON.stringify({ permissions: { defaultMode: 'plan' } }))
    const repoView = await service.setAgentDefaults(repoLevel(), { set: { permissionMode: 'acceptEdits' }, unset: [] })
    expect(repoView.resolved.permissionMode).toBe('plan')
    expect(repoView.origin.permissionMode).toBe('repoFile')
    expect(repoView.spaceName).toBe('self')
    expect(await service.agentDefaults(repoLevel())).toEqual(repoView)
    const cleared = await service.setAgentDefaults(repoLevel(), { set: {}, unset: ['permissionMode'] })
    expect(store.getAgentDefaultsPatch(repoLevel())).toEqual({})
    expect(cleared.resolved.effort).toBe('max')
    expect(cleared.origin.effort).toBe('space')
  })
})

describe('agentes que se coordinan (MCP de Orquesta)', () => {
  it('apagado: nada de Orquesta en --mcp-config ni en el --settings', async () => {
    const prepared = await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })
    expect(prepared.plan.cascade).toMatchObject({ mcpConfigPath: null, settingsPath: null, mcp: false })
  })

  it('encendido: la entrada orquesta con variables, el permiso, y la misma carpeta para la misma política', async () => {
    await service.setAgentDefaults(SPACE, { set: { linksEnabled: true }, unset: [] })
    // Un `orquesta` heredado no se pasa nunca: el nombre es nuestro.
    await writeIn(equipo, '.mcp.json', JSON.stringify({ mcpServers: { github: GITHUB, orquesta: { command: 'x' } } }))
    store.setMcpApproval({ kind: 'machine' }, 'github', mcpFingerprint(GITHUB))
    store.setMcpApproval({ kind: 'machine' }, 'orquesta', mcpFingerprint({ command: 'x' }))
    const a = await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })
    const b = await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: SESSION() })
    expect(a.plan.cascade.mcp).toBe(true)
    expect(a.plan.cascade.runDir).toBe(b.plan.cascade.runDir)
    const mcp = (await json(a.plan.cascade.mcpConfigPath)) as { mcpServers: Record<string, unknown> }
    expect(mcp.mcpServers['orquesta']).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:${ORQUESTA_MCP_PORT}/mcp',
      headers: { Authorization: 'Bearer ${ORQUESTA_MCP_TOKEN}' }
    })
    expect(mcp.mcpServers['github']).toEqual(GITHUB)
    const settings = (await json(a.plan.cascade.settingsPath)) as { permissions: { allow: string[] }; hooks: unknown }
    expect(settings.permissions.allow).toContain('mcp__orquesta')
    expect(settings.hooks).toBeDefined()
    // Al reanudar, la política de ahora.
    const record = { id: AGENT_ID, projectPath: repo, kind: 'claude', orchestrate: true } as AgentRecord
    expect((await service.prepareResume(record, SESSION())).mcp).toBe(true)
    await service.setAgentDefaults(SPACE, { set: { linksEnabled: false }, unset: [] })
    expect((await service.prepareResume(record, SESSION())).mcp).toBe(false)
  })

  it('«ver otras máquinas» solo en el equipo', async () => {
    await expect(service.setAgentDefaults(SPACE, { set: { linksSee: 'all' }, unset: [] })).rejects.toThrow(/equipo/)
    const machine = await service.setAgentDefaults({ kind: 'machine' }, { set: { linksSee: 'all' }, unset: [] })
    expect(machine.resolved.linksSee).toBe('all')
  })
})

describe('AGENTS.md siempre para Claude', () => {
  it('sin servidor de hooks ni nada heredado: un --settings propio con el pluginConfigs', async () => {
    const prepared = await service.prepareLaunch({ projectPath: repo, kind: 'claude', dialog: {}, session: null })
    expect(await json(prepared.plan.cascade.settingsPath)).toEqual({
      pluginConfigs: { 'cc-plugin-agents-md@builtin': { options: { instructionFiles: 'claude-md-and-agents-md' } } }
    })
  })
})

describe('Grok: instrucciones de encima por --rules', () => {
  it('lleva el CLAUDE.md y el AGENTS.md del equipo y del space (también con el repo dentro), y después lo de orquestador', async () => {
    await writeIn(equipo, 'CLAUDE.md', '@AGENTS.md\n')
    await writeIn(equipo, 'AGENTS.md', 'Usa pnpm.\n')
    await writeIn(spaceDir, 'CLAUDE.md', 'Commits en inglés.\n')
    const { text, orchestrate } = await service.providerInstructions(repo, 'claude', false)
    expect(orchestrate).toBe(false)
    expect(text.startsWith('# Instrucciones del equipo')).toBe(true)
    expect(text).toContain('Usa pnpm.')
    expect(text).not.toContain('@AGENTS.md')
    expect(text).toContain('Commits en inglés.')
    expect(text.endsWith(SUMMARY_INSTRUCTION)).toBe(true)
  })

  it('sin nada encima: solo lo de siempre; demasiado largo: error claro', async () => {
    expect((await service.providerInstructions(repo, 'claude', false)).text).toBe(SUMMARY_INSTRUCTION)
    await writeIn(equipo, 'AGENTS.md', 'x'.repeat(INSTRUCTIONS_TEXT_MAX))
    await expect(service.providerInstructions(repo, 'claude', false)).rejects.toThrow(/línea de comandos/)
  })

  it('modo orquestador: las instrucciones propias de Grok, no las de Claude; las escritas a mano, tal cual', async () => {
    const own = await service.providerInstructions(repo, 'claude', true)
    expect(own.text).toBe(`${GROK_ORCHESTRATOR_INSTRUCTIONS}\n\n${SUMMARY_INSTRUCTION}`)
    expect(own.text).not.toContain('Agent)')
    await service.setAgentDefaults(repoLevel(), { set: { instructions: 'Reparte el trabajo.' }, unset: [] })
    expect((await service.providerInstructions(repo, 'claude', true)).text).toBe(`Reparte el trabajo.\n\n${SUMMARY_INSTRUCTION}`)
  })
})

describe('«Nuevos agentes» de Grok', () => {
  it('por nivel, resueltos al lanzar y sin mezclarse con los de Claude', async () => {
    await service.setProviderDefaults('grok', { kind: 'machine' }, { set: { model: 'grok-4.5', effort: 'low' }, unset: [] })
    await service.setProviderDefaults('grok', SPACE, { set: { effort: 'high' }, unset: [] })
    const view = await service.setProviderDefaults('grok', repoLevel(), { set: { permissionMode: 'plan' }, unset: [] })
    expect(view.resolved).toEqual({ model: 'grok-4.5', effort: 'high', permissionMode: 'plan' })
    expect(view.origin).toEqual({ model: 'machine', effort: 'space', permissionMode: 'repo' })
    expect(view.spaceName).toBe('self')

    // Al lanzar: lo de la petición manda campo a campo.
    expect(await service.providerLaunchDefaults('grok', repo, { effort: 'max' })).toEqual({
      model: 'grok-4.5',
      effort: 'max',
      permissionMode: 'plan'
    })

    // Los de Claude no cambian, y los de Grok no aparecen en ellos.
    const claude = await service.agentDefaults(repoLevel())
    expect(claude.resolved).toMatchObject({
      model: DEFAULT_AGENT_DEFAULTS.model,
      effort: DEFAULT_AGENT_DEFAULTS.effort,
      permissionMode: null
    })
    expect(store.getHostSettings().agentDefaults).toEqual(DEFAULT_AGENT_DEFAULTS)

    // Quitar del repo vuelve a heredar.
    const unset = await service.setProviderDefaults('grok', repoLevel(), { set: {}, unset: ['permissionMode'] })
    expect(unset.resolved.permissionMode).toBeNull()
    expect(unset.origin.permissionMode).toBe('cli')
  })

  it('catálogos de Grok y nunca Claude', async () => {
    await expect(
      service.setProviderDefaults('grok', repoLevel(), { set: { permissionMode: 'acceptEdits' }, unset: [] })
    ).rejects.toThrow(/permisos/)
    await expect(service.providerDefaults('claude' as 'grok', repoLevel())).rejects.toThrow(/Claude/)
  })

  it('un repo que ya no es de ningún space: lo del equipo', async () => {
    await service.setProviderDefaults('grok', { kind: 'machine' }, { set: { model: 'grok-4.5' }, unset: [] })
    expect((await service.providerLaunchDefaults('grok', join(tmp, 'fuera'), {})).model).toBe('grok-4.5')
  })
})
