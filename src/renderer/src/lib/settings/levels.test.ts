import { describe, expect, it, vi } from 'vitest'
import type { ConfigLevel } from '@shared/cascade'
import { CAP_CONFIG_LEVELS } from '@shared/protocol'
import type { ConfigChangedEvent } from '@shared/config'
import {
  agentsAtLevel,
  changeTouches,
  eventLevel,
  fromText,
  isRepoTarget,
  levelChoices,
  levelConfigApi,
  levelName,
  machineLevels,
  NO_LEVELS_MESSAGE,
  repoTarget,
  settingsVisible,
  targetKey,
  type LevelContext,
  type SettingsTarget
} from './levels'

const spaces = [
  { id: 's1', path: 'C:/dev/self', name: 'self' },
  { id: 's2', path: 'C:/dev/work', name: 'work', extraProjects: ['D:/otro'] }
]
const ctx: LevelContext = { spaces, windows: true, machineName: 'PC' }
const repo = { machineId: 'm1', path: 'C:/dev/self/orquesta' }

describe('vista de ajustes por nivel', () => {
  it('la del repo: su nivel y él mismo de contexto', () => {
    expect(repoTarget(repo, true)).toEqual({
      machineId: 'm1',
      level: { kind: 'repo', projectPath: repo.path },
      levels: true,
      context: repo
    })
    expect(targetKey('m1', { kind: 'space', spaceId: 's1' })).not.toBe(targetKey('m2', { kind: 'space', spaceId: 's1' }))
  })

  it('se ve mientras siga seleccionado su repo de contexto (o ninguno)', () => {
    const target: SettingsTarget = { machineId: 'm1', level: { kind: 'machine' }, levels: true, context: repo }
    expect(settingsVisible(target, { machineId: 'm1', path: 'c:\\dev\\self\\orquesta' }, true)).toBe(true)
    expect(settingsVisible(target, { machineId: 'm1', path: 'C:/dev/self/otro' }, true)).toBe(false)
    expect(settingsVisible(target, null, true)).toBe(false)
    expect(settingsVisible({ ...target, context: null }, null, true)).toBe(true)
    expect(settingsVisible(null, repo, true)).toBe(false)
  })

  it('marca la lista de la derecha solo con la vista de ese repo', () => {
    expect(isRepoTarget(repoTarget(repo, true), repo, true)).toBe(true)
    expect(isRepoTarget({ ...repoTarget(repo, true), level: { kind: 'machine' } }, repo, true)).toBe(false)
    expect(isRepoTarget(null, repo, true)).toBe(false)
  })

  it('niveles de una máquina según su anfitrión', () => {
    const machines = [
      { machineId: 'm1', hostCaps: [CAP_CONFIG_LEVELS] },
      { machineId: 'm2', hostCaps: [] },
      { machineId: 'm3' }
    ]
    expect(machineLevels(machines, 'm1')).toBe(true)
    expect(machineLevels(machines, 'm2')).toBe(false)
    expect(machineLevels(machines, 'm3')).toBe(false)
    expect(machineLevels(machines, 'nope')).toBe(false)
  })
})

describe('nombres y selector de nivel', () => {
  it('nombra cada nivel y su origen', () => {
    expect(levelName({ kind: 'repo', projectPath: 'C:/dev/self/orquesta' }, ctx)).toBe('orquesta')
    expect(levelName({ kind: 'space', spaceId: 's1' }, ctx)).toBe('self')
    expect(levelName({ kind: 'machine' }, ctx)).toBe('PC')
    expect(fromText({ kind: 'machine' }, null)).toBe('de la máquina')
    expect(fromText({ kind: 'space', spaceId: 's1' }, 'self')).toBe('del space self')
    expect(fromText('repo', null)).toBe('del repo')
  })

  it('sin niveles, no hay selector', () => {
    expect(levelChoices(repoTarget(repo, false), ctx)).toEqual([])
  })

  it('desde un repo: Repo · Space · Máquina', () => {
    const choices = levelChoices(repoTarget(repo, true), ctx)
    expect(choices.map((c) => [c.label, c.name])).toEqual([
      ['Repo', 'orquesta'],
      ['Space', 'self'],
      ['Máquina', 'PC']
    ])
  })

  it('un repo fuera de los spaces: Repo · Máquina; uno añadido a mano cuenta en su space', () => {
    const loose = levelChoices(repoTarget({ machineId: 'm1', path: 'E:/suelto' }, true), ctx)
    expect(loose.map((c) => c.label)).toEqual(['Repo', 'Máquina'])
    const extra = levelChoices(repoTarget({ machineId: 'm1', path: 'D:/otro' }, true), ctx)
    expect(extra.map((c) => c.name)).toEqual(['otro', 'work', 'PC'])
  })

  it('un space abierto con un repo de otro space no ofrece ese repo', () => {
    const target: SettingsTarget = { machineId: 'm1', level: { kind: 'space', spaceId: 's2' }, levels: true, context: repo }
    expect(levelChoices(target, ctx).map((c) => c.label)).toEqual(['Space', 'Máquina'])
  })

  it('la máquina con el repo de contexto de otra máquina: solo la máquina', () => {
    const target: SettingsTarget = {
      machineId: 'm1',
      level: { kind: 'machine' },
      levels: true,
      context: { machineId: 'm2', path: 'C:/dev/self/orquesta' }
    }
    expect(levelChoices(target, ctx).map((c) => c.label)).toEqual(['Máquina'])
  })
})

describe('cambios en disco', () => {
  const ev = (level?: ConfigLevel): ConfigChangedEvent => ({ projectPath: level ? '' : 'C:/dev/self/orquesta', ...(level ? { level } : {}) }) as ConfigChangedEvent

  it('sin nivel en el evento (anfitrión anterior), es el repo', () => {
    expect(eventLevel(ev())).toEqual({ kind: 'repo', projectPath: 'C:/dev/self/orquesta' })
  })

  it('propio o de encima', () => {
    const repoLevel: ConfigLevel = { kind: 'repo', projectPath: 'c:\\dev\\self\\orquesta' }
    expect(changeTouches(ev(), repoLevel, true)).toEqual({ own: true, upper: false })
    expect(changeTouches(ev({ kind: 'machine' }), repoLevel, true)).toEqual({ own: false, upper: true })
    expect(changeTouches(ev({ kind: 'space', spaceId: 's1' }), { kind: 'space', spaceId: 's1' }, true)).toEqual({
      own: true,
      upper: false
    })
    expect(changeTouches(ev(), { kind: 'machine' }, true)).toEqual({ own: false, upper: false })
  })
})

describe('canal de cada nivel', () => {
  function fakeApi() {
    return {
      config: {
        overview: vi.fn(() => Promise.resolve('repo-overview')),
        read: vi.fn(),
        preview: vi.fn(),
        apply: vi.fn(),
        watch: vi.fn(() => Promise.resolve())
      },
      configLevels: {
        overview: vi.fn(() => Promise.resolve('level-overview')),
        read: vi.fn(),
        preview: vi.fn(),
        apply: vi.fn(),
        watch: vi.fn(() => Promise.resolve())
      }
    }
  }

  it('con niveles, config:level-* con el nivel', async () => {
    const api = fakeApi()
    const files = levelConfigApi(api as never, { kind: 'machine' }, true)
    await expect(files.overview()).resolves.toBe('level-overview')
    await files.watch(true)
    await files.watch(false)
    expect(api.configLevels.overview).toHaveBeenCalledWith({ kind: 'machine' })
    expect(api.configLevels.watch.mock.calls).toEqual([[{ kind: 'machine' }], [null]])
    expect(api.config.overview).not.toHaveBeenCalled()
  })

  it('sin niveles, el repo por config:* y otro nivel falla', async () => {
    const api = fakeApi()
    const files = levelConfigApi(api as never, { kind: 'repo', projectPath: '/p' }, false)
    await expect(files.overview()).resolves.toBe('repo-overview')
    await files.watch(true)
    expect(api.config.watch).toHaveBeenCalledWith('/p')
    await expect(levelConfigApi(api as never, { kind: 'space', spaceId: 's1' }, false).overview()).rejects.toThrow(
      NO_LEVELS_MESSAGE
    )
  })
})

describe('agentes de un nivel', () => {
  const agents = [
    { id: 'a', machineId: 'm1', record: { projectPath: 'C:/dev/self/orquesta' } },
    { id: 'b', machineId: 'm1', record: { projectPath: 'C:/dev/work/api' } },
    { id: 'c', machineId: 'm2', record: { projectPath: 'C:/dev/self/orquesta' } }
  ]

  it('repo, space o máquina, solo de esa máquina', () => {
    const ids = (level: ConfigLevel): string[] => agentsAtLevel(agents, 'm1', level, spaces, true).map((a) => a.id)
    expect(ids({ kind: 'repo', projectPath: 'c:/dev/self/orquesta' })).toEqual(['a'])
    expect(ids({ kind: 'space', spaceId: 's2' })).toEqual(['b'])
    expect(ids({ kind: 'machine' })).toEqual(['a', 'b'])
  })
})
