// Estado de los ajustes del proyecto (Fase 4). ui-panes solo lee `openFor`.
import { create } from 'zustand'
import type { ConfigChangedEvent, ConfigEdit, ConfigPreview, ProjectConfigOverview } from '@shared/config'
import { errorMessage, getApi } from '@renderer/lib/api'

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
  openFor: string | null
  /** Sección abierta (`SettingsSection` de `lib/settings/sections`). */
  section: string | null
  open(projectPath: string, section?: string | null): void
  close(): void

  /** Resumen del último proyecto pedido (`overviewFor`). */
  overview: ProjectConfigOverview | null
  overviewFor: string | null
  overviewError: string | null
  loadOverview(projectPath: string): Promise<void>

  /** Sube cada vez que main avisa de que cambió un archivo de configuración del proyecto abierto. */
  changeTick: number
  notifyChanged(event: ConfigChangedEvent): void

  /** Guardado en curso (vista previa → confirmar → escribir). */
  save: SaveRequest | null
  /** Abre la vista previa del cambio; se resuelve cuando el diálogo se cierra. */
  requestSave(projectPath: string, edit: ConfigEdit, options: SaveOptions): Promise<SaveOutcome>
  /** Vuelve a pedir la vista previa con lo que hay ahora en disco. */
  retryPreview(): Promise<void>
  confirmSave(): Promise<void>
  finishSave(outcome: SaveOutcome): void

  /**
   * Proyecto cuyo último guardado tenía avisos (p. ej. «se aplica al reiniciar»): se ofrece reiniciar
   * sus agentes vivos. null = nada que ofrecer.
   */
  restartOfferFor: string | null
  closeRestartOffer(): void
}

export const useSettingsStore = create<SettingsState>((set, get) => {
  async function runPreview(): Promise<void> {
    const req = get().save
    if (!req) return
    set({ save: { ...req, phase: 'previewing', preview: null, error: null } })
    try {
      const preview = await getApi().config.preview(req.projectPath, req.edit)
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
    open: (projectPath, section = null) => set({ openFor: projectPath, section }),
    close: () => set({ openFor: null, section: null }),

    overview: null,
    overviewFor: null,
    overviewError: null,
    loadOverview: async (projectPath) => {
      if (get().overviewFor !== projectPath) set({ overview: null, overviewFor: projectPath, overviewError: null })
      try {
        const overview = await getApi().config.overview(projectPath)
        if (get().overviewFor !== projectPath) return
        set({ overview, overviewError: null })
      } catch (err) {
        if (get().overviewFor !== projectPath) return
        set({ overviewError: errorMessage(err) })
      }
    },

    changeTick: 0,
    notifyChanged: (event) => {
      const { openFor, overviewFor } = get()
      if (event.projectPath !== openFor && event.projectPath !== overviewFor) return
      set((s) => ({ changeTick: s.changeTick + 1 }))
      if (event.projectPath === overviewFor) void get().loadOverview(event.projectPath)
    },

    save: null,
    requestSave: (projectPath, edit, options) => {
      get().save?.resolve('cancelled')
      return new Promise<SaveOutcome>((resolve) => {
        set({
          save: { ...options, projectPath, edit, phase: 'previewing', preview: null, error: null, resolve }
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
        const overview = await getApi().config.apply(req.projectPath, req.edit, req.preview.baseHashes)
        if (get().overviewFor === req.projectPath) set({ overview, overviewError: null })
        set({ save: null, restartOfferFor: req.preview.warnings.length > 0 ? req.projectPath : null })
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
