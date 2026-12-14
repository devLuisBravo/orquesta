/**
 * Recordar la interfaz entre sesiones (`localStorage`): proyecto seleccionado, pestaña del panel derecho,
 * vista del centro (terminales o agentes) y paneles de cada proyecto, también los de agentes dormidos. Esos paneles quedan «reservados»: no se
 * pintan, pero guardan su sitio para cuando el agente se reanude. Funciones puras.
 *
 * Con varias máquinas (v2), todo lleva su máquina: los proyectos con `projectKey` (`machineId|ruta`) y los paneles
 * con la clave del agente o el servidor (`machineId|id`). Lo guardado en v1 (de antes de haber máquinas, todo de
 * esta) se pasa a v2 con el `machineId` de esta máquina una sola vez; v1 se deja como estaba.
 */
import { machineKey, type ProjectRef } from './machines'
import { MAX_PANES, openBeside, samePane, showInFocused, type Pane, type PaneLayout } from './panes'
import { trimUsedAt, type UsedAt } from './recent'

export const UI_STORAGE_KEY = 'orquesta.ui.v2'
/** Lo de antes de haber varias máquinas: claves sin máquina. Solo se lee para migrarlo. */
export const LEGACY_UI_STORAGE_KEY = 'orquesta.ui.v1'

export const RIGHT_TABS = ['agents', 'server', 'settings'] as const
export type RightTab = (typeof RIGHT_TABS)[number]

/**
 * Qué se ve en el centro: Foco (lo que te necesita, de todas las máquinas; pantalla de inicio), la vista «Agentes»
 * (todas las tarjetas) o la rejilla de terminales del proyecto.
 */
export const CENTER_MODES = ['focus', 'terminals', 'agents', 'docs'] as const
export type CenterMode = (typeof CENTER_MODES)[number]

/** Paneles guardados de un proyecto: todos, también los reservados. Índices sobre `panes`. */
export interface SavedLayout {
  panes: Pane[]
  focused: number
  maximized: number | null
}

export interface SavedUi {
  selectedProject: ProjectRef | null
  rightTab: RightTab
  centerMode: CenterMode
  /** Clave: `projectKey` (máquina y `normalizePath` de la ruta del proyecto). */
  layouts: Record<string, SavedLayout>
  /** Último uso de cada proyecto (epoch ms). Clave: `projectKey`. */
  projectUsedAt: UsedAt
  /** Columna izquierda plegada. Solo se guarda si es true. */
  leftCollapsed?: boolean
  /** Panel derecho plegado. Solo se guarda si es true. */
  rightCollapsed?: boolean
}

/** v1: como `SavedUi` pero sin máquinas (ruta seleccionada, claves por ruta y paneles con el id suelto). */
export interface SavedUiV1 {
  selectedProjectPath: string | null
  rightTab: RightTab
  centerMode: CenterMode
  layouts: Record<string, SavedLayout>
  projectUsedAt: UsedAt
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePane(value: unknown): Pane | null {
  if (!isObject(value)) return null
  if (value.kind !== 'agent' && value.kind !== 'server') return null
  if (typeof value.id !== 'string' || value.id === '') return null
  return { kind: value.kind, id: value.id }
}

function parseIndex(value: unknown, length: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < length ? value : null
}

function parseLayout(value: unknown): SavedLayout | null {
  if (!isObject(value) || !Array.isArray(value.panes)) return null
  const panes: Pane[] = []
  for (const raw of value.panes) {
    const pane = parsePane(raw)
    if (!pane) return null
    if (!panes.some((p) => samePane(p, pane))) panes.push(pane)
  }
  if (panes.length === 0) return null
  return {
    panes,
    focused: parseIndex(value.focused, panes.length) ?? 0,
    maximized: parseIndex(value.maximized, panes.length)
  }
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  return isObject(data) ? data : null
}

/** Lo común de v1 y v2: pestaña, vista y paneles. */
function parseCommon(data: Record<string, unknown>): Omit<SavedUiV1, 'selectedProjectPath'> {
  const tab = data.rightTab
  const mode = data.centerMode
  const layouts: Record<string, SavedLayout> = {}
  if (isObject(data.layouts)) {
    for (const [key, value] of Object.entries(data.layouts)) {
      const layout = parseLayout(value)
      if (layout) layouts[key] = layout
    }
  }
  return {
    rightTab: RIGHT_TABS.includes(tab as RightTab) ? (tab as RightTab) : 'agents',
    centerMode: CENTER_MODES.includes(mode as CenterMode) ? (mode as CenterMode) : 'terminals',
    layouts,
    projectUsedAt: trimUsedAt(data.projectUsedAt)
  }
}

function parseProjectRef(value: unknown): ProjectRef | null {
  if (!isObject(value)) return null
  const { machineId, path } = value
  if (typeof machineId !== 'string' || machineId === '' || typeof path !== 'string' || path === '') return null
  return { machineId, path }
}

/** Lo guardado (v2), validado. Si el JSON no es válido o no tiene la forma esperada, null (se ignora). */
export function parseSavedUi(raw: string | null): SavedUi | null {
  const data = parseJsonObject(raw)
  if (!data) return null
  return {
    selectedProject: parseProjectRef(data.selectedProject),
    ...parseCommon(data),
    ...(data.leftCollapsed === true ? { leftCollapsed: true } : {}),
    ...(data.rightCollapsed === true ? { rightCollapsed: true } : {})
  }
}

/** Lo guardado en v1, validado; null si no hay o no vale. */
export function parseSavedUiV1(raw: string | null): SavedUiV1 | null {
  const data = parseJsonObject(raw)
  if (!data) return null
  const selected = data.selectedProjectPath
  return { selectedProjectPath: typeof selected === 'string' && selected !== '' ? selected : null, ...parseCommon(data) }
}

/** v1 → v2: todo era de esta máquina. Nada se pierde: cada clave y cada panel pasa a llevar su `machineId`. */
export function migrateSavedUi(v1: SavedUiV1, localMachineId: string): SavedUi {
  const prefixed = <T>(record: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).map(([key, value]) => [machineKey(localMachineId, key), value]))
  const layouts: Record<string, SavedLayout> = {}
  for (const [key, layout] of Object.entries(v1.layouts)) {
    layouts[machineKey(localMachineId, key)] = {
      ...layout,
      panes: layout.panes.map((pane) => ({ ...pane, id: machineKey(localMachineId, pane.id) }))
    }
  }
  return {
    selectedProject: v1.selectedProjectPath ? { machineId: localMachineId, path: v1.selectedProjectPath } : null,
    rightTab: v1.rightTab,
    centerMode: v1.centerMode,
    layouts,
    projectUsedAt: prefixed(v1.projectUsedAt)
  }
}

/** Lo mínimo de `localStorage` que hace falta (para probarlo sin navegador). */
export interface UiStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * La interfaz guardada: la de v2 si la hay; si no, la de v1 migrada con la máquina de esta ventana, que se guarda ya
 * en v2 (así se migra una sola vez). v1 no se toca. Sin `machineId` de esta máquina no se migra nada.
 */
export function loadSavedUi(storage: UiStorage, localMachineId: string): SavedUi | null {
  const current = parseSavedUi(storage.getItem(UI_STORAGE_KEY))
  if (current) return current
  if (localMachineId === '') return null
  const legacy = parseSavedUiV1(storage.getItem(LEGACY_UI_STORAGE_KEY))
  if (!legacy) return null
  const migrated = migrateSavedUi(legacy, localMachineId)
  try {
    storage.setItem(UI_STORAGE_KEY, JSON.stringify(migrated))
  } catch {
    // Sin espacio o sin acceso: se volverá a migrar la próxima vez (v1 sigue ahí).
  }
  return migrated
}

const has = (list: Pane[], item: Pane): boolean => list.some((p) => samePane(p, item))

/**
 * Orden completo de los paneles de un proyecto: los visibles, más los de `memory` que no están a la vista
 * y `keep` acepta (reservados), cada uno justo después del panel que tenía delante. Si el resultado es
 * igual a `memory`, devuelve ese mismo array.
 */
export function mergeMemory(visible: Pane[], memory: Pane[], keep: (pane: Pane) => boolean): Pane[] {
  const result = visible.slice()
  memory.forEach((pane, i) => {
    if (has(result, pane) || !keep(pane)) return
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const index = result.findIndex((p) => samePane(p, memory[j]))
      if (index !== -1) {
        at = index + 1
        break
      }
    }
    result.splice(at, 0, pane)
  })
  const same = result.length === memory.length && result.every((p, i) => samePane(p, memory[i]))
  return same ? memory : result
}

/** Lo que se guarda: el orden completo (`memory`, que ya incluye los visibles) con el foco y el maximizado. */
export function toSavedLayout(layout: PaneLayout, memory: Pane[]): SavedLayout | null {
  const panes = mergeMemory(layout.panes, memory, () => true)
  if (panes.length === 0) return null
  const indexOf = (index: number | null): number | null => {
    const pane = index === null ? undefined : layout.panes[index]
    if (!pane) return null
    const at = panes.findIndex((p) => samePane(p, pane))
    return at === -1 ? null : at
  }
  return { panes, focused: indexOf(layout.focused) ?? 0, maximized: indexOf(layout.maximized) }
}

/** Paneles que se pintan de lo guardado: solo los que existen. Foco y maximizado siguen a su panel. */
export function visibleLayout(saved: SavedLayout, exists: (pane: Pane) => boolean): PaneLayout {
  const panes = saved.panes.filter(exists).slice(0, MAX_PANES)
  const indexOf = (index: number | null): number | null => {
    const pane = index === null ? undefined : saved.panes[index]
    if (!pane) return null
    const at = panes.findIndex((p) => samePane(p, pane))
    return at === -1 ? null : at
  }
  return { panes, focused: indexOf(saved.focused) ?? 0, maximized: indexOf(saved.maximized) }
}

/**
 * Pone `item` (un agente que vuelve) en el sitio que tenía según `memory`: después de los paneles que
 * tenía delante y que siguen a la vista. Si ya está en un panel, le da el foco; si no tenía sitio
 * guardado o ya hay el máximo de paneles, se abre al lado del que tiene el foco.
 */
export function restorePosition(layout: PaneLayout, memory: Pane[], item: Pane): PaneLayout {
  if (has(layout.panes, item)) return showInFocused(layout, item)
  const index = memory.findIndex((p) => samePane(p, item))
  if (index === -1 || layout.panes.length >= MAX_PANES) return openBeside(layout, item)
  const at = memory.slice(0, index).filter((p) => has(layout.panes, p)).length
  const panes = [...layout.panes.slice(0, at), item, ...layout.panes.slice(at)]
  return { panes, focused: at, maximized: null }
}
