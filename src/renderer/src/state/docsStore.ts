// Estado de la vista Docs: raíces por máquina, árboles, la nota abierta (con su máquina de estados `lib/docs/editor`)
// y el modo Leer · Editar. Todo pasa por `machineApi(id).docs` con nivel + ruta relativa; nunca rutas absolutas.

import { create } from 'zustand'
import { docBaseName, docDirOf, docsLevelKey, DOC_TASK_CHANGED_MESSAGE, taskLines } from '@shared/docs'
import type { DocFile, DocsChangedEvent, DocsLevel, DocsRootInfo, DocsTree } from '@shared/docs'
import { errorMessage, machineApi } from '@renderer/lib/api'
import {
  diskRead,
  docText,
  editDoc,
  keepMine,
  openDoc,
  saveConflict,
  saveDone,
  saveFailed,
  saveStarted,
  shouldAutosave,
  useDisk as takeDisk
} from '@renderer/lib/docs/editor'
import type { DocEditorState } from '@renderer/lib/docs/editor'
import { ancestorsOf } from '@renderer/lib/docs/tree'
import { useStore } from './store'

export type DocsMode = 'read' | 'edit'

export interface OpenDocRef {
  machineId: string
  level: DocsLevel
  key: string
  rel: string
}

/** Una raíz concreta: máquina + clave del nivel. */
export const rootId = (machineId: string, key: string): string => `${machineId}\n${key}`

interface DocsState {
  roots: Record<string, DocsRootInfo[]>
  rootsError: Record<string, string>
  trees: Record<string, DocsTree>
  /** Raíces y carpetas desplegadas (`rootId` o `rootId\nrel`). */
  expanded: Record<string, boolean>
  /** Raíz elegida (sin nota): la cabecera la nombra y ofrece «Crear docs/». */
  selectedRoot: { machineId: string; key: string } | null
  open: OpenDocRef | null
  editor: DocEditorState | null
  mode: DocsMode
  /** Línea donde poner el cursor al pasar a editar (doble clic). */
  cursorLine: number | null
  notice: string | null
  loadRoots(machineId: string): Promise<void>
  loadTree(machineId: string, level: DocsLevel): Promise<void>
  toggleExpanded(id: string, value?: boolean): void
  selectRoot(machineId: string, key: string): void
  openDoc(machineId: string, level: DocsLevel, rel: string): Promise<void>
  /** Desde Foco u otra vista: abre la raíz (y la nota, si se da) de un nivel de una máquina. */
  reveal(machineId: string, level: DocsLevel, rel?: string | null): Promise<void>
  closeDoc(): void
  setMode(mode: DocsMode, cursorLine?: number | null): void
  edit(text: string): void
  save(): Promise<void>
  toggleTask(index: number): Promise<void>
  onChanged(machineId: string, event: DocsChangedEvent): void
  resolveKeepMine(): void
  resolveUseDisk(): void
  saveAgain(): Promise<void>
  setNotice(notice: string | null): void
  createRoot(machineId: string, level: DocsLevel): Promise<void>
  create(machineId: string, level: DocsLevel, dirRel: string, name: string, kind: 'note' | 'dir'): Promise<string | null>
}

function rootOf(state: Pick<DocsState, 'roots'>, machineId: string, key: string): DocsRootInfo | null {
  return state.roots[machineId]?.find((r) => r.key === key) ?? null
}

export const useDocsStore = create<DocsState>()((set, get) => {
  /** Recarga la nota abierta del disco (tras un `docs:changed` o un error). */
  async function reloadOpen(): Promise<void> {
    const { open } = get()
    if (!open) return
    try {
      const file = await machineApi(open.machineId).docs.read(open.level, open.rel)
      const { open: now, editor } = get()
      if (now !== open || !editor) return
      set({ editor: diskRead(editor, file, Date.now()) })
    } catch (err) {
      set({ notice: errorMessage(err) })
    }
  }

  return {
    roots: {},
    rootsError: {},
    trees: {},
    expanded: {},
    selectedRoot: null,
    open: null,
    editor: null,
    mode: 'read',
    cursorLine: null,
    notice: null,

    async loadRoots(machineId) {
      try {
        const { roots } = await machineApi(machineId).docs.roots()
        set((s) => {
          const rootsError = { ...s.rootsError }
          delete rootsError[machineId]
          return { roots: { ...s.roots, [machineId]: roots }, rootsError }
        })
      } catch (err) {
        set((s) => ({ rootsError: { ...s.rootsError, [machineId]: errorMessage(err) } }))
      }
    },

    async loadTree(machineId, level) {
      const key = docsLevelKey(level)
      try {
        const tree = await machineApi(machineId).docs.tree(level)
        set((s) => ({ trees: { ...s.trees, [rootId(machineId, key)]: tree } }))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    toggleExpanded(id, value) {
      set((s) => ({ expanded: { ...s.expanded, [id]: value ?? !s.expanded[id] } }))
    },

    selectRoot(machineId, key) {
      set({ selectedRoot: { machineId, key } })
    },

    async openDoc(machineId, level, rel) {
      const key = docsLevelKey(level)
      try {
        const file = await machineApi(machineId).docs.read(level, rel)
        const id = rootId(machineId, key)
        const expanded = { ...get().expanded, [id]: true }
        for (const dir of ancestorsOf(rel)) expanded[`${id}\n${dir}`] = true
        set({
          open: { machineId, level, key, rel },
          selectedRoot: { machineId, key },
          editor: openDoc(file),
          mode: file.exists && file.content.trim() !== '' ? 'read' : 'edit',
          cursorLine: null,
          notice: null,
          expanded
        })
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async reveal(machineId, level, rel) {
      await get().loadRoots(machineId)
      const key = docsLevelKey(level)
      const root = rootOf(get(), machineId, key) ?? get().roots[machineId]?.find((r) => r.level.kind === level.kind && sameLevel(r.level, level))
      const realKey = root?.key ?? key
      const realLevel = root?.level ?? level
      set((s) => ({ selectedRoot: { machineId, key: realKey }, expanded: { ...s.expanded, [rootId(machineId, realKey)]: true } }))
      // Que se vea su space desplegado.
      if (realLevel.kind === 'repo' && root?.spaceId) {
        get().toggleExpanded(rootId(machineId, `space:${root.spaceId}`), true)
      }
      if (root?.exists) await get().loadTree(machineId, realLevel)
      if (rel) await get().openDoc(machineId, realLevel, rel)
      else set({ open: null, editor: null })
    },

    closeDoc() {
      set({ open: null, editor: null, mode: 'read', cursorLine: null })
    },

    setMode(mode, cursorLine = null) {
      set({ mode, cursorLine })
    },

    edit(text) {
      const { editor } = get()
      if (editor) set({ editor: editDoc(editor, text) })
    },

    async save() {
      const { open, editor } = get()
      if (!open || !editor || !shouldAutosave(editor)) return
      const sent = docText(editor)
      set({ editor: saveStarted(editor) })
      try {
        const result = await machineApi(open.machineId).docs.write(open.level, open.rel, sent, editor.base.hash)
        const now = get()
        if (now.open !== open || !now.editor) return
        set({
          editor: result.kind === 'saved' ? saveDone(now.editor, sent, result.file) : saveConflict(now.editor, result.disk)
        })
      } catch (err) {
        const now = get()
        if (now.editor) set({ editor: saveFailed(now.editor), notice: errorMessage(err) })
      }
    },

    async toggleTask(index) {
      const { open, editor } = get()
      if (!open || !editor || editor.draft !== null) return
      const task = taskLines(editor.base.content)[index]
      if (!task) return
      try {
        const result = await machineApi(open.machineId).docs.toggleTask(open.level, open.rel, task.line, task.text)
        const now = get()
        if (now.open !== open || !now.editor) return
        // Lo escrito por mí no es «cambió en disco»: la base pasa a ser lo guardado. Si la tarea ya no estaba, se recarga.
        const editorNow =
          result.kind === 'saved' && now.editor.draft === null
            ? { ...now.editor, base: result.file, status: 'idle' as const }
            : diskRead(now.editor, result.file, Date.now())
        set({
          editor: editorNow,
          notice: result.kind === 'changed' ? result.message || DOC_TASK_CHANGED_MESSAGE : null
        })
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    onChanged(machineId, event) {
      const s = get()
      const id = rootId(machineId, event.key)
      // El árbol de esa raíz, si se tiene.
      if (s.trees[id]) {
        const root = rootOf(s, machineId, event.key)
        if (root) void get().loadTree(machineId, root.level)
      }
      if (s.open && s.open.machineId === machineId && s.open.key === event.key && event.rels.includes(s.open.rel)) {
        void reloadOpen()
      }
    },

    resolveKeepMine() {
      const { editor } = get()
      if (!editor) return
      set({ editor: keepMine(editor) })
      void get().save()
    },

    resolveUseDisk() {
      const { editor } = get()
      if (editor) set({ editor: takeDisk(editor) })
    },

    async saveAgain() {
      const { open, editor } = get()
      if (!open || !editor) return
      const sent = docText(editor)
      try {
        const result = await machineApi(open.machineId).docs.write(open.level, open.rel, sent, null)
        const now = get()
        if (!now.editor) return
        set({
          editor: result.kind === 'saved' ? openDoc(result.file) : saveConflict(now.editor, result.disk)
        })
        await get().loadTree(open.machineId, open.level)
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    setNotice(notice) {
      set({ notice })
    },

    async createRoot(machineId, level) {
      try {
        await machineApi(machineId).docs.createRoot(level)
        await get().loadRoots(machineId)
        await get().loadTree(machineId, level)
        get().toggleExpanded(rootId(machineId, docsLevelKey(level)), true)
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async create(machineId, level, dirRel, name, kind) {
      try {
        const rel = await machineApi(machineId).docs.create(level, dirRel, name, kind)
        await get().loadTree(machineId, level)
        const id = rootId(machineId, docsLevelKey(level))
        get().toggleExpanded(dirRel === '' ? id : `${id}\n${dirRel}`, true)
        if (kind === 'note') await get().openDoc(machineId, level, rel)
        else get().toggleExpanded(`${id}\n${rel}`, true)
        return rel
      } catch (err) {
        set({ notice: errorMessage(err) })
        return null
      }
    }
  }
})

function sameLevel(a: DocsLevel, b: DocsLevel): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'space' && b.kind === 'space') return a.spaceId === b.spaceId
  if (a.kind === 'repo' && b.kind === 'repo') return a.projectPath.toLowerCase() === b.projectPath.toLowerCase()
  return true
}

/** Título de una nota (su nombre sin `.md`). */
export function docTitle(rel: string): string {
  return docBaseName(rel).replace(/\.md$/i, '')
}

/** Carpeta de la nota abierta (para «Nueva nota» junto a ella). */
export function openDocDir(open: OpenDocRef | null): string {
  return open ? docDirOf(open.rel) : ''
}

/** La nota abierta y su raíz, para la cabecera. */
export function useOpenRoot(): DocsRootInfo | null {
  return useDocsStore((s) => {
    const sel = s.open ?? s.selectedRoot
    return sel ? rootOf(s, sel.machineId, sel.key) : null
  })
}

/** Lee una nota de una máquina con su archivo (para Foco: recuento de tareas). */
export async function readDocFile(machineId: string, level: DocsLevel, rel: string): Promise<DocFile> {
  return machineApi(machineId).docs.read(level, rel)
}

/** Abre la vista Docs en un nivel (y una nota) de una máquina: desde Foco, «Para» o los ajustes. */
export function openDocsAt(machineId: string, level: DocsLevel, rel: string | null = null): void {
  void useStore.getState().setCenterMode('docs')
  void useDocsStore.getState().reveal(machineId, level, rel)
}
