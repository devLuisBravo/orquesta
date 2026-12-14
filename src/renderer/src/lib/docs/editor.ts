// Máquina de estados de una nota abierta (`docs/rediseno/05-documentacion.md` §D5): limpia, con cambios, guardando,
// en conflicto o borrada. Pura: la vista le pasa lo que pasa (lectura, edición, guardado) y pinta lo que sale.

import type { DocFile } from '@shared/docs'

export type DocEditStatus = 'idle' | 'saving' | 'conflict' | 'missing'

export interface DocEditorState {
  /** Lo último leído del disco sobre lo que se edita (su `hash` es la huella al guardar). */
  base: DocFile
  /** Borrador sin guardar; null = igual que `base`. */
  draft: string | null
  status: DocEditStatus
  /** En conflicto: lo que hay ahora en disco. */
  disk: DocFile | null
  /** Cuándo se recargó por un cambio en disco (para «cambió en disco hace 1 min»). */
  changedAt: number | null
}

export function openDoc(file: DocFile): DocEditorState {
  return { base: file, draft: null, status: file.exists ? 'idle' : 'missing', disk: null, changedAt: null }
}

/** El texto que se ve (el borrador o lo leído). */
export function docText(state: DocEditorState): string {
  return state.draft ?? state.base.content
}

export function isDirty(state: DocEditorState): boolean {
  return state.draft !== null
}

/** ¿Toca guardar solo? Con cambios y sin nada en curso (en conflicto o borrada, no). */
export function shouldAutosave(state: DocEditorState): boolean {
  return state.draft !== null && state.status === 'idle'
}

/** El usuario escribe. Volver al texto leído deja la nota limpia. */
export function editDoc(state: DocEditorState, text: string): DocEditorState {
  const draft = text === state.base.content ? null : text
  return draft === state.draft ? state : { ...state, draft }
}

/**
 * Llegó una lectura del disco (al abrir, por `docs:changed` o tras un error). Sin cambios pendientes: se recarga en su
 * sitio. Con cambios y el disco distinto: conflicto (el autoguardado se para). Borrado: `missing` (se conserva el texto
 * para «Guardar de nuevo»).
 */
export function diskRead(state: DocEditorState, file: DocFile, now: number): DocEditorState {
  if (!file.exists) {
    if (state.status === 'saving') return state
    return { ...state, status: 'missing', disk: null }
  }
  if (file.hash === state.base.hash) {
    return state.status === 'missing' ? { ...state, status: 'idle' } : state
  }
  if (state.status === 'saving') return state
  if (state.draft === null) {
    return { base: file, draft: null, status: 'idle', disk: null, changedAt: state.base.exists ? now : state.changedAt }
  }
  return { ...state, status: 'conflict', disk: file }
}

export function saveStarted(state: DocEditorState): DocEditorState {
  return { ...state, status: 'saving' }
}

/** Guardado: lo guardado pasa a ser la base; si se siguió escribiendo mientras, el borrador sigue. */
export function saveDone(state: DocEditorState, sent: string, file: DocFile): DocEditorState {
  const draft = state.draft === null || state.draft === sent ? null : state.draft
  return { base: file, draft: draft === file.content ? null : draft, status: 'idle', disk: null, changedAt: state.changedAt }
}

/** El guardado encontró el disco cambiado. */
export function saveConflict(state: DocEditorState, disk: DocFile): DocEditorState {
  if (!disk.exists) return { ...state, status: 'missing', disk: null }
  return { ...state, status: 'conflict', disk }
}

/** El guardado falló por otra cosa: se vuelve a intentar con el siguiente cambio. */
export function saveFailed(state: DocEditorState): DocEditorState {
  return state.status === 'saving' ? { ...state, status: 'idle' } : state
}

/** «Quedarme con lo mío»: la base pasa a ser lo del disco (su huella), el borrador sigue y se guarda encima. */
export function keepMine(state: DocEditorState): DocEditorState {
  if (state.status !== 'conflict' || !state.disk) return state
  const draft = state.draft ?? state.base.content
  return { base: state.disk, draft: draft === state.disk.content ? null : draft, status: 'idle', disk: null, changedAt: state.changedAt }
}

/** «Usar el del disco»: se descarta el borrador. */
export function useDisk(state: DocEditorState): DocEditorState {
  if (!state.disk) return state
  return { base: state.disk, draft: null, status: 'idle', disk: null, changedAt: state.changedAt }
}

/** Líneas que se perderían del disco al quedarse con lo propio (para la confirmación). */
export function linesLost(state: DocEditorState): number {
  if (!state.disk) return 0
  const mine = new Set(docText(state).split(/\r?\n/))
  return state.disk.content.split(/\r?\n/).filter((l) => l.trim() !== '' && !mine.has(l)).length
}
