import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DisabledHook } from '@shared/config'
import { recordProvider } from '@shared/providers'
import type { AccountRecord, AgentRecord, DevServerConfig, RateLimits, Space } from '@shared/types'
import {
  DEFAULT_AGENT_DEFAULTS,
  DEFAULT_CLIENT_PREFS,
  DEFAULT_HOST_SETTINGS,
  DEFAULT_ORCHESTRATOR_INSTRUCTIONS
} from '@shared/types'
import {
  AppStore,
  normalizeAccounts,
  normalizeAgentDefaultsPatch,
  normalizeClientPrefs,
  normalizeHostSettings,
  normalizeResumeOnStart,
  normalizeSettings,
  STORE_FILE,
  writeFileAtomic,
  type StoredSettings
} from './appStore'
import { LEGACY_AGENT_DEFAULTS, LEGACY_ORCHESTRATOR_INSTRUCTIONS } from './legacyDefaults'

let dir = ''

/** Los dos lados juntos, como se guardan en `settings` de `orquesta.json`. */
const DEFAULT_SETTINGS: StoredSettings = { ...DEFAULT_CLIENT_PREFS, ...DEFAULT_HOST_SETTINGS }
/** Los de un `orquesta.json` que ya existía y no fija «Nuevos agentes»: los de antes de 1.4.3. */
const LEGACY_SETTINGS: StoredSettings = { ...DEFAULT_SETTINGS, agentDefaults: LEGACY_AGENT_DEFAULTS }

function settingsOf(s: AppStore): StoredSettings {
  return { ...s.getClientPrefs(), ...s.getHostSettings() }
}

const space: Space = {
  id: '11111111-2222-4333-8444-555555555555',
  path: 'C:\\dev',
  name: 'dev',
  addedAt: '2026-12-03T10:00:00.000Z'
}

function agent(id: string, lastStatus: AgentRecord['lastStatus']): AgentRecord {
  return {
    id,
    title: 'Revisión "UI" home',
    projectPath: 'C:\\dev\\a',
    kind: 'claude',
    agentName: null,
    worktree: { slug: 'dos', path: 'C:\\dev\\a\\.claude\\worktrees\\dos', baseRef: 'origin/main' },
    branch: 'worktree-dos',
    model: null,
    effort: 'high',
    permissionMode: null,
    createdAt: '2026-12-03T10:00:00.000Z',
    lastStatus
  }
}

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orquesta-store-'))
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('AppStore', () => {
  it('sin archivo: vacío', async () => {
    const store = new AppStore(dir)
    await store.load()
    expect(store.getSpacesState()).toEqual({ spaces: [], activeSpaceId: null })
    expect(store.getAgents()).toEqual([])
  })

  it('ida y vuelta; running/closing pasan a closed al cargar', async () => {
    const a = new AppStore(dir)
    await a.load()
    a.addSpace(space)
    a.setActiveSpace(space.id)
    a.upsertAgent(agent('aaaaaaaa-2222-4333-8444-555555555555', 'running'))
    a.upsertAgent(agent('bbbbbbbb-2222-4333-8444-555555555555', 'closing'))
    a.upsertAgent(agent('cccccccc-2222-4333-8444-555555555555', 'error'))
    await a.flush()

    const b = new AppStore(dir)
    await b.load()
    expect(b.getSpacesState()).toEqual({ spaces: [space], activeSpaceId: space.id })
    expect(b.getAgents().map((r) => r.lastStatus)).toEqual(['closed', 'closed', 'error'])
    expect(b.getAgents()[0]?.title).toBe('Revisión "UI" home')
    await b.flush()
  })

  it('upsert reemplaza por id', async () => {
    const s = new AppStore(dir)
    await s.load()
    const r = agent('aaaaaaaa-2222-4333-8444-555555555555', 'running')
    s.upsertAgent(r)
    s.upsertAgent({ ...r, lastStatus: 'closed' })
    expect(s.getAgents()).toHaveLength(1)
    expect(s.getAgents()[0]?.lastStatus).toBe('closed')
    await s.flush()
  })

  it('getAgent devuelve una copia; removeAgent borra y se guarda (archivedAt y endedWithApp, ida y vuelta)', async () => {
    const a = new AppStore(dir)
    await a.load()
    a.upsertAgent({ ...agent('aaaaaaaa-2222-4333-8444-555555555555', 'closed'), archivedAt: '2026-12-03T11:00:00.000Z' })
    a.upsertAgent({ ...agent('bbbbbbbb-2222-4333-8444-555555555555', 'closed'), endedWithApp: true })
    const copy = a.getAgent('aaaaaaaa-2222-4333-8444-555555555555')
    expect(copy?.archivedAt).toBe('2026-12-03T11:00:00.000Z')
    if (copy) copy.title = 'otro'
    expect(a.getAgents()[0]?.title).toBe('Revisión "UI" home')
    expect(a.getAgent('cccccccc-2222-4333-8444-555555555555')).toBeUndefined()
    expect(a.removeAgent('aaaaaaaa-2222-4333-8444-555555555555')).toBe(true)
    expect(a.removeAgent('aaaaaaaa-2222-4333-8444-555555555555')).toBe(false)
    await a.flush()

    const b = new AppStore(dir)
    await b.load()
    expect(b.getAgents().map((r) => r.id)).toEqual(['bbbbbbbb-2222-4333-8444-555555555555'])
    expect(b.getAgents()[0]?.endedWithApp).toBe(true)
    await b.flush()
  })

  it('archivo corrupto: se copia a .corrupt-<fecha> y empieza vacío', async () => {
    await fs.writeFile(join(dir, STORE_FILE), '{ esto no es json', 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect(s.getSpacesState().spaces).toEqual([])
    const files = await fs.readdir(dir)
    const backup = files.find((f) => f.startsWith(`${STORE_FILE}.corrupt-`))
    expect(backup).toBeDefined()
    expect(await fs.readFile(join(dir, backup as string), 'utf8')).toBe('{ esto no es json')
  })

  it('un BOM al principio no lo hace corrupto', async () => {
    const data = { version: 1, spaces: [], activeSpaceId: null, agents: [] }
    await fs.writeFile(join(dir, STORE_FILE), '\uFEFF' + JSON.stringify(data), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect((await fs.readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(false)
  })

  it('JSON válido con esquema inválido también cuenta como corrupto', async () => {
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify({ version: 1, spaces: [{ id: 'x' }] }), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect(s.getSpacesState().spaces).toEqual([])
    expect((await fs.readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(true)
  })
})

describe('writeFileAtomic', () => {
  it('reemplaza el contenido y no deja temporales', async () => {
    const file = join(dir, 'x.json')
    await writeFileAtomic(file, 'uno')
    await writeFileAtomic(file, 'dos')
    expect(await fs.readFile(file, 'utf8')).toBe('dos')
    expect(await fs.readdir(dir)).toEqual(['x.json'])
  })

  it('escrituras concurrentes: el archivo final es una de ellas completa', async () => {
    const file = join(dir, 'y.json')
    const contents = Array.from({ length: 10 }, (_, i) => JSON.stringify({ i, pad: 'x'.repeat(10000) }))
    await Promise.all(contents.map((c) => writeFileAtomic(file, c)))
    expect(contents).toContain(await fs.readFile(file, 'utf8'))
    expect((await fs.readdir(dir)).filter((f) => f.includes('.tmp-'))).toEqual([])
  })
})

describe('AppStore: proyectos externos de un space', () => {
  it('añadir sin repetir, quitar y guardar (ida y vuelta)', async () => {
    const a = new AppStore(dir)
    await a.load()
    a.addSpace({ ...space })
    expect(a.addExtraProject(space.id, 'D:\\otros\\web')).toBe(true)
    expect(a.addExtraProject(space.id, 'D:\\otros\\web\\')).toBe(false)
    expect(a.addExtraProject(space.id, 'D:\\otros\\api')).toBe(true)
    expect(a.addExtraProject('99999999-2222-4333-8444-555555555555', 'D:\\x')).toBe(false)
    expect(a.removeExtraProject(space.id, 'D:\\otros\\api')).toBe(true)
    expect(a.removeExtraProject(space.id, 'D:\\otros\\api')).toBe(false)
    await a.flush()

    const b = new AppStore(dir)
    await b.load()
    expect(b.getSpacesState().spaces[0]?.extraProjects).toEqual(['D:\\otros\\web'])
  })
})

describe('AppStore: proveedor de los agentes', () => {
  it('un agente guardado sin provider se carga entero y es de Claude', async () => {
    const old = { version: 1, spaces: [space], activeSpaceId: space.id, agents: [agent('aaaaaaaa-2222-4333-8444-555555555555', 'closed')] }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(old), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    const [loaded] = s.getAgents()
    expect(loaded).toEqual(agent('aaaaaaaa-2222-4333-8444-555555555555', 'closed'))
    expect(loaded && recordProvider(loaded)).toBe('claude')
    expect((await fs.readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(false)
  })

  it('provider: ida y vuelta', async () => {
    const a = new AppStore(dir)
    await a.load()
    a.upsertAgent({ ...agent('aaaaaaaa-2222-4333-8444-555555555555', 'closed'), provider: 'claude' })
    await a.flush()
    const b = new AppStore(dir)
    await b.load()
    expect(b.getAgents()[0]?.provider).toBe('claude')
  })

  it('agentes uno a uno: uno inválido se descarta sin apartar el archivo; Grok y uno desconocido se conservan', async () => {
    const ok = agent('aaaaaaaa-2222-4333-8444-555555555555', 'closed')
    const grok = { ...agent('bbbbbbbb-2222-4333-8444-555555555555', 'closed'), provider: 'grok', effort: 'minimal', permissionMode: 'bypassPermissions' }
    const future = { ...agent('cccccccc-2222-4333-8444-555555555555', 'closed'), provider: 'codex' }
    const broken = { id: 'dddddddd-2222-4333-8444-555555555555', title: 7 }
    const file = { version: 1, spaces: [space], activeSpaceId: space.id, agents: [ok, broken, grok, future, ok, 'nada'] }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(file), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect(s.getAgents().map((a) => a.id)).toEqual([ok.id, grok.id, future.id])
    expect(s.getAgent(grok.id)).toMatchObject({ provider: 'grok', effort: 'minimal', permissionMode: 'bypassPermissions' })
    const kept = s.getAgent(future.id)
    expect(kept?.provider).toBe('codex')
    // Nunca se trata como Claude.
    expect(kept && recordProvider(kept)).toBeNull()
    expect(s.getSpaces()).toHaveLength(1)
    expect((await fs.readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(false)
  })
})

describe('AppStore: ajustes y migración desde la Fase 1', () => {
  it('orquesta.json de la Fase 1 (sin settings ni currentSessionId) carga con los valores por defecto', async () => {
    const phase1 = {
      version: 1,
      spaces: [space],
      activeSpaceId: space.id,
      agents: [agent('aaaaaaaa-2222-4333-8444-555555555555', 'closed')]
    }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(phase1), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect(s.getSpacesState().spaces).toEqual([space])
    expect(s.getAgents()[0]?.currentSessionId).toBeUndefined()
    expect(settingsOf(s)).toEqual(LEGACY_SETTINGS)
    expect((await fs.readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(false)
  })

  it('settings y currentSessionId: ida y vuelta', async () => {
    const a = new AppStore(dir)
    await a.load()
    expect(a.setClientPrefs({ volume: 0.2, soundEnabled: false })).toEqual({ soundEnabled: false, volume: 0.2, theme: 'dark', checkUpdates: true })
    a.upsertAgent({
      ...agent('aaaaaaaa-2222-4333-8444-555555555555', 'closed'),
      currentSessionId: 'bbbbbbbb-2222-4333-8444-555555555555'
    })
    await a.flush()
    const b = new AppStore(dir)
    await b.load()
    expect(settingsOf(b)).toEqual({ soundEnabled: false, volume: 0.2, theme: 'dark', checkUpdates: true, agentDefaults: DEFAULT_AGENT_DEFAULTS, voiceLanguage: 'spanish' })
    expect(b.getAgents()[0]?.currentSessionId).toBe('bbbbbbbb-2222-4333-8444-555555555555')
  })

  it('ajustes inválidos en disco: se corrige solo esa clave, sin apartar el archivo', async () => {
    const data = { version: 1, spaces: [], activeSpaceId: null, agents: [], settings: { volume: 7, soundEnabled: false, showCost: false, extra: 1 } }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(data), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    // `showCost` (Fase 2) y claves desconocidas se ignoran; el volumen inválido vuelve al valor por defecto.
    expect(settingsOf(s)).toEqual({ ...LEGACY_SETTINGS, soundEnabled: false })
    expect((await fs.readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(false)
  })

  it('checkUpdates: por defecto true, se respeta false y un valor raro vuelve al defecto', () => {
    expect(normalizeSettings({ soundEnabled: false }).checkUpdates).toBe(true)
    expect(normalizeSettings({ checkUpdates: false }).checkUpdates).toBe(false)
    expect(normalizeSettings({ checkUpdates: 'no' }).checkUpdates).toBe(true)
  })

  it('voiceLanguage: por defecto spanish, admite null y otro idioma; un valor raro vuelve al defecto', () => {
    expect(normalizeSettings({}).voiceLanguage).toBe('spanish')
    expect(normalizeSettings({ voiceLanguage: null }).voiceLanguage).toBeNull()
    expect(normalizeSettings({ voiceLanguage: 'english' }).voiceLanguage).toBe('english')
    expect(normalizeSettings({ voiceLanguage: 42 }).voiceLanguage).toBe('spanish')
    expect(normalizeSettings({ voiceLanguage: '"; rm -rf' }).voiceLanguage).toBe('spanish')
  })

  it('agentDefaults.summary: por defecto true y se respeta false', () => {
    expect(normalizeSettings({}).agentDefaults.summary).toBe(true)
    expect(normalizeSettings({ agentDefaults: { summary: false } }).agentDefaults.summary).toBe(false)
    expect(normalizeSettings({ agentDefaults: { summary: 'sí' } }).agentDefaults.summary).toBe(true)
  })

  it('setClientPrefs y setHostSettings rechazan valores fuera de rango', async () => {
    const s = new AppStore(dir)
    await s.load()
    expect(() => s.setClientPrefs({ volume: 2 })).toThrow()
    expect(() => s.setHostSettings({ voiceLanguage: '"; rm -rf' })).toThrow()
    expect(settingsOf(s)).toEqual(DEFAULT_SETTINGS)
  })

  it('servers: opcional, se descartan uno a uno los no válidos y hacen ida y vuelta', async () => {
    const good: DevServerConfig = {
      id: 'cccccccc-2222-4333-8444-555555555555',
      projectPath: 'C:\\dev\\a',
      name: 'web · dev',
      command: 'pnpm dev',
      cwd: 'web',
      port: 3000,
      env: { NODE_ENV: 'development' }
    }
    const bad = [
      { ...good, id: 'no-uuid' },
      { ...good, id: 'dddddddd-2222-4333-8444-555555555555', cwd: '../fuera' },
      { ...good, id: 'eeeeeeee-2222-4333-8444-555555555555', command: 'a\nb' },
      'basura'
    ]
    const data = { version: 1, spaces: [], activeSpaceId: null, agents: [], servers: [good, ...bad] }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(data), 'utf8')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const a = new AppStore(dir)
    await a.load()
    warn.mockRestore()
    expect(a.getServers()).toEqual([good])
    expect((await fs.readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(false)

    a.setServers([...a.getServers(), { ...good, id: 'ffffffff-2222-4333-8444-555555555555', port: null }])
    await a.flush()
    const b = new AppStore(dir)
    await b.load()
    expect(b.getServers().map((s) => [s.id, s.port])).toEqual([
      [good.id, 3000],
      ['ffffffff-2222-4333-8444-555555555555', null]
    ])

    // Un archivo de la Fase 2 (sin `servers`) carga con la lista vacía.
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify({ version: 1, spaces: [], activeSpaceId: null, agents: [] }), 'utf8')
    const c = new AppStore(dir)
    await c.load()
    expect(c.getServers()).toEqual([])
  })

  it('disabledHooks: opcional, se descartan uno a uno los no válidos y hacen ida y vuelta', async () => {
    const good: DisabledHook = {
      id: 'cccccccc-2222-4333-8444-555555555555',
      level: { kind: 'repo', projectPath: 'C:\\dev\\a' },
      scope: 'local',
      event: 'PreToolUse',
      matcher: 'Bash',
      hook: { type: 'command', command: 'echo hola', extra: [1, { a: null }] },
      disabledAt: '2026-12-03T10:00:00.000Z'
    }
    const ofSpace: DisabledHook = {
      ...good,
      id: 'eeeeeeee-2222-4333-8444-555555555555',
      level: { kind: 'space', spaceId: 'ffffffff-2222-4333-8444-555555555555' },
      scope: 'shared'
    }
    const bad = [
      { ...good, id: 'no-uuid' },
      { ...good, id: 'dddddddd-2222-4333-8444-555555555555', scope: 'user' },
      { ...good, id: 'abababab-2222-4333-8444-555555555555', level: { kind: 'space', spaceId: 'no-uuid' } },
      7
    ]
    const data = { version: 1, spaces: [], activeSpaceId: null, agents: [], disabledHooks: [good, ofSpace, ...bad] }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(data), 'utf8')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const a = new AppStore(dir)
    await a.load()
    warn.mockRestore()
    expect(a.getDisabledHooks()).toEqual([good, ofSpace])
    a.setDisabledHooks([])
    await a.flush()
    const b = new AppStore(dir)
    await b.load()
    expect(b.getDisabledHooks()).toEqual([])
    expect(b.getSpacesState().spaces).toEqual([])
  })

  it('disabledHooks anteriores a los niveles (`projectPath`): pasan al nivel repo y se guardan así', async () => {
    const legacy = {
      id: 'cccccccc-2222-4333-8444-555555555555',
      projectPath: 'C:\\dev\\a',
      scope: 'local',
      event: 'PreToolUse',
      matcher: 'Bash',
      hook: { type: 'command', command: 'echo hola' },
      disabledAt: '2026-12-03T10:00:00.000Z'
    }
    const data = { version: 1, spaces: [], activeSpaceId: null, agents: [], disabledHooks: [legacy] }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(data), 'utf8')
    const a = new AppStore(dir)
    await a.load()
    const { projectPath, ...rest } = legacy
    const migrated: DisabledHook = { ...rest, scope: 'local', level: { kind: 'repo', projectPath } }
    expect(a.getDisabledHooks()).toEqual([migrated])
    a.setDisabledHooks(a.getDisabledHooks())
    await a.flush()
    const saved = JSON.parse(await fs.readFile(join(dir, STORE_FILE), 'utf8')) as { disabledHooks: unknown[] }
    expect(saved.disabledHooks).toEqual([migrated])
  })
})

describe('AppStore: predeterminados de agentes (1.0.3)', () => {
  it('orquesta.json antiguo sin agentDefaults: los valores por defecto de entonces', async () => {
    const old = { version: 1, spaces: [], activeSpaceId: null, agents: [], settings: { soundEnabled: false, volume: 0.3, theme: 'light', checkUpdates: true } }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(old), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect(settingsOf(s)).toEqual({ soundEnabled: false, volume: 0.3, theme: 'light', checkUpdates: true, agentDefaults: LEGACY_AGENT_DEFAULTS, voiceLanguage: 'spanish' })
    expect(s.getAllRateLimits()).toEqual({})
  })

  it('campo a campo: lo válido se conserva y lo inválido vuelve al defecto', () => {
    const settings = normalizeSettings({
      theme: 'dim',
      agentDefaults: { model: 'sonnet', maxConcurrentSubagents: 999, orchestrate: false, instructions: 42, subagentModel: 'haiku', extra: 1 }
    })
    expect(settings.theme).toBe('dim')
    expect(settings.agentDefaults).toEqual({
      ...LEGACY_AGENT_DEFAULTS,
      model: 'sonnet',
      orchestrate: false,
      subagentModel: 'haiku'
    })
    expect(normalizeSettings({ agentDefaults: 'raro' }).agentDefaults).toEqual(LEGACY_AGENT_DEFAULTS)
  })
})

describe('AppStore: migración de «Nuevos agentes» a 1.4.3', () => {
  it('instalación nueva: modelo y esfuerzo sin fijar, también tras guardar y volver a cargar', async () => {
    const a = new AppStore(dir)
    await a.load()
    expect(a.getHostSettings().agentDefaults).toMatchObject({ model: null, effort: null })
    a.setClientPrefs({ volume: 0.5 })
    await a.flush()
    const b = new AppStore(dir)
    await b.load()
    expect(b.getHostSettings().agentDefaults).toEqual(DEFAULT_AGENT_DEFAULTS)
  })

  it('instalación de antes: conserva lo guardado (también null) y lo que falte vale opus y high', async () => {
    const saved = { model: 'sonnet', effort: null, instructions: LEGACY_ORCHESTRATOR_INSTRUCTIONS }
    const old = { version: 1, spaces: [], activeSpaceId: null, agents: [], settings: { agentDefaults: saved } }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(old), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect(s.getHostSettings().agentDefaults).toEqual({
      ...DEFAULT_AGENT_DEFAULTS,
      model: 'sonnet',
      effort: null,
      instructions: DEFAULT_ORCHESTRATOR_INSTRUCTIONS
    })
    expect(normalizeSettings({ agentDefaults: { summary: false } }).agentDefaults).toMatchObject({ model: 'opus', effort: 'high' })
  })

  it('las instrucciones viejas por defecto pasan a las nuevas, en el equipo y por nivel; las cambiadas se quedan', () => {
    const crlf = LEGACY_ORCHESTRATOR_INSTRUCTIONS.replace(/\n/g, '\r\n')
    expect(normalizeSettings({ agentDefaults: { instructions: crlf } }).agentDefaults.instructions).toBe(
      DEFAULT_ORCHESTRATOR_INSTRUCTIONS
    )
    const custom = `${LEGACY_ORCHESTRATOR_INSTRUCTIONS}\n- Y tests siempre.`
    expect(normalizeSettings({ agentDefaults: { instructions: custom } }).agentDefaults.instructions).toBe(custom)
    expect(normalizeAgentDefaultsPatch({ instructions: LEGACY_ORCHESTRATOR_INSTRUCTIONS, model: 'opus' })).toEqual({
      instructions: DEFAULT_ORCHESTRATOR_INSTRUCTIONS,
      model: 'opus'
    })
    expect(normalizeAgentDefaultsPatch({ instructions: 'Reparte.' })).toEqual({ instructions: 'Reparte.' })
  })
})

describe('AppStore: preferencias del visor y ajustes del anfitrión', () => {
  const OLD_SETTINGS_KEYS = ['soundEnabled', 'volume', 'theme', 'checkUpdates', 'agentDefaults', 'voiceLanguage']

  it('la división no pierde ni repite claves de los ajustes de antes', () => {
    const client = Object.keys(DEFAULT_CLIENT_PREFS)
    const host = Object.keys(DEFAULT_HOST_SETTINGS)
    expect(client.filter((k) => host.includes(k))).toEqual([])
    expect([...client, ...host].sort()).toEqual([...OLD_SETTINGS_KEYS].sort())
    expect(Object.keys(normalizeClientPrefs({})).sort()).toEqual([...client].sort())
    expect(Object.keys(normalizeHostSettings({})).sort()).toEqual([...host].sort())
  })

  it('cada lado lee solo lo suyo del mismo `settings`', () => {
    const raw = { soundEnabled: false, theme: 'light', voiceLanguage: 'english', agentDefaults: { model: 'sonnet' }, showCost: true }
    expect(normalizeClientPrefs(raw)).toEqual({ ...DEFAULT_CLIENT_PREFS, soundEnabled: false, theme: 'light' })
    expect(normalizeHostSettings(raw)).toEqual({
      voiceLanguage: 'english',
      agentDefaults: { ...DEFAULT_AGENT_DEFAULTS, model: 'sonnet' }
    })
  })

  it('un orquesta.json de antes carga igual y se guarda en el mismo `settings` plano', async () => {
    const settings = {
      soundEnabled: false,
      volume: 0.4,
      theme: 'dim',
      checkUpdates: false,
      agentDefaults: { ...DEFAULT_AGENT_DEFAULTS, model: 'sonnet', summary: false },
      voiceLanguage: null
    }
    const old = { version: 1, spaces: [], activeSpaceId: null, agents: [], settings }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(old), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect(s.getClientPrefs()).toEqual({ soundEnabled: false, volume: 0.4, theme: 'dim', checkUpdates: false })
    expect(s.getHostSettings()).toEqual({ agentDefaults: settings.agentDefaults, voiceLanguage: null })

    // Cambiar un lado no toca el otro, y el archivo sigue con todas las claves juntas.
    s.setHostSettings({ voiceLanguage: 'english' })
    s.setClientPrefs({ volume: 0.9 })
    await s.flush()
    const saved = JSON.parse(await fs.readFile(join(dir, STORE_FILE), 'utf8')) as { settings: StoredSettings }
    expect(saved.settings).toEqual({ ...settings, volume: 0.9, voiceLanguage: 'english' })
  })
})

describe('AppStore: límites de 5 h y 7 d (1.0.3, por cuenta)', () => {
  const LIMITS: RateLimits = {
    fiveHour: { usedPercentage: 42, resetsAt: 1_800_000_000 },
    sevenDay: null,
    updatedAt: '2026-12-03T10:00:00.000Z'
  }

  it('ida y vuelta por cuenta', async () => {
    const a = new AppStore(dir)
    await a.load()
    const primary = a.getPrimaryAccount().id
    a.setRateLimits(primary, LIMITS)
    a.setRateLimits('ffffffff-2222-4333-8444-555555555555', LIMITS) // cuenta que no existe: se ignora
    await a.flush()
    const b = new AppStore(dir)
    await b.load()
    expect(b.getPrimaryAccount().id).toBe(primary)
    expect(b.getRateLimits(primary)).toEqual(LIMITS)
    expect(b.getAllRateLimits()).toEqual({ [primary]: LIMITS })
  })

  it('migración: el objeto antiguo (un solo límite) pasa a la cuenta 1', async () => {
    const data = { version: 1, spaces: [], activeSpaceId: null, agents: [], rateLimits: LIMITS }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(data), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    const primary = s.getPrimaryAccount().id
    expect(s.getAllRateLimits()).toEqual({ [primary]: LIMITS })
  })

  it('unos límites que no valen se descartan sin apartar el archivo', async () => {
    const data = { version: 1, spaces: [], activeSpaceId: null, agents: [], rateLimits: { fiveHour: 'x' } }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(data), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect(s.getAllRateLimits()).toEqual({})
    expect((await fs.readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(false)
  })
})

describe('AppStore: cuentas', () => {
  const OTHER = '99999999-2222-4333-8444-555555555555'
  const other = (dirPath: string): AccountRecord => ({
    id: OTHER,
    name: 'Trabajo',
    provider: 'claude',
    configDir: dirPath,
    createdAt: '2026-12-04T10:00:00.000Z'
  })

  it('sin archivo o sin cuentas (migración): se crea la cuenta 1, «Principal», con el entorno heredado, y es la global', async () => {
    const fresh = new AppStore(dir)
    await fresh.load()
    expect(fresh.getAccounts()).toEqual([
      { id: expect.any(String), name: 'Principal', provider: 'claude', configDir: null, createdAt: expect.any(String) }
    ])
    expect(fresh.getDefaultAccountId()).toBe(fresh.getPrimaryAccount().id)

    const old = { version: 1, spaces: [space], activeSpaceId: space.id, agents: [agent('aaaaaaaa-2222-4333-8444-555555555555', 'closed')] }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(old), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    const primary = s.getPrimaryAccount()
    expect(primary).toMatchObject({ name: 'Principal', configDir: null })
    expect(s.getDefaultAccountId()).toBe(primary.id)
    // Los registros antiguos no se tocan (sin accountId = cuenta 1).
    expect(s.getAgents()[0]?.accountId).toBeUndefined()
    expect(s.getSpaceAccounts()).toEqual({})
    expect(s.getRepoAccounts()).toEqual({})
  })

  it('ida y vuelta: cuentas, global, por space y por repo; renombrar', async () => {
    const a = new AppStore(dir)
    await a.load()
    a.addSpace(space)
    const primary = a.getPrimaryAccount().id
    a.addAccount(other(join(dir, 'accounts', OTHER)))
    expect(a.renameAccount(OTHER, 'Cliente')).toBe(true)
    expect(a.renameAccount('ffffffff-2222-4333-8444-555555555555', 'x')).toBe(false)
    a.setDefaultAccountId(OTHER)
    a.setSpaceAccount(space.id, primary)
    a.setRepoAccount('C:\\dev\\a', OTHER)
    await a.flush()
    const b = new AppStore(dir)
    await b.load()
    expect(b.getAccounts().map((x) => [x.id, x.name])).toEqual([
      [primary, 'Principal'],
      [OTHER, 'Cliente']
    ])
    expect(b.getDefaultAccountId()).toBe(OTHER)
    expect(b.getSpaceAccounts()).toEqual({ [space.id]: primary })
    expect(b.getRepoAccount('C:\\dev\\a')).toBe(OTHER)
    b.setRepoAccount('C:\\dev\\a', null)
    b.setSpaceAccount(space.id, null)
    expect(b.getRepoAccounts()).toEqual({})
    expect(b.getSpaceAccounts()).toEqual({})
  })

  it('validación: no hay dos cuentas heredadas; la 1 no se quita; cuentas o spaces que no existen fallan', async () => {
    const s = new AppStore(dir)
    await s.load()
    const primary = s.getPrimaryAccount()
    expect(() => s.addAccount({ ...other('x'), configDir: null })).toThrow()
    expect(() => s.removeAccount(primary.id)).toThrow('La cuenta principal no se puede quitar.')
    expect(() => s.setDefaultAccountId(OTHER)).toThrow('Esa cuenta no existe.')
    expect(() => s.setSpaceAccount(space.id, primary.id)).toThrow('Ese space no existe.')
    expect(() => s.setRepoAccount('C:\\dev\\a', OTHER)).toThrow('Esa cuenta no existe.')
  })

  it('quitar una cuenta suelta todo lo que apunta a ella; la global vuelve a la 1', async () => {
    const s = new AppStore(dir)
    await s.load()
    s.addSpace(space)
    const primary = s.getPrimaryAccount().id
    s.addAccount(other(join(dir, 'accounts', OTHER)))
    s.setDefaultAccountId(OTHER)
    s.setSpaceAccount(space.id, OTHER)
    s.setRepoAccount('C:\\dev\\a', OTHER)
    s.setRateLimits(OTHER, { fiveHour: null, sevenDay: null, updatedAt: '2026-12-03T10:00:00.000Z' })
    expect(s.removeAccount(OTHER)).toBe(true)
    expect(s.getAccounts().map((x) => x.id)).toEqual([primary])
    expect(s.getDefaultAccountId()).toBe(primary)
    expect(s.getSpaceAccounts()).toEqual({})
    expect(s.getRepoAccounts()).toEqual({})
    expect(s.getAllRateLimits()).toEqual({})
    expect(s.removeAccount(OTHER)).toBe(false)
  })

  it('quitar un space quita su cuenta fijada', async () => {
    const s = new AppStore(dir)
    await s.load()
    s.addSpace(space)
    s.setSpaceAccount(space.id, s.getPrimaryAccount().id)
    s.removeSpace(space.id)
    expect(s.getSpaceAccounts()).toEqual({})
  })

  it('normalización: cuentas no válidas o repetidas, otra heredada, y referencias a cuentas o spaces que no existen se descartan', () => {
    const primary = { id: '11111111-aaaa-4333-8444-555555555555', name: 'Mía', provider: 'claude', configDir: null, createdAt: 'x' }
    const n = normalizeAccounts(
      {
        accounts: [
          { ...other('/ud/accounts/9'), name: '' }, // nombre vacío: no vale
          other('/ud/accounts/9'),
          other('/ud/accounts/9'), // repetida
          primary,
          { ...primary, id: '22222222-aaaa-4333-8444-555555555555' }, // otra heredada: duplicado de la 1
          { id: 'no-uuid', name: 'x', provider: 'claude', configDir: '/x', createdAt: 'x' }
        ],
        defaultAccountId: 'ffffffff-2222-4333-8444-555555555555',
        spaceAccounts: { [space.id]: OTHER, '33333333-aaaa-4333-8444-555555555555': OTHER, [space.id + 'x']: 42 },
        repoAccounts: { 'C:\\dev\\a': primary.id, 'C:\\dev\\b': 'ffffffff-2222-4333-8444-555555555555' },
        rateLimits: { [OTHER]: { fiveHour: null, sevenDay: null, updatedAt: null }, nadie: { fiveHour: null, sevenDay: null, updatedAt: null } }
      },
      new Set([space.id])
    )
    expect(n.accounts.map((a) => a.id)).toEqual([primary.id, OTHER]) // la 1 primero
    expect(n.defaultAccountId).toBe(primary.id)
    expect(n.spaceAccounts).toEqual({ [space.id]: OTHER })
    expect(n.repoAccounts).toEqual({ 'C:\\dev\\a': primary.id })
    expect(Object.keys(n.rateLimits)).toEqual([OTHER])
    expect(n.changed).toBe(true)
  })
})

describe('AppStore: agentes que reanudar al arrancar (anfitrión que se paró para actualizar)', () => {
  const A = 'aaaaaaaa-2222-4333-8444-555555555555'
  const B = 'bbbbbbbb-2222-4333-8444-555555555555'
  const read = async (): Promise<Record<string, unknown>> =>
    JSON.parse(await fs.readFile(join(dir, STORE_FILE), 'utf8')) as Record<string, unknown>

  it('sin lista, la clave no se escribe; con ella, ida y vuelta', async () => {
    const s = new AppStore(dir)
    await s.load()
    expect(s.getResumeOnStart()).toEqual([])
    s.upsertAgent(agent(A, 'closed'))
    await s.flush()
    expect(await read()).not.toHaveProperty('resumeOnStart')

    s.setResumeOnStart([A, B, A])
    await s.flush()
    expect((await read())['resumeOnStart']).toEqual([A, B])
    const again = new AppStore(dir)
    await again.load()
    expect(again.getResumeOnStart()).toEqual([A, B])
  })

  it('`take` la devuelve y la vacía en disco', async () => {
    const s = new AppStore(dir)
    await s.load()
    s.setResumeOnStart([A])
    expect(s.takeResumeOnStart()).toEqual([A])
    expect(s.takeResumeOnStart()).toEqual([])
    await s.flush()
    expect(await read()).not.toHaveProperty('resumeOnStart')
  })

  it('lo que no es un id se descarta, sin apartar el archivo', async () => {
    const base = { version: 1, spaces: [], activeSpaceId: null, agents: [] }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify({ ...base, resumeOnStart: [A, 42, 'no-es-un-id', null] }))
    const s = new AppStore(dir)
    await s.load()
    expect(s.getResumeOnStart()).toEqual([A])
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify({ ...base, resumeOnStart: 'todo' }))
    const t = new AppStore(dir)
    await t.load()
    expect(t.getResumeOnStart()).toEqual([])
    expect(normalizeResumeOnStart(undefined)).toEqual([])
  })
})

describe('AppStore: ajustes en cascada (Nuevos agentes por nivel, «No usar aquí» y MCP aprobados)', () => {
  const REPO = 'C:\\dev\\a'
  const FP = 'a'.repeat(64)
  const HOOK_FP = 'b'.repeat(64)
  const spaceLevel = { kind: 'space', spaceId: space.id } as const
  const repoLevel = { kind: 'repo', projectPath: REPO } as const
  const read = async (): Promise<Record<string, unknown>> =>
    JSON.parse(await fs.readFile(join(dir, STORE_FILE), 'utf8')) as Record<string, unknown>

  it('un orquesta.json anterior no los tiene: vacíos', async () => {
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify({ version: 1, spaces: [space], activeSpaceId: null, agents: [] }))
    const s = new AppStore(dir)
    await s.load()
    expect(s.getAgentDefaultsPatch(spaceLevel)).toEqual({})
    expect(s.getAgentDefaultsPatch(repoLevel)).toEqual({})
    expect(s.getCascadeOptOuts(repoLevel)).toEqual({ agents: [], skills: [], mcp: [], hooks: [] })
    expect(s.getMcpApprovals({ kind: 'machine' })).toEqual({})
  })

  it('ida y vuelta de lo de cada nivel', async () => {
    const a = new AppStore(dir)
    await a.load()
    a.addSpace(space)
    expect(a.setAgentDefaultsPatch(spaceLevel, { model: 'sonnet', maxSpawnDepth: null })).toEqual({ model: 'sonnet', maxSpawnDepth: null })
    a.setAgentDefaultsPatch(repoLevel, { effort: 'low' })
    a.setCascadeOptOut(spaceLevel, 'skills', 'deploy', true)
    a.setCascadeOptOut(repoLevel, 'hooks', HOOK_FP, true)
    a.setCascadeOptOut(repoLevel, 'mcp', 'github', true)
    a.setMcpApproval({ kind: 'machine' }, 'github', FP)
    a.setMcpApproval(spaceLevel, 'db', FP)
    await a.flush()
    const saved = await read()
    expect(saved['agentDefaultsBySpace']).toEqual({ [space.id]: { model: 'sonnet', maxSpawnDepth: null } })
    expect(saved['cascadeOptOuts']).toHaveProperty(`repo:${REPO}`)
    expect(saved['mcpApprovals']).toEqual({ machine: { github: FP }, [`space:${space.id}`]: { db: FP } })

    const b = new AppStore(dir)
    await b.load()
    expect(b.getAgentDefaultsPatch(spaceLevel)).toEqual({ model: 'sonnet', maxSpawnDepth: null })
    expect(b.getAgentDefaultsPatch(repoLevel)).toEqual({ effort: 'low' })
    expect(b.getCascadeOptOuts(spaceLevel).skills).toEqual(['deploy'])
    expect(b.getCascadeOptOuts(repoLevel)).toEqual({ agents: [], skills: [], mcp: ['github'], hooks: [HOOK_FP] })
    expect(b.getMcpApprovals({ kind: 'machine' })).toEqual({ github: FP })
    expect(b.getMcpApprovals(spaceLevel)).toEqual({ db: FP })
  })

  it('volver a usar, quitar una aprobación o dejar un parche vacío quita la entrada', async () => {
    const s = new AppStore(dir)
    await s.load()
    s.addSpace(space)
    s.setCascadeOptOut(repoLevel, 'agents', 'revisor', true)
    s.setCascadeOptOut(repoLevel, 'agents', 'revisor', true)
    expect(s.getCascadeOptOuts(repoLevel).agents).toEqual(['revisor'])
    s.setCascadeOptOut(repoLevel, 'agents', 'revisor', false)
    s.setMcpApproval(spaceLevel, 'db', FP)
    s.setMcpApproval(spaceLevel, 'db', null)
    s.setAgentDefaultsPatch(spaceLevel, { model: 'opus' })
    s.setAgentDefaultsPatch(spaceLevel, {})
    await s.flush()
    const saved = await read()
    expect(saved['cascadeOptOuts']).toEqual({})
    expect(saved['mcpApprovals']).toEqual({})
    expect(saved['agentDefaultsBySpace']).toEqual({})
  })

  it('las rutas de repo se comparan como en el resto de la app', async () => {
    const s = new AppStore(dir)
    await s.load()
    s.setAgentDefaultsPatch(repoLevel, { effort: 'low' })
    s.setCascadeOptOut(repoLevel, 'skills', 'x', true)
    const other = { kind: 'repo', projectPath: 'c:\\DEV\\a' } as const
    if (process.platform === 'win32') {
      expect(s.getAgentDefaultsPatch(other)).toEqual({ effort: 'low' })
      expect(s.getCascadeOptOuts(other).skills).toEqual(['x'])
      s.setAgentDefaultsPatch(other, { effort: 'max' })
      s.setCascadeOptOut(other, 'skills', 'y', true)
      await s.flush()
      const saved = await read()
      expect(saved['agentDefaultsByRepo']).toEqual({ 'c:\\DEV\\a': { effort: 'max' } })
      expect(Object.keys(saved['cascadeOptOuts'] as object)).toEqual(['repo:c:\\DEV\\a'])
      expect(s.getCascadeOptOuts(repoLevel).skills).toEqual(['x', 'y'])
    }
  })

  it('valida: campos y nombres raros, huellas, spaces que no existen', async () => {
    const s = new AppStore(dir)
    await s.load()
    expect(() => s.setAgentDefaultsPatch(spaceLevel, { model: 'opus' })).toThrow('Ese space no existe.')
    expect(() => s.setAgentDefaultsPatch(repoLevel, { effort: 'mucho' } as never)).toThrow()
    expect(() => s.setAgentDefaultsPatch(repoLevel, { otro: 1 } as never)).toThrow()
    expect(() => s.setCascadeOptOut(repoLevel, 'hooks', 'no-es-huella', true)).toThrow('Nombre no válido.')
    expect(() => s.setCascadeOptOut(repoLevel, 'skills', ' ', true)).toThrow('Nombre no válido.')
    expect(() => s.setMcpApproval({ kind: 'machine' }, 'github', 'corta')).toThrow('Huella no válida.')
    expect(() => s.setMcpApproval(spaceLevel, 'github', FP)).toThrow('Ese space no existe.')
  })

  it('lo guardado que no vale se descarta uno a uno, sin apartar el archivo', async () => {
    const other = 'ffffffff-2222-4333-8444-555555555555'
    await fs.writeFile(
      join(dir, STORE_FILE),
      JSON.stringify({
        version: 1,
        spaces: [space],
        activeSpaceId: null,
        agents: [],
        agentDefaultsBySpace: { [space.id]: { model: 'sonnet', effort: 'mucho', raro: 1 }, [other]: { model: 'opus' } },
        agentDefaultsByRepo: { [REPO]: { summary: false }, relativa: { summary: true }, 'C:\\dev\\b': 'no' },
        cascadeOptOuts: {
          [`space:${space.id}`]: { skills: ['deploy', 'deploy', 3], hooks: ['no-es-huella', HOOK_FP], otra: ['x'] },
          [`space:${other}`]: { skills: ['x'] },
          machine: { skills: ['x'] },
          [`repo:${REPO}`]: 'no'
        },
        mcpApprovals: {
          machine: { github: FP, db: 'corta' },
          [`repo:${REPO}`]: { github: FP },
          [`space:${other}`]: { github: FP }
        }
      })
    )
    const s = new AppStore(dir)
    await s.load()
    expect(s.getAgentDefaultsPatch(spaceLevel)).toEqual({ model: 'sonnet' })
    expect(s.getAgentDefaultsPatch(repoLevel)).toEqual({ summary: false })
    expect(s.getCascadeOptOuts(spaceLevel)).toEqual({ agents: [], skills: ['deploy'], mcp: [], hooks: [HOOK_FP] })
    expect(s.getCascadeOptOuts(repoLevel)).toEqual({ agents: [], skills: [], mcp: [], hooks: [] })
    expect(s.getMcpApprovals({ kind: 'machine' })).toEqual({ github: FP })
    expect(s.getAgents()).toEqual([])
  })

  it('quitar un space quita lo suyo', async () => {
    const s = new AppStore(dir)
    await s.load()
    s.addSpace(space)
    s.setAgentDefaultsPatch(spaceLevel, { model: 'opus' })
    s.setCascadeOptOut(spaceLevel, 'agents', 'a', true)
    s.setMcpApproval(spaceLevel, 'db', FP)
    s.removeSpace(space.id)
    s.addSpace(space)
    expect(s.getAgentDefaultsPatch(spaceLevel)).toEqual({})
    expect(s.getCascadeOptOuts(spaceLevel).agents).toEqual([])
    expect(s.getMcpApprovals(spaceLevel)).toEqual({})
  })
})

describe('AppStore: «Nuevos agentes» de los demás proveedores (Grok)', () => {
  const REPO = 'C:\\dev\\a'
  const spaceLevel = { kind: 'space', spaceId: space.id } as const
  const repoLevel = { kind: 'repo', projectPath: REPO } as const
  const machine = { kind: 'machine' } as const

  it('sin el campo, vacíos; ida y vuelta por nivel sin tocar los de Claude', async () => {
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify({ version: 1, spaces: [space], activeSpaceId: null, agents: [] }))
    const a = new AppStore(dir)
    await a.load()
    expect(a.getProviderDefaultsPatch('grok', machine)).toEqual({})
    a.setProviderDefaultsPatch('grok', machine, { model: 'grok-4.5', effort: 'minimal' })
    a.setProviderDefaultsPatch('grok', spaceLevel, { permissionMode: 'bypassPermissions' })
    a.setProviderDefaultsPatch('grok', repoLevel, { model: null })
    await a.flush()
    const saved = JSON.parse(await fs.readFile(join(dir, STORE_FILE), 'utf8')) as Record<string, unknown>
    expect(saved['providerAgentDefaults']).toEqual({
      grok: {
        machine: { model: 'grok-4.5', effort: 'minimal' },
        [`space:${space.id}`]: { permissionMode: 'bypassPermissions' },
        [`repo:${REPO}`]: { model: null }
      }
    })
    expect(saved['agentDefaultsBySpace']).toEqual({})
    const b = new AppStore(dir)
    await b.load()
    expect(b.getProviderDefaultsPatch('grok', repoLevel)).toEqual({ model: null })
    expect(b.getHostSettings().agentDefaults).toEqual(LEGACY_AGENT_DEFAULTS)
    // Vaciar un nivel quita su entrada; quitar el space, lo suyo.
    b.setProviderDefaultsPatch('grok', repoLevel, {})
    b.removeSpace(space.id)
    b.addSpace(space)
    expect(b.getProviderDefaultsPatch('grok', spaceLevel)).toEqual({})
    expect(b.getProviderDefaultsPatch('grok', machine)).toEqual({ model: 'grok-4.5', effort: 'minimal' })
    expect(() => b.setProviderDefaultsPatch('claude' as 'grok', machine, { model: 'x' })).toThrow(/Claude/)
  })

  it('lo guardado que no vale se descarta; un proveedor desconocido se conserva y Claude nunca', async () => {
    const other = 'ffffffff-2222-4333-8444-555555555555'
    await fs.writeFile(
      join(dir, STORE_FILE),
      JSON.stringify({
        version: 1,
        spaces: [space],
        activeSpaceId: null,
        agents: [],
        providerAgentDefaults: {
          claude: { machine: { model: 'opus' } },
          grok: { machine: { model: 'grok-4.5', effort: 'mucho', raro: 1 }, [`space:${other}`]: { model: 'x' }, otra: {} },
          codex: { machine: { model: 'gpt-6' } },
          'NO VALE': { machine: { model: 'x' } }
        }
      })
    )
    const s = new AppStore(dir)
    await s.load()
    expect(s.getProviderDefaultsPatch('grok', machine)).toEqual({ model: 'grok-4.5' })
    await s.flush()
    s.setProviderDefaultsPatch('grok', machine, { model: 'grok-4.5' })
    await s.flush()
    const saved = JSON.parse(await fs.readFile(join(dir, STORE_FILE), 'utf8')) as Record<string, unknown>
    expect(saved['providerAgentDefaults']).toEqual({
      grok: { machine: { model: 'grok-4.5' } },
      codex: { machine: { model: 'gpt-6' } }
    })
  })
})
