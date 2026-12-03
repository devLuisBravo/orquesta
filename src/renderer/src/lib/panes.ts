/**
 * Rejilla de terminales del centro: hasta seis paneles por proyecto, cada uno con un agente o la
 * salida de un servidor. Funciones puras: el store guarda un `PaneLayout` por proyecto.
 */

export type PaneKind = 'agent' | 'server'

export interface Pane {
  kind: PaneKind
  id: string
}

export interface PaneLayout {
  panes: Pane[]
  /** Índice del panel con foco (0 si no hay paneles). */
  focused: number
  /** Panel que ocupa todo el centro; null = la rejilla completa. */
  maximized: number | null
}

export const MAX_PANES = 6

export const EMPTY_LAYOUT: PaneLayout = { panes: [], focused: 0, maximized: null }

export function samePane(a: Pane, b: Pane): boolean {
  return a.kind === b.kind && a.id === b.id
}

export function paneIndex(layout: PaneLayout, item: Pane): number {
  return layout.panes.findIndex((p) => samePane(p, item))
}

export function focusedPane(layout: PaneLayout): Pane | null {
  return layout.panes[layout.focused] ?? null
}

function withFocus(layout: PaneLayout, panes: Pane[], focused: number): PaneLayout {
  // Con un panel maximizado, el foco y lo maximizado van juntos (solo se ve ese).
  return { panes, focused, maximized: layout.maximized === null ? null : focused }
}

/** Si ya está en un panel, le da el foco; si no, lo pone en el panel con foco (o crea el primero). */
export function showInFocused(layout: PaneLayout, item: Pane): PaneLayout {
  const existing = paneIndex(layout, item)
  if (existing !== -1) return withFocus(layout, layout.panes, existing)
  if (layout.panes.length === 0) return { panes: [item], focused: 0, maximized: null }
  const focused = Math.min(layout.focused, layout.panes.length - 1)
  const panes = layout.panes.slice()
  panes[focused] = item
  return withFocus(layout, panes, focused)
}

/**
 * Abre un panel nuevo justo después del que tiene el foco y se lo da. Con el máximo abierto,
 * sustituye al que tiene el foco. Si ya estaba en un panel, solo le da el foco. Quita el maximizado.
 */
export function openBeside(layout: PaneLayout, item: Pane): PaneLayout {
  const existing = paneIndex(layout, item)
  if (existing !== -1) return { panes: layout.panes, focused: existing, maximized: null }
  if (layout.panes.length >= MAX_PANES) {
    const panes = layout.panes.slice()
    panes[layout.focused] = item
    return { panes, focused: layout.focused, maximized: null }
  }
  const at = layout.panes.length === 0 ? 0 : Math.min(layout.focused, layout.panes.length - 1) + 1
  const panes = [...layout.panes.slice(0, at), item, ...layout.panes.slice(at)]
  return { panes, focused: at, maximized: null }
}

/** Cierra el panel (no lo que muestra). */
export function closePane(layout: PaneLayout, index: number): PaneLayout {
  if (index < 0 || index >= layout.panes.length) return layout
  const panes = layout.panes.filter((_, i) => i !== index)
  let focused = layout.focused
  if (index < focused) focused -= 1
  else if (index === focused) focused = Math.min(index, panes.length - 1)
  focused = Math.max(0, focused)
  let maximized = layout.maximized
  if (maximized !== null) {
    if (maximized === index) maximized = null
    else if (index < maximized) maximized -= 1
  }
  return { panes, focused, maximized }
}

export function focusPane(layout: PaneLayout, index: number): PaneLayout {
  if (index < 0 || index >= layout.panes.length || index === layout.focused) return layout
  return withFocus(layout, layout.panes, index)
}

export function toggleMaximize(layout: PaneLayout, index: number): PaneLayout {
  if (index < 0 || index >= layout.panes.length) return layout
  return { panes: layout.panes, focused: index, maximized: layout.maximized === index ? null : index }
}

/** Quita los paneles cuyo contenido ya no existe. Devuelve el mismo objeto si no cambia nada. */
export function prunePanes(layout: PaneLayout, exists: (pane: Pane) => boolean): PaneLayout {
  let result = layout
  for (let i = layout.panes.length - 1; i >= 0; i--) {
    if (!exists(layout.panes[i])) result = closePane(result, i)
  }
  return result
}

export interface GridShape {
  cols: number
  rows: number
}

/** 1 = todo, 2 = dos columnas, 3 = tres columnas, 4 = 2×2, 5–6 = 3×2. */
export function gridShape(count: number): GridShape {
  if (count <= 1) return { cols: 1, rows: 1 }
  if (count === 2) return { cols: 2, rows: 1 }
  if (count === 3) return { cols: 3, rows: 1 }
  if (count === 4) return { cols: 2, rows: 2 }
  return { cols: 3, rows: 2 }
}

/** Rectángulo de una celda en fracciones (0–1) del área del centro. */
export interface CellRect {
  left: number
  top: number
  width: number
  height: number
}

/** Rectángulos de los paneles visibles; con uno maximizado, solo ese (ocupa todo). */
export function paneRects(count: number, maximized: number | null): (CellRect | null)[] {
  if (maximized !== null && maximized >= 0 && maximized < count) {
    return Array.from({ length: count }, (_, i) =>
      i === maximized ? { left: 0, top: 0, width: 1, height: 1 } : null
    )
  }
  const { cols, rows } = gridShape(count)
  return Array.from({ length: count }, (_, i) => ({
    left: (i % cols) / cols,
    top: Math.floor(i / cols) / rows,
    width: 1 / cols,
    height: 1 / rows
  }))
}
