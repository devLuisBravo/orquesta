// Estado de los ajustes del proyecto (Fase 4). ui-panes solo lee `openFor`. Cada proyecto es de una máquina
// (`ProjectRef`): sus archivos se leen y escriben en el anfitrión de esa máquina.
import { create } from 'zustand'
import type { ConfigChangedEvent, ConfigEdit, ConfigPreview, ProjectConfigOverview } from '@shared/config'
import { errorMessage, localMachineId, machineApi } from '@renderer/lib/api'
import type { ProjectRef } from '@renderer/lib/machines'

/** ¿Es el mismo proyecto? (las rutas llegan tal cual de main, sin normalizar). */
export function isSameProject(a: ProjectRef | null, b: ProjectRef | null): boolean {
  if (!a || !b) return a === b
  return a.machineId === b.machineId && a.path === b.path
}

/** Cómo terminó un guardado: aplicado, cancelado o «descartar y recargar» tras un error. */
export type SaveOutcome = 'applied' | 'cancelled' | 'reload'

export interface SaveOptions {
  /** Título del diálogo de la vista previa. */
  title: string
  /** Texto del botón de confirmar (por defecto «Guardar»). */
  confirmLabel?: string
  danger?: boolean
}

export interface SaveRequest extends SaveOptions {
  /** Máquina del proyecto (la de la vista de ajustes abierta). */
  machineId: string
  projectPath: string
  edit: ConfigEdit
  phase: 'previewing' | 'ready' | 'applying' | 'failed'
  preview: ConfigPreview | null
  /** Error de la vista previa o de la escritura (p. ej. conflicto). */
  error: string | null
  resolve(outcome: SaveOutcome): void
}

export interface SettingsState {
  /** Proyecto cuyos ajustes se ven en el centro; null = el centro muestra las terminales. */
  openFor: ProjectRef | null
  /** Sección abierta (`SettingsSection` de `lib/settings/sections`). */
  section: string | null
  open(project: ProjectRef, section?: string | null): void
  close(): void

  /** Resumen del último proyecto pedido (`overviewFor`). */
  overview: ProjectConfigOverview | null
  overviewFor: ProjectRef | null
  overviewError: string | null
  loadOverview(project: ProjectRef): Promise<void>

  /** Sube cada vez que main avisa de que cambió un archivo de configuración del proyecto abierto. */
  changeTick: number
  /** Cambio de un archivo de un proyecto de esa máquina. */
  notifyChanged(event: ConfigChangedEvent, machineId: string): void

  /** Guardado en curso (vista previa → confirmar → escribir). */
  save: SaveRequest | null
  /**
   * Abre la vista previa del cambio; se resuelve cuando el diálogo se cierra. Los guardados salen de la vista de
   * ajustes abierta: el proyecto es de su máquina.
   */
  requestSave(projectPath: string, edit: ConfigEdit, options: SaveOptions): Promise<SaveOutcome>
  /** Vuelve a pedir la vista previa con lo que hay ahora en disco. */
  retryPreview(): Promise<void>
  confirmSave(): Promise<void>
  finishSave(outcome: SaveOutcome): void

  /**
   * Proyecto cuyo último guardado tenía avisos (p. ej. «se aplica al reiniciar»): se ofrece reiniciar
   * sus agentes vivos. null = nada que ofrecer.
   */
  restartOfferFor: ProjectRef | null
  closeRestartOffer(): void
}

export const useSettingsStore = create<SettingsState>((set, get) => {
  async function runPreview(): Promise<void> {
    const req = get().save
    if (!req) return
    set({ save: { ...req, phase: 'previewing', preview: null, error: null } })
    try {
      const preview = await machineApi(req.machineId).config.preview(req.projectPath, req.edit)
      if (get().save?.edit !== req.edit) return
      set({ save: { ...req, phase: 'ready', preview, error: null } })
    } catch (err) {
      if (get().save?.edit !== req.edit) return
      set({ save: { ...req, phase: 'failed', preview: null, error: errorMessage(err) } })
    }
  }

  return {
    openFor: null,
    section: null,
    open: (project, section = null) => set({ openFor: project, section }),
    close: () => set({ openFor: null, section: null }),

    overview: null,
    overviewFor: null,
    overviewError: null,
    loadOverview: async (project) => {
      if (!isSameProject(get().overviewFor, project)) set({ overview: null, overviewFor: project, overviewError: null })
      try {
        const overview = await machineApi(project.machineId).config.overview(project.path)
        if (!isSameProject(get().overviewFor, project)) return
        set({ overview, overviewError: null })
      } catch (err) {
        if (!isSameProject(get().overviewFor, project)) return
        set({ overviewError: errorMessage(err) })
      }
    },

    changeTick: 0,
    notifyChanged: (event, machineId) => {
      const { openFor, overviewFor } = get()
      const changed: ProjectRef = { machineId, path: event.projectPath }
      if (!isSameProject(changed, openFor) && !isSameProject(changed, overviewFor)) return
      set((s) => ({ changeTick: s.changeTick + 1 }))
      if (overviewFor && isSameProject(changed, overviewFor)) void get().loadOverview(overviewFor)
    },

    save: null,
    requestSave: (projectPath, edit, options) => {
      get().save?.resolve('cancelled')
      return new Promise<SaveOutcome>((resolve) => {
        const machineId = get().openFor?.machineId ?? localMachineId()
        set({
          save: { ...options, machineId, projectPath, edit, phase: 'previewing', preview: null, error: null, resolve }
        })
        void runPreview()
      })
    },
    retryPreview: runPreview,
    confirmSave: async () => {
      const req = get().save
      if (!req || req.phase !== 'ready' || !req.preview) return
      if (req.preview.errors.length > 0 || req.preview.changes.length === 0) return
      set({ save: { ...req, phase: 'applying', error: null } })
      try {
        const overview = await machineApi(req.machineId).config.apply(req.projectPath, req.edit, req.preview.baseHashes)
        const project: ProjectRef = { machineId: req.machineId, path: req.projectPath }
        if (isSameProject(get().overviewFor, project)) set({ overview, overviewError: null })
        set({ save: null, restartOfferFor: req.preview.warnings.length > 0 ? project : null })
        req.resolve('applied')
      } catch (err) {
        if (get().save?.edit !== req.edit) return
        set({ save: { ...req, phase: 'failed', error: errorMessage(err) } })
      }
    },
    finishSave: (outcome) => {
      const req = get().save
      if (!req || req.phase === 'applying') return
      set({ save: null })
      req.resolve(outcome)
    },

    restartOfferFor: null,
    closeRestartOffer: () => set({ restartOfferFor: null })
  }
})
