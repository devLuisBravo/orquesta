import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DisabledHook } from '@shared/config'
import type { AgentRecord, DevServerConfig, RateLimits, Space } from '@shared/types'
import { DEFAULT_AGENT_DEFAULTS, DEFAULT_APP_SETTINGS } from '@shared/types'
import { AppStore, normalizeSettings, STORE_FILE, writeFileAtomic } from './appStore'

let dir = ''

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
    expect(s.getSettings()).toEqual(DEFAULT_APP_SETTINGS)
    expect((await fs.readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(false)
  })

  it('settings y currentSessionId: ida y vuelta', async () => {
    const a = new AppStore(dir)
    await a.load()
    expect(a.setSettings({ volume: 0.2, soundEnabled: false })).toEqual({ soundEnabled: false, volume: 0.2, theme: 'dark', checkUpdates: true, agentDefaults: DEFAULT_AGENT_DEFAULTS, voiceLanguage: 'spanish' })
    a.upsertAgent({
      ...agent('aaaaaaaa-2222-4333-8444-555555555555', 'closed'),
      currentSessionId: 'bbbbbbbb-2222-4333-8444-555555555555'
    })
    await a.flush()
    const b = new AppStore(dir)
    await b.load()
    expect(b.getSettings()).toEqual({ soundEnabled: false, volume: 0.2, theme: 'dark', checkUpdates: true, agentDefaults: DEFAULT_AGENT_DEFAULTS, voiceLanguage: 'spanish' })
    expect(b.getAgents()[0]?.currentSessionId).toBe('bbbbbbbb-2222-4333-8444-555555555555')
  })

  it('ajustes inválidos en disco: se corrige solo esa clave, sin apartar el archivo', async () => {
    const data = { version: 1, spaces: [], activeSpaceId: null, agents: [], settings: { volume: 7, soundEnabled: false, showCost: false, extra: 1 } }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(data), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    // `showCost` (Fase 2) y claves desconocidas se ignoran; el volumen inválido vuelve al valor por defecto.
    expect(s.getSettings()).toEqual({ ...DEFAULT_APP_SETTINGS, soundEnabled: false })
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

  it('setSettings rechaza valores fuera de rango', async () => {
    const s = new AppStore(dir)
    await s.load()
    expect(() => s.setSettings({ volume: 2 })).toThrow()
    expect(s.getSettings()).toEqual(DEFAULT_APP_SETTINGS)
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
      projectPath: 'C:\\dev\\a',
      scope: 'local',
      event: 'PreToolUse',
      matcher: 'Bash',
      hook: { type: 'command', command: 'echo hola', extra: [1, { a: null }] },
      disabledAt: '2026-12-03T10:00:00.000Z'
    }
    const bad = [{ ...good, id: 'no-uuid' }, { ...good, id: 'dddddddd-2222-4333-8444-555555555555', scope: 'user' }, 7]
    const data = { version: 1, spaces: [], activeSpaceId: null, agents: [], disabledHooks: [good, ...bad] }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(data), 'utf8')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const a = new AppStore(dir)
    await a.load()
    warn.mockRestore()
    expect(a.getDisabledHooks()).toEqual([good])
    a.setDisabledHooks([])
    await a.flush()
    const b = new AppStore(dir)
    await b.load()
    expect(b.getDisabledHooks()).toEqual([])
    expect(b.getSpacesState().spaces).toEqual([])
  })
})

describe('AppStore: predeterminados de agentes (1.0.3)', () => {
  it('orquesta.json antiguo sin agentDefaults: los valores por defecto', async () => {
    const old = { version: 1, spaces: [], activeSpaceId: null, agents: [], settings: { soundEnabled: false, volume: 0.3, theme: 'light', checkUpdates: true } }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(old), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect(s.getSettings()).toEqual({ soundEnabled: false, volume: 0.3, theme: 'light', checkUpdates: true, agentDefaults: DEFAULT_AGENT_DEFAULTS, voiceLanguage: 'spanish' })
    expect(s.getRateLimits()).toBeNull()
  })

  it('campo a campo: lo válido se conserva y lo inválido vuelve al defecto', () => {
    const settings = normalizeSettings({
      theme: 'dim',
      agentDefaults: { model: 'sonnet', maxConcurrentSubagents: 999, orchestrate: false, instructions: 42, subagentModel: 'haiku', extra: 1 }
    })
    expect(settings.theme).toBe('dim')
    expect(settings.agentDefaults).toEqual({
      ...DEFAULT_AGENT_DEFAULTS,
      model: 'sonnet',
      orchestrate: false,
      subagentModel: 'haiku'
    })
    expect(normalizeSettings({ agentDefaults: 'raro' }).agentDefaults).toEqual(DEFAULT_AGENT_DEFAULTS)
  })
})

describe('AppStore: límites de 5 h y 7 d (1.0.3)', () => {
  const LIMITS: RateLimits = {
    fiveHour: { usedPercentage: 42, resetsAt: 1_800_000_000 },
    sevenDay: null,
    updatedAt: '2026-12-03T10:00:00.000Z'
  }

  it('ida y vuelta', async () => {
    const a = new AppStore(dir)
    await a.load()
    a.setRateLimits(LIMITS)
    await a.flush()
    const b = new AppStore(dir)
    await b.load()
    expect(b.getRateLimits()).toEqual(LIMITS)
  })

  it('unos límites que no valen se descartan sin apartar el archivo', async () => {
    const data = { version: 1, spaces: [], activeSpaceId: null, agents: [], rateLimits: { fiveHour: 'x' } }
    await fs.writeFile(join(dir, STORE_FILE), JSON.stringify(data), 'utf8')
    const s = new AppStore(dir)
    await s.load()
    expect(s.getRateLimits()).toBeNull()
    expect((await fs.readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(false)
  })
})
