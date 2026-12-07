import { describe, expect, it } from 'vitest'
import type { AgentActivity, AgentInfo, AgentStatus, Space } from '@shared/types'
import {
  cardStatus,
  currentSelection,
  fieldGroups,
  fieldOrder,
  hasDraft,
  LOOSE_GROUP_NAME,
  needsYou,
  needsYouCount,
  stepSelection,
  summaryCounts,
  summaryParts,
  verticalNeighbor,
  withDraft
} from './agentsView'
import type { VisibleState } from './agentState'

interface AgentOpts {
  activity?: AgentActivity
  status?: AgentStatus
  createdAt?: string
  since?: string
  project?: string
}

type MachineAgent = AgentInfo & { machineId: string }

/** Clave del agente (o del grupo) `id` de la máquina de prueba. */
const k = (id: string, machineId = 'm'): string => `${machineId}|${id}`

function agent(id: string, opts: AgentOpts & { machineId?: string } = {}): MachineAgent {
  return {
    machineId: opts.machineId ?? 'm',
    record: { id, title: id, projectPath: opts.project ?? '/dev/work/api', createdAt: opts.createdAt ?? '2026-01-01T09:00:00Z' },
    runtime: {
      status: opts.status ?? 'running',
      activity: opts.activity ?? 'idle',
      activitySince: opts.since ?? '2026-01-01T10:00:00Z'
    }
  } as MachineAgent
}

type MachineSpace = Space & { machineId: string }

const spaces: MachineSpace[] = [
  { machineId: 'm', id: 'work', path: '/dev/work', name: 'work', addedAt: '2026-01-01T00:00:00Z' },
  {
    machineId: 'm',
    id: 'home',
    path: '/dev/home',
    name: 'home',
    addedAt: '2026-01-02T00:00:00Z',
    extraProjects: ['/elsewhere/dotfiles']
  }
]
const posix = (): boolean => false

describe('cardStatus', () => {
  it('etiqueta y tono de cada estado', () => {
    const cases: [VisibleState, string, string][] = [
      ['needs-input', 'Necesita algo', 'needs'],
      ['failed', 'Error', 'error'],
      ['done', 'Terminado', 'done'],
      ['working', 'Trabajando', 'work'],
      ['waiting', 'Esperando', 'wait'],
      ['seen', 'Visto', 'seen'],
      ['idle', 'En espera', 'idle'],
      ['closing', 'Cerrando…', 'closed'],
      ['closed', 'Dormido', 'closed']
    ]
    for (const [state, label, tone] of cases) expect(cardStatus(state)).toEqual({ label, tone })
  })

  it('si se sabe qué pide, lo dice', () => {
    expect(cardStatus('needs-input', 'permission')).toEqual({ label: 'Permiso', tone: 'needs' })
    expect(cardStatus('needs-input', 'question').label).toBe('Pregunta')
    expect(cardStatus('needs-input', 'plan').label).toBe('Plan')
    // Fuera de «te necesita» no cambia nada.
    expect(cardStatus('working', 'permission').label).toBe('Trabajando')
  })
})

describe('fieldGroups', () => {
  it('por space (en el orden de los spaces) y por creación; los de fuera, al final', () => {
    const agents = [
      agent('h2', { project: '/dev/home/blog', createdAt: '2026-01-01T12:00:00Z' }),
      agent('loose', { project: '/tmp/suelto' }),
      agent('w2', { project: '/dev/work/web', createdAt: '2026-01-01T11:00:00Z' }),
      agent('w1', { project: '/dev/work/api', createdAt: '2026-01-01T08:00:00Z' }),
      agent('h1', { project: '/elsewhere/dotfiles', createdAt: '2026-01-01T07:00:00Z' })
    ]
    expect(fieldGroups(agents, spaces, posix)).toEqual([
      { key: k('work'), machineId: 'm', name: 'work', ids: [k('w1'), k('w2')] },
      { key: k('home'), machineId: 'm', name: 'home', ids: [k('h1'), k('h2')] },
      { key: k(''), machineId: 'm', name: LOOSE_GROUP_NAME, ids: [k('loose')] }
    ])
  })

  it('solo los vivos (cerrándose también)', () => {
    const agents = [
      agent('a', { status: 'running' }),
      agent('b', { status: 'closing' }),
      agent('c', { status: 'closed' }),
      agent('d', { status: 'error' })
    ]
    expect(fieldOrder(fieldGroups(agents, spaces, posix))).toEqual([k('a'), k('b')])
  })

  it('el estado no mueve ninguna tarjeta', () => {
    const before = [agent('a', { activity: 'idle' }), agent('b', { activity: 'working' }), agent('c', { activity: 'done' })]
    const after = [
      agent('a', { activity: 'needs-input' }),
      agent('b', { activity: 'failed' }),
      agent('c', { activity: 'working' })
    ]
    expect(fieldOrder(fieldGroups(after, spaces, posix))).toEqual(fieldOrder(fieldGroups(before, spaces, posix)))
  })

  it('a igual creación, por orden de apertura; fecha ilegible, al final', () => {
    const agents = [
      agent('bad', { createdAt: 'nope' }),
      agent('x', { createdAt: '2026-01-01T09:00:00Z' }),
      agent('y', { createdAt: '2026-01-01T09:00:00Z' })
    ]
    expect(fieldOrder(fieldGroups(agents, spaces, posix))).toEqual([k('x'), k('y'), k('bad')])
  })

  it('en Windows compara rutas sin distinguir mayúsculas ni barras', () => {
    const win: MachineSpace[] = [{ machineId: 'm', id: 's', path: 'C:\\Dev\\Work', name: 'Work', addedAt: '' }]
    const agents = [agent('a', { project: 'c:/dev/work/api' })]
    expect(fieldGroups(agents, win, () => true)).toEqual([{ key: k('s'), machineId: 'm', name: 'Work', ids: [k('a')] }])
  })

  it('sin agentes vivos, sin grupos', () => {
    expect(fieldGroups([agent('a', { status: 'closed' })], spaces, posix)).toEqual([])
  })

  it('cada agente va a un space de su máquina; los de fuera, un grupo por máquina', () => {
    const other: MachineSpace[] = [
      ...spaces,
      { machineId: 'm2', id: 'work', path: '/dev/work', name: 'work (m2)', addedAt: '2026-01-03T00:00:00Z' }
    ]
    const agents = [
      agent('a', { project: '/dev/work/api' }),
      agent('a', { project: '/dev/work/api', machineId: 'm2' }),
      agent('x', { project: '/tmp/x', machineId: 'm2' }),
      agent('y', { project: '/tmp/y' })
    ]
    expect(fieldGroups(agents, other, posix)).toEqual([
      { key: k('work'), machineId: 'm', name: 'work', ids: [k('a')] },
      { key: k('work', 'm2'), machineId: 'm2', name: 'work (m2)', ids: [k('a', 'm2')] },
      { key: k('', 'm2'), machineId: 'm2', name: LOOSE_GROUP_NAME, ids: [k('x', 'm2')] },
      { key: k(''), machineId: 'm', name: LOOSE_GROUP_NAME, ids: [k('y')] }
    ])
  })
})

describe('summaryCounts y summaryParts', () => {
  const agents = [
    agent('n1', { activity: 'needs-input' }),
    agent('n2', { activity: 'needs-input' }),
    agent('err', { activity: 'failed' }),
    agent('w', { activity: 'working' }),
    agent('wait', { activity: 'waiting' }),
    agent('d', { activity: 'done', since: 'T1' }),
    agent('seen', { activity: 'done', since: 'T2' }),
    agent('idle', { activity: 'idle' }),
    agent('closing', { status: 'closing', activity: 'needs-input' }),
    agent('closed', { status: 'closed', activity: 'done' })
  ]

  it('cuenta los vivos en su grupo; el error, entre los que te necesitan', () => {
    expect(summaryCounts(agents, { [k('seen')]: 'T2' })).toEqual({ needs: 3, working: 2, done: 1, waiting: 2 })
  })

  it('un terminado ya visto pasa de listos a en espera', () => {
    expect(summaryCounts(agents, { [k('seen')]: 'T2', [k('d')]: 'T1' })).toEqual({ needs: 3, working: 2, done: 0, waiting: 3 })
  })

  it('partes no vacías en orden, en singular o plural', () => {
    expect(summaryParts({ needs: 7, working: 6, done: 2, waiting: 4 })).toEqual([
      { key: 'needs', count: 7, label: 'te necesitan' },
      { key: 'working', count: 6, label: 'trabajando' },
      { key: 'done', count: 2, label: 'listos' },
      { key: 'waiting', count: 4, label: 'en espera' }
    ])
    expect(summaryParts({ needs: 1, working: 0, done: 1, waiting: 0 })).toEqual([
      { key: 'needs', count: 1, label: 'te necesita' },
      { key: 'done', count: 1, label: 'listo' }
    ])
    expect(summaryParts({ needs: 0, working: 0, done: 0, waiting: 0 })).toEqual([])
  })

  it('needsYou: pide algo o error, solo en marcha (misma regla que el contador de la columna)', () => {
    expect(needsYou(agent('a', { activity: 'needs-input' }))).toBe(true)
    expect(needsYou(agent('b', { activity: 'failed' }))).toBe(true)
    expect(needsYou(agent('c', { activity: 'working' }))).toBe(false)
    expect(needsYou(agent('d', { activity: 'failed', status: 'closing' }))).toBe(false)
  })

  it('needsYouCount: los que piden algo y los que tienen error, vivos y en marcha', () => {
    expect(needsYouCount(agents)).toBe(3)
    expect(needsYouCount(agents)).toBe(summaryCounts(agents, {}).needs)
    expect(needsYouCount([])).toBe(0)
  })
})

describe('borradores', () => {
  it('guarda, sustituye y quita el que queda en blanco', () => {
    const a = withDraft({}, 'x', 'hola')
    expect(a).toEqual({ x: 'hola' })
    expect(withDraft(a, 'x', 'hola')).toBe(a)
    expect(withDraft(a, 'x', 'adiós')).toEqual({ x: 'adiós' })
    expect(withDraft(a, 'x', '   ')).toEqual({})
    const empty = {}
    expect(withDraft(empty, 'y', '')).toBe(empty)
  })

  it('hasDraft solo con texto', () => {
    expect(hasDraft({ x: 'hola' }, 'x')).toBe(true)
    expect(hasDraft({ x: '  ' }, 'x')).toBe(false)
    expect(hasDraft({}, 'x')).toBe(false)
  })
})

describe('navegación', () => {
  const order = ['a', 'b', 'c']

  it('currentSelection: la seleccionada si sigue; si no, la primera', () => {
    expect(currentSelection(order, 'b')).toBe('b')
    expect(currentSelection(order, 'gone')).toBe('a')
    expect(currentSelection(order, null)).toBe('a')
    expect(currentSelection([], 'a')).toBeNull()
  })

  it('stepSelection avanza y retrocede sin pasar de los extremos', () => {
    expect(stepSelection(order, 'a', 1)).toBe('b')
    expect(stepSelection(order, 'b', -1)).toBe('a')
    expect(stepSelection(order, 'c', 1)).toBe('c')
    expect(stepSelection(order, 'a', -1)).toBe('a')
  })

  it('stepSelection sin selección: la primera al avanzar y la última al retroceder', () => {
    expect(stepSelection(order, null, 1)).toBe('a')
    expect(stepSelection(order, 'gone', -1)).toBe('c')
    expect(stepSelection([], null, 1)).toBeNull()
  })

  // Rejilla de 3 columnas con una segunda fila de 2 y, debajo, otro grupo con 1.
  const rect = (left: number, top: number) => ({ left, top, right: left + 160, bottom: top + 80 })
  const rects = [rect(0, 0), rect(180, 0), rect(360, 0), rect(0, 100), rect(180, 100), rect(0, 240)]

  it('verticalNeighbor: la de la fila de abajo o de arriba más cercana en horizontal', () => {
    expect(verticalNeighbor(rects, 1, 'down')).toBe(4)
    expect(verticalNeighbor(rects, 2, 'down')).toBe(4)
    expect(verticalNeighbor(rects, 4, 'up')).toBe(1)
    expect(verticalNeighbor(rects, 4, 'down')).toBe(5)
    expect(verticalNeighbor(rects, 5, 'up')).toBe(3)
  })

  it('verticalNeighbor: null en la primera y la última fila', () => {
    expect(verticalNeighbor(rects, 0, 'up')).toBeNull()
    expect(verticalNeighbor(rects, 5, 'down')).toBeNull()
    expect(verticalNeighbor(rects, 9, 'down')).toBeNull()
  })
})
