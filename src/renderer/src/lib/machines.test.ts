import { describe, expect, it } from 'vitest'
import type { AgentInfo, DevServerInfo, MachineInfo, Space } from '@shared/types'
import {
  agentKey,
  attentionMachines,
  findAgent,
  forAttention,
  groupByMachine,
  isMachineOffline,
  isSpaceHidden,
  lastSeenText,
  machineKey,
  machineTitle,
  markUsedOn,
  onMachine,
  orderMachines,
  parseMachineCache,
  parseMachineKey,
  projectKey,
  replaceMachineItems,
  restoreSnapshot,
  sameProject,
  serverKey,
  showMachineGroups,
  snapshotOf,
  spaceKey,
  usedAtOf,
  visibleSpaces
} from './machines'

const LOCAL = '11111111-1111-4111-8111-111111111111'
const REMOTE = '22222222-2222-4222-8222-222222222222'

function machine(machineId: string, extra: Partial<MachineInfo> = {}): MachineInfo {
  return {
    machineId,
    name: machineId === LOCAL ? 'Portátil' : 'Torre',
    kind: null,
    icon: 'desktop',
    hostIcon: null,
    platform: 'win32',
    isLocal: machineId === LOCAL,
    status: 'online',
    lastSeenAt: null,
    hostVersion: null,
    claudeVersion: null,
    collapsed: false,
    remote:
      machineId === LOCAL
        ? null
        : {
            address: 'torre.tail1234.ts.net',
            deviceId: 'visor',
            hiddenSpaces: [],
            icon: null,
            disconnectedAt: null,
            message: null
          },
    ...extra
  }
}

const agent = (machineId: string, id: string): AgentInfo & { machineId: string } =>
  ({ machineId, record: { id, projectPath: '/r/a' }, runtime: { status: 'running' } }) as AgentInfo & {
    machineId: string
  }

describe('claves compuestas', () => {
  it('machineKey y parseMachineKey van y vuelven; el id puede llevar el separador', () => {
    expect(machineKey(LOCAL, 'abc')).toBe(`${LOCAL}|abc`)
    expect(parseMachineKey(machineKey(LOCAL, 'abc'))).toEqual({ machineId: LOCAL, id: 'abc' })
    expect(parseMachineKey(machineKey(LOCAL, 'a|b'))).toEqual({ machineId: LOCAL, id: 'a|b' })
    expect(parseMachineKey(machineKey(LOCAL, ''))).toEqual({ machineId: LOCAL, id: '' })
  })

  it('sin máquina no es una clave', () => {
    expect(parseMachineKey('abc')).toBeNull()
    expect(parseMachineKey('|abc')).toBeNull()
  })

  it('el mismo id en dos máquinas da claves distintas', () => {
    expect(agentKey(agent(LOCAL, 'x'))).not.toBe(agentKey(agent(REMOTE, 'x')))
    expect(serverKey({ machineId: LOCAL, config: { id: 's' } })).toBe(`${LOCAL}|s`)
    expect(spaceKey({ machineId: REMOTE, id: 'w' })).toBe(`${REMOTE}|w`)
    const agents = [agent(LOCAL, 'x'), agent(REMOTE, 'x')]
    expect(findAgent(agents, machineKey(REMOTE, 'x'))).toBe(agents[1])
    expect(findAgent(agents, 'x')).toBeUndefined()
  })

  it('projectKey normaliza la ruta con las reglas de esa máquina', () => {
    expect(projectKey(LOCAL, 'C:\\Repos\\A\\', true)).toBe(projectKey(LOCAL, 'c:/repos/a', true))
    expect(projectKey(LOCAL, '/r/A', false)).not.toBe(projectKey(LOCAL, '/r/a', false))
    expect(sameProject({ machineId: LOCAL, path: 'C:\\A' }, { machineId: LOCAL, path: 'c:/a' }, true)).toBe(true)
    expect(sameProject({ machineId: LOCAL, path: '/a' }, { machineId: REMOTE, path: '/a' }, false)).toBe(false)
    expect(sameProject(null, null, false)).toBe(true)
  })
})

describe('último uso por máquina', () => {
  it('marca con la clave del proyecto y lee solo lo de una máquina', () => {
    let usedAt = markUsedOn({}, LOCAL, 'C:\\R\\A', true, 5)
    usedAt = markUsedOn(usedAt, REMOTE, '/r/b', false, 7)
    expect(usedAtOf(usedAt, LOCAL)).toEqual({ 'c:/r/a': 5 })
    expect(usedAtOf(usedAt, REMOTE)).toEqual({ '/r/b': 7 })
  })
})

describe('máquinas', () => {
  const machines = [machine(REMOTE, { status: 'offline', lastSeenAt: 1_000 }), machine(LOCAL)]

  it('esta primero y las demás en su orden', () => {
    expect(orderMachines(machines).map((m) => m.machineId)).toEqual([LOCAL, REMOTE])
  })

  it('solo se agrupa con más de una', () => {
    expect(showMachineGroups([])).toBe(false)
    expect(showMachineGroups([machine(LOCAL)])).toBe(false)
    expect(showMachineGroups(machines)).toBe(true)
  })

  it('sin conexión: solo las que no son esta y no están conectadas', () => {
    expect(isMachineOffline(machine(LOCAL, { status: 'offline' }))).toBe(false)
    expect(isMachineOffline(machine(REMOTE, { status: 'connecting' }))).toBe(true)
    expect(isMachineOffline(machine(REMOTE))).toBe(false)
    expect(isMachineOffline(undefined)).toBe(false)
  })

  it('los avisos cuentan las conectadas y siempre esta', () => {
    expect([...attentionMachines(machines, LOCAL)]).toEqual([LOCAL])
    expect([...attentionMachines([machine(REMOTE)], LOCAL)].sort()).toEqual([LOCAL, REMOTE].sort())
    // Antes de tener la lista, esta cuenta igual que siempre.
    expect(forAttention([agent(LOCAL, 'a'), agent(REMOTE, 'b')], [], LOCAL).map((a) => a.record.id)).toEqual(['a'])
    expect(forAttention([agent(LOCAL, 'a'), agent(REMOTE, 'b')], machines, LOCAL)).toHaveLength(1)
  })

  it('agrupa por máquina en su orden; con includeEmpty, también las vacías', () => {
    const items = [agent(REMOTE, 'r1'), agent(LOCAL, 'l1'), agent(REMOTE, 'r2'), agent('otra', 'x')]
    const groups = groupByMachine(items, (a) => a.machineId, machines)
    expect(groups.map((g) => [g.machine.machineId, g.items.map((a) => a.record.id)])).toEqual([
      [LOCAL, ['l1']],
      [REMOTE, ['r1', 'r2']]
    ])
    expect(groupByMachine([], (a: { machineId: string }) => a.machineId, machines)).toEqual([])
    expect(groupByMachine([], (a: { machineId: string }) => a.machineId, machines, true)).toHaveLength(2)
  })

  it('textos: visto hace… y el title de la cabecera', () => {
    const now = 1_000 + 5 * 60_000
    expect(lastSeenText(machine(REMOTE, { lastSeenAt: 1_000 }), now)).toBe('visto hace 5 min')
    expect(lastSeenText(machine(REMOTE, { lastSeenAt: null }), now)).toBe('sin conexión')
    expect(machineTitle(machine(LOCAL), now)).toBe('Portátil · Windows · conectada')
    expect(machineTitle(machines[0], now)).toBe('Torre · Windows · sin conexión, visto hace 5 min')
  })

  it('spaces ocultos: solo los de esa máquina, por id', () => {
    const remote = machine(REMOTE)
    remote.remote = { ...remote.remote!, hiddenSpaces: ['s2'] }
    const list = [machine(LOCAL), remote]
    const spaces = [
      { machineId: LOCAL, id: 's2' },
      { machineId: REMOTE, id: 's1' },
      { machineId: REMOTE, id: 's2' },
      { machineId: 'otra', id: 's2' }
    ]
    expect(visibleSpaces(spaces, list)).toEqual([spaces[0], spaces[1], spaces[3]])
    expect(isSpaceHidden(spaces[2], list)).toBe(true)
    expect(isSpaceHidden(spaces[0], list)).toBe(false)
  })
})

describe('última foto de una máquina', () => {
  const space: Space = { id: 'w', path: '/w', name: 'w', addedAt: '' }
  const server = { config: { id: 's', projectPath: '/w/a' }, runtime: { status: 'up' } } as DevServerInfo
  const state = {
    spaces: [onMachine(REMOTE, space), onMachine(LOCAL, { ...space, id: 'l' })],
    agents: [agent(REMOTE, 'a'), agent(LOCAL, 'b')],
    servers: [onMachine(REMOTE, server)]
  }

  it('guarda solo lo de esa máquina y se restaura con su máquina', () => {
    const snapshot = snapshotOf(state, REMOTE, 42)
    expect(snapshot.savedAt).toBe(42)
    expect(snapshot.spaces).toEqual([space])
    expect(snapshot.agents.map((a) => a.record.id)).toEqual(['a'])
    const cache = parseMachineCache(JSON.stringify({ [REMOTE]: snapshot }))
    const restored = restoreSnapshot(cache[REMOTE])
    expect(restored.spaces).toEqual([onMachine(REMOTE, space)])
    expect(restored.agents[0].machineId).toBe(REMOTE)
    expect(restored.servers[0].machineId).toBe(REMOTE)
  })

  it('lo que no tiene forma se ignora', () => {
    expect(parseMachineCache(null)).toEqual({})
    expect(parseMachineCache('{no')).toEqual({})
    expect(parseMachineCache('[1]')).toEqual({})
    const cache = parseMachineCache(
      JSON.stringify({
        a: { savedAt: 'x' },
        b: { savedAt: 1, spaces: [{ id: 'w' }, { id: 'v', path: '/v' }], agents: [{ record: {} }], servers: 'x' }
      })
    )
    expect(Object.keys(cache)).toEqual(['b'])
    expect(cache.b.spaces).toEqual([{ id: 'v', path: '/v' }])
    expect(cache.b.agents).toEqual([])
    expect(cache.b.servers).toEqual([])
  })

  it('replaceMachineItems sustituye lo de una máquina y deja el resto', () => {
    const list = [agent(LOCAL, 'a'), agent(REMOTE, 'b'), agent(LOCAL, 'c')]
    const next = replaceMachineItems(list, REMOTE, [agent(REMOTE, 'd')])
    expect(next.map((a) => agentKey(a))).toEqual([machineKey(LOCAL, 'a'), machineKey(LOCAL, 'c'), machineKey(REMOTE, 'd')])
  })
})
