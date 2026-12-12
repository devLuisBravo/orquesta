import { describe, expect, it } from 'vitest'
import { EMPTY_LAYOUT, MAX_PANES, type Pane, type PaneLayout } from './panes'
import {
  LEGACY_UI_STORAGE_KEY,
  loadSavedUi,
  mergeMemory,
  migrateSavedUi,
  parseSavedUi,
  parseSavedUiV1,
  restorePosition,
  toSavedLayout,
  UI_STORAGE_KEY,
  visibleLayout,
  type UiStorage
} from './uiMemory'

const a = (id: string): Pane => ({ kind: 'agent', id })
const s = (id: string): Pane => ({ kind: 'server', id })

function layout(panes: Pane[], focused = 0, maximized: number | null = null): PaneLayout {
  return { panes, focused, maximized }
}

describe('parseSavedUi', () => {
  it('ignora lo que no es JSON válido o no tiene forma', () => {
    expect(parseSavedUi(null)).toBeNull()
    expect(parseSavedUi('{no')).toBeNull()
    expect(parseSavedUi('[1,2]')).toBeNull()
    expect(parseSavedUi('"x"')).toBeNull()
  })

  it('lee lo guardado y descarta lo inválido por partes', () => {
    const raw = JSON.stringify({
      selectedProject: { machineId: 'm', path: 'C:\\repos\\a' },
      rightTab: 'server',
      centerMode: 'agents',
      layouts: {
        'm|c:/repos/a': { panes: [a('m|1'), s('m|2'), a('m|1')], focused: 1, maximized: 7 },
        bad: { panes: [{ kind: 'x', id: '1' }] },
        empty: { panes: [] }
      },
      projectUsedAt: { 'm|c:/repos/a': 1700000000000, 'm|c:/repos/b': -3, 'm|c:/repos/c': 'x' }
    })
    expect(parseSavedUi(raw)).toEqual({
      selectedProject: { machineId: 'm', path: 'C:\\repos\\a' },
      rightTab: 'server',
      centerMode: 'agents',
      layouts: { 'm|c:/repos/a': { panes: [a('m|1'), s('m|2')], focused: 1, maximized: null } },
      projectUsedAt: { 'm|c:/repos/a': 1700000000000 }
    })
  })

  it('recuerda las columnas plegadas solo si es true', () => {
    const both = parseSavedUi('{"leftCollapsed":true,"rightCollapsed":true}')
    expect(both?.leftCollapsed).toBe(true)
    expect(both?.rightCollapsed).toBe(true)
    const none = parseSavedUi('{"leftCollapsed":"sí","rightCollapsed":false}')
    expect(none).not.toHaveProperty('leftCollapsed')
    expect(none).not.toHaveProperty('rightCollapsed')
  })

  it('pone valores por defecto si faltan', () => {
    expect(parseSavedUi('{"rightTab":"otra","centerMode":"kanban"}')).toEqual({
      selectedProject: null,
      rightTab: 'agents',
      centerMode: 'terminals',
      layouts: {},
      projectUsedAt: {}
    })
    // Un proyecto seleccionado sin máquina no vale.
    expect(parseSavedUi('{"selectedProject":{"path":"/r/a"}}')?.selectedProject).toBeNull()
  })
})

/** La forma de v1 (sin máquinas), como la guardaban las versiones anteriores. */
const V1 = JSON.stringify({
  selectedProjectPath: 'C:\\repos\\a',
  rightTab: 'server',
  centerMode: 'agents',
  layouts: {
    'c:/repos/a': { panes: [a('1'), s('2')], focused: 1, maximized: null },
    'c:/repos/b': { panes: [a('3')], focused: 0, maximized: 0 }
  },
  projectUsedAt: { 'c:/repos/a': 1700000000000, 'c:/repos/b': 1600000000000 }
})

describe('migración de la interfaz guardada (v1 → v2)', () => {
  it('todo pasa a ser de esta máquina y no se pierde nada', () => {
    const v1 = parseSavedUiV1(V1)
    expect(v1).not.toBeNull()
    expect(migrateSavedUi(v1!, 'local')).toEqual({
      selectedProject: { machineId: 'local', path: 'C:\\repos\\a' },
      rightTab: 'server',
      centerMode: 'agents',
      layouts: {
        'local|c:/repos/a': { panes: [a('local|1'), s('local|2')], focused: 1, maximized: null },
        'local|c:/repos/b': { panes: [a('local|3')], focused: 0, maximized: 0 }
      },
      projectUsedAt: { 'local|c:/repos/a': 1700000000000, 'local|c:/repos/b': 1600000000000 }
    })
  })

  it('sin proyecto seleccionado, sigue sin él', () => {
    const v1 = parseSavedUiV1('{"rightTab":"agents"}')
    expect(migrateSavedUi(v1!, 'local').selectedProject).toBeNull()
  })
})

function memoryStorage(initial: Record<string, string>): UiStorage & { data: Record<string, string>; writes: number } {
  const data = { ...initial }
  const storage = {
    data,
    writes: 0,
    getItem: (key: string) => data[key] ?? null,
    setItem: (key: string, value: string) => {
      storage.writes++
      data[key] = value
    }
  }
  return storage
}

describe('loadSavedUi', () => {
  it('migra v1 una sola vez: guarda v2 y deja v1 como estaba', () => {
    const storage = memoryStorage({ [LEGACY_UI_STORAGE_KEY]: V1 })
    const first = loadSavedUi(storage, 'local')
    expect(first?.selectedProject).toEqual({ machineId: 'local', path: 'C:\\repos\\a' })
    expect(storage.writes).toBe(1)
    expect(storage.data[LEGACY_UI_STORAGE_KEY]).toBe(V1)
    expect(parseSavedUi(storage.data[UI_STORAGE_KEY] ?? null)).toEqual(first)

    // La segunda vez ya lee v2 (aunque v1 siga ahí) y no escribe nada.
    expect(loadSavedUi(storage, 'local')).toEqual(first)
    expect(storage.writes).toBe(1)
  })

  it('v2 manda sobre v1', () => {
    const v2 = JSON.stringify({ selectedProject: { machineId: 'local', path: '/r/b' } })
    const storage = memoryStorage({ [UI_STORAGE_KEY]: v2, [LEGACY_UI_STORAGE_KEY]: V1 })
    expect(loadSavedUi(storage, 'local')?.selectedProject).toEqual({ machineId: 'local', path: '/r/b' })
    expect(storage.writes).toBe(0)
  })

  it('sin la máquina de esta ventana no migra; sin nada guardado, null', () => {
    const storage = memoryStorage({ [LEGACY_UI_STORAGE_KEY]: V1 })
    expect(loadSavedUi(storage, '')).toBeNull()
    expect(storage.writes).toBe(0)
    expect(loadSavedUi(memoryStorage({}), 'local')).toBeNull()
  })

  it('si no se puede escribir, devuelve igual lo migrado', () => {
    const storage: UiStorage = {
      getItem: (key) => (key === LEGACY_UI_STORAGE_KEY ? V1 : null),
      setItem: () => {
        throw new Error('lleno')
      }
    }
    expect(loadSavedUi(storage, 'local')?.layouts['local|c:/repos/b']).toBeDefined()
  })
})

describe('mergeMemory', () => {
  it('conserva los reservados en su sitio', () => {
    const memory = [a('1'), a('2'), a('3')]
    expect(mergeMemory([a('1'), a('3')], memory, () => true)).toBe(memory)
  })

  it('quita los que ya no se reservan y añade los nuevos visibles', () => {
    const memory = [a('1'), a('2'), a('3')]
    const keep = (p: Pane): boolean => p.id !== '3'
    expect(mergeMemory([a('1'), a('4')], memory, keep)).toEqual([a('1'), a('2'), a('4')])
  })

  it('un reservado sin nada delante va el primero', () => {
    expect(mergeMemory([a('2')], [a('1'), a('2')], () => true)).toEqual([a('1'), a('2')])
  })
})

describe('toSavedLayout y visibleLayout', () => {
  it('guarda el orden completo y recupera solo lo que existe, con su foco', () => {
    const saved = toSavedLayout(layout([a('1'), a('3')], 1), [a('1'), a('2'), a('3')])
    expect(saved).toEqual({ panes: [a('1'), a('2'), a('3')], focused: 2, maximized: null })
    const alive = new Set(['1', '3'])
    expect(visibleLayout(saved!, (p) => alive.has(p.id))).toEqual(layout([a('1'), a('3')], 1))
  })

  it('el foco en un reservado vuelve al primero', () => {
    const saved = { panes: [a('1'), a('2')], focused: 1, maximized: 1 }
    expect(visibleLayout(saved, (p) => p.id === '1')).toEqual(layout([a('1')], 0, null))
  })

  it('sin paneles no guarda nada', () => {
    expect(toSavedLayout(EMPTY_LAYOUT, [])).toBeNull()
  })
})

describe('restorePosition', () => {
  const memory = [a('1'), a('2'), s('x'), a('3')]

  it('vuelve a su sitio', () => {
    expect(restorePosition(layout([a('1'), s('x'), a('3')], 2), memory, a('2'))).toEqual(
      layout([a('1'), a('2'), s('x'), a('3')], 1)
    )
  })

  it('al principio si lo de delante no se ve', () => {
    expect(restorePosition(layout([a('3')]), memory, a('2'))).toEqual(layout([a('2'), a('3')], 0))
  })

  it('sin sitio guardado, al lado del foco', () => {
    expect(restorePosition(layout([a('1'), a('3')], 0), memory, a('9'))).toEqual(layout([a('1'), a('9'), a('3')], 1))
  })

  it('si ya está, solo le da el foco', () => {
    expect(restorePosition(layout([a('1'), a('2')], 0), memory, a('2'))).toEqual(layout([a('1'), a('2')], 1))
  })

  it('con el máximo de paneles, sustituye al del foco', () => {
    const full = layout(Array.from({ length: MAX_PANES }, (_, i) => a(`f${i}`)), 2)
    const next = restorePosition(full, [a('2'), ...full.panes], a('2'))
    expect(next.panes[2]).toEqual(a('2'))
    expect(next.panes).toHaveLength(MAX_PANES)
  })
})
