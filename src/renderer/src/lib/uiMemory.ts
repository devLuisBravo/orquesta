/**
 * Recordar la interfaz entre sesiones (`localStorage`): proyecto seleccionado, pestaña del panel derecho,
 * vista del centro (terminales o agentes) y paneles de cada proyecto, también los de agentes dormidos. Esos paneles quedan «reservados»: no se
 * pintan, pero guardan su sitio para cuando el agente se reanude. Funciones puras.
 */
import { MAX_PANES, openBeside, samePane, showInFocused, type Pane, type PaneLayout } from './panes'
import { trimUsedAt, type UsedAt } from './recent'

export const UI_STORAGE_KEY = 'orquesta.ui.v1'

export const RIGHT_TABS = ['agents', 'server', 'settings'] as const
export type RightTab = (typeof RIGHT_TABS)[number]

/** Qué se ve en el centro: la rejilla de terminales del proyecto o la vista «Agentes» (todas las tarjetas). */
export const CENTER_MODES = ['terminals', 'agents'] as const
export type CenterMode = (typeof CENTER_MODES)[number]

/** Paneles guardados de un proyecto: todos, también los reservados. Índices sobre `panes`. */
export interface SavedLayout {
  panes: Pane[]
  focused: number
  maximized: number | null
}

export interface SavedUi {
  selectedProjectPath: string | null
  rightTab: RightTab
  centerMode: CenterMode
  /** Clave: `normalizePath` de la ruta del proyecto. */
  layouts: Record<string, SavedLayout>
  /** Último uso de cada proyecto (epoch ms). Clave: `normalizePath` de la ruta del proyecto. */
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

/** Lo guardado, validado. Si el JSON no es válido o no tiene la forma esperada, null (se ignora). */
export function parseSavedUi(raw: string | null): SavedUi | null {
  if (!raw) return null
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(data)) return null
  const selected = data.selectedProjectPath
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
    selectedProjectPath: typeof selected === 'string' && selected !== '' ? selected : null,
    rightTab: RIGHT_TABS.includes(tab as RightTab) ? (tab as RightTab) : 'agents',
    centerMode: CENTER_MODES.includes(mode as CenterMode) ? (mode as CenterMode) : 'terminals',
    layouts,
    projectUsedAt: trimUsedAt(data.projectUsedAt)
  }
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
