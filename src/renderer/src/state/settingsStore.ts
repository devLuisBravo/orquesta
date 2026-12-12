// Estado de los ajustes de Claude Code (Fase 4), por nivel: repo, space o máquina (`@shared/cascade`). ui-panes solo
// lee `openFor`. Cada nivel es de una máquina: sus archivos se leen y escriben en el anfitrión de esa máquina.
import { create } from 'zustand'
import type { CascadeSection, CascadeView, ConfigLevel, InheritingLevel, UpperLevel } from '@shared/cascade'
import type { ConfigChangedEvent, ConfigEdit, ConfigOverview, ConfigPreview } from '@shared/config'
import { errorMessage, machineApi } from '@renderer/lib/api'
import type { ProjectRef } from '@renderer/lib/machines'
import {
  changeTouches,
  eventLevel,
  levelConfigApi,
  sameLevelOn,
  targetKey,
  type SettingsTarget
} from '@renderer/lib/settings/levels'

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
  /** Máquina del nivel (la de la vista de ajustes abierta). */
  machineId: string
  level: ConfigLevel
  /** Su anfitrión tiene ajustes por nivel (canal `config:level-*`). */
  levels: boolean
  edit: ConfigEdit
  phase: 'previewing' | 'ready' | 'applying' | 'failed'
  preview: ConfigPreview | null
  /** Error de la vista previa o de la escritura (p. ej. conflicto). */
  error: string | null
  resolve(outcome: SaveOutcome): void
}

/** Algo leído de un nivel: el valor (null mientras carga) o el error. */
export interface LevelEntry<T> {
  machineId: string
  level: ConfigLevel
  levels: boolean
  value: T | null
  error: string | null
}

/** Un nivel de una máquina (lo justo para pedirle algo a su anfitrión). */
export interface LevelRef {
  machineId: string
  level: ConfigLevel
  levels: boolean
}

export interface SettingsState {
  /** Nivel cuyos ajustes se ven en el centro; null = el centro muestra las terminales. */
  openFor: SettingsTarget | null
  /** Sección abierta (`SettingsSection` de `lib/settings/sections`). */
  section: string | null
  /** Abre los ajustes de un nivel (los de un repo: `repoTarget`). */
  open(target: SettingsTarget, section?: string | null): void
  close(): void

  /** Resumen de los archivos de cada nivel pedido, por `targetKey`. */
  overviews: Record<string, LevelEntry<ConfigOverview>>
  loadOverview(ref: LevelRef): Promise<void>
  /** Lo heredado en cada nivel pedido (solo con ajustes por nivel), por `targetKey`. */
  cascades: Record<string, LevelEntry<CascadeView>>
  loadCascade(ref: LevelRef): Promise<void>
  /** «No usar aquí» (`off`) o volver a usar un elemento heredado, en el nivel de la vista abierta. */
  setOptOut(level: InheritingLevel, section: CascadeSection, name: string, off: boolean): Promise<void>
  /** Aprueba un servidor MCP propio de la máquina o de un space con la huella vista. */
  approveMcp(level: UpperLevel, name: string, fingerprint: string): Promise<void>
  /** Error de la última acción sobre lo heredado (se ve en la cabecera); null = ninguno. */
  actionError: string | null
  clearActionError(): void

  /** Sube cada vez que main avisa de que cambió un archivo del nivel abierto. */
  changeTick: number
  /**
   * Cambio de archivos de configuración en esa máquina: recarga los resúmenes de ese nivel y lo heredado de los de
   * debajo; si es el nivel abierto, sube `changeTick` (los editores vuelven a leer).
   */
  notifyChanged(event: ConfigChangedEvent, machineId: string, windows: boolean): void

  /** Guardado en curso (vista previa → confirmar → escribir). */
  save: SaveRequest | null
  /**
   * Abre la vista previa del cambio; se resuelve cuando el diálogo se cierra. Los guardados salen de la vista de
   * ajustes abierta: el nivel es de su máquina.
   */
  requestSave(level: ConfigLevel, edit: ConfigEdit, options: SaveOptions): Promise<SaveOutcome>
  /** Vuelve a pedir la vista previa con lo que hay ahora en disco. */
  retryPreview(): Promise<void>
  confirmSave(): Promise<void>
  finishSave(outcome: SaveOutcome): void

  /**
   * Nivel (un repo o un space) cuyo último guardado tenía avisos (p. ej. «se aplica al reiniciar»): se ofrece reiniciar
   * sus agentes vivos. null = nada que ofrecer.
   */
  restartOfferFor: { machineId: string; level: ConfigLevel } | null
  closeRestartOffer(): void
}

/** El resumen o lo heredado de un nivel ya pedido (null mientras no llega). */
export function levelEntry<T>(entries: Record<string, LevelEntry<T>>, machineId: string, level: ConfigLevel): LevelEntry<T> | null {
  return entries[targetKey(machineId, level)] ?? null
}

function refOf(entry: LevelRef): LevelRef {
  return { machineId: entry.machineId, level: entry.level, levels: entry.levels }
}

export const useSettingsStore = create<SettingsState>((set, get) => {
  /** Guarda un valor o un error de un nivel, si nadie lo ha vuelto a pedir con otra forma entretanto. */
  function store<K extends 'overviews' | 'cascades'>(
    field: K,
    ref: LevelRef,
    patch: { value?: SettingsState[K][string]['value']; error: string | null }
  ): void {
    const key = targetKey(ref.machineId, ref.level)
    set((s) => {
      const prev = s[field][key]
      const value = 'value' in patch ? patch.value : (prev?.value ?? null)
      return { [field]: { ...s[field], [key]: { ...refOf(ref), value, error: patch.error } } } as Pick<SettingsState, K>
    })
  }

  async function runPreview(): Promise<void> {
    const req = get().save
    if (!req) return
    set({ save: { ...req, phase: 'previewing', preview: null, error: null } })
    try {
      const preview = await levelConfigApi(machineApi(req.machineId), req.level, req.levels).preview(req.edit)
      if (get().save?.edit !== req.edit) return
      set({ save: { ...req, phase: 'ready', preview, error: null } })
    } catch (err) {
      if (get().save?.edit !== req.edit) return
      set({ save: { ...req, phase: 'failed', preview: null, error: errorMessage(err) } })
    }
  }

  /** La vista abierta, para las acciones sobre lo heredado (son de su máquina). */
  function openRef(): LevelRef | null {
    const target = get().openFor
    return target ? { machineId: target.machineId, level: target.level, levels: target.levels } : null
  }

  return {
    openFor: null,
    section: null,
    open: (target, section = null) => set({ openFor: target, section, actionError: null }),
    close: () => set({ openFor: null, section: null, actionError: null }),

    overviews: {},
    loadOverview: async (ref) => {
      try {
        const overview = await levelConfigApi(machineApi(ref.machineId), ref.level, ref.levels).overview()
        store('overviews', ref, { value: overview, error: null })
      } catch (err) {
        store('overviews', ref, { error: errorMessage(err) })
      }
    },

    cascades: {},
    loadCascade: async (ref) => {
      if (!ref.levels) return
      try {
        const view = await machineApi(ref.machineId).cascade.view(ref.level)
        store('cascades', ref, { value: view, error: null })
      } catch (err) {
        store('cascades', ref, { error: errorMessage(err) })
      }
    },
    setOptOut: async (level, section, name, off) => {
      const ref = openRef()
      if (!ref) return
      try {
        const view = await machineApi(ref.machineId).cascade.setOptOut(level, section, name, off)
        store('cascades', { ...ref, level }, { value: view, error: null })
        set({ actionError: null })
      } catch (err) {
        set({ actionError: errorMessage(err) })
      }
    },
    approveMcp: async (level, name, fingerprint) => {
      const ref = openRef()
      if (!ref) return
      try {
        const view = await machineApi(ref.machineId).cascade.approveMcp(level, name, fingerprint)
        store('cascades', { ...ref, level }, { value: view, error: null })
        set({ actionError: null })
      } catch (err) {
        set({ actionError: errorMessage(err) })
      }
    },
    actionError: null,
    clearActionError: () => set({ actionError: null }),

    changeTick: 0,
    notifyChanged: (event, machineId, windows) => {
      const { openFor, overviews, cascades } = get()
      const changed = eventLevel(event)
      for (const entry of Object.values(overviews)) {
        if (entry.machineId === machineId && sameLevelOn(entry.level, changed, windows)) void get().loadOverview(refOf(entry))
      }
      for (const entry of Object.values(cascades)) {
        if (entry.machineId !== machineId) continue
        const touches = changeTouches(event, entry.level, windows)
        if (touches.own || touches.upper) void get().loadCascade(refOf(entry))
      }
      if (openFor && openFor.machineId === machineId && changeTouches(event, openFor.level, windows).own) {
        set((s) => ({ changeTick: s.changeTick + 1 }))
      }
    },

    save: null,
    requestSave: (level, edit, options) => {
      get().save?.resolve('cancelled')
      return new Promise<SaveOutcome>((resolve) => {
        const target = get().openFor
        if (!target) {
          resolve('cancelled')
          return
        }
        const { machineId, levels } = target
        set({
          save: { ...options, machineId, level, levels, edit, phase: 'previewing', preview: null, error: null, resolve }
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
        const ref: LevelRef = { machineId: req.machineId, level: req.level, levels: req.levels }
        const overview = await levelConfigApi(machineApi(req.machineId), req.level, req.levels).apply(
          req.edit,
          req.preview.baseHashes
        )
        store('overviews', ref, { value: overview, error: null })
        // Lo propio cambia lo heredado que sustituye (mismo nombre) y la aprobación de los MCP: se vuelve a pedir.
        if (req.levels) void get().loadCascade(ref)
        // Tras guardar en la máquina no se ofrece reiniciar todos sus agentes: basta con el aviso de la vista previa.
        const offer = req.preview.warnings.length > 0 && req.level.kind !== 'machine'
        set({ save: null, restartOfferFor: offer ? { machineId: req.machineId, level: req.level } : null })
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
