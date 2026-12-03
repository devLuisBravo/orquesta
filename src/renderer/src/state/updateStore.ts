import { create } from 'zustand'
import type { UpdateCheckResult, UpdateOpenKind } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import {
  canInstallUpdate,
  INSTALL_IDLE,
  installConfirmMessage,
  installReducer,
  isInstalling,
  type InstallEvent,
  type InstallState
} from '@renderer/lib/updateInstall'
import { useStore } from './store'

/** Versión cuyo aviso se cerró con la ×: no vuelve a salir hasta que haya otra más nueva. */
const DISMISSED_KEY = 'orquesta.update.dismissed'

function readDismissed(): string | null {
  try {
    return globalThis.localStorage?.getItem(DISMISSED_KEY) ?? null
  } catch {
    return null
  }
}

interface UpdateState {
  /** Última comprobación (automática o manual). */
  result: UpdateCheckResult | null
  checking: boolean
  dismissedVersion: string | null
  /** «Actualizar ahora»: en reposo, en marcha o con error. */
  install: InstallState
  check(): Promise<void>
  /** Pide confirmación y actualiza (descarga, cierra, descomprime y vuelve a abrir). */
  startInstall(): Promise<void>
  applyInstall(event: InstallEvent): void
  open(kind: UpdateOpenKind): Promise<void>
  dismiss(version: string): void
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  result: null,
  checking: false,
  dismissedVersion: readDismissed(),
  install: INSTALL_IDLE,

  async check() {
    if (get().checking) return
    set({ checking: true })
    try {
      set({ result: await getApi().updates.check() })
    } catch (err) {
      set({
        result: {
          current: get().result?.current ?? '',
          source: get().result?.source ?? null,
          update: null,
          error: errorMessage(err),
          checkedAt: new Date().toISOString(),
          canInstall: false
        }
      })
    } finally {
      set({ checking: false })
    }
  },

  async startInstall() {
    const { result, install } = get()
    if (!canInstallUpdate(result) || !result?.update || isInstalling(install)) return
    const ok = await useStore.getState().askConfirm({
      title: 'Actualizar Orquesta',
      message: installConfirmMessage(result.update.version),
      confirmLabel: 'Actualizar ahora'
    })
    if (!ok) return
    get().applyInstall({ type: 'start' })
    try {
      await getApi().updates.install()
    } catch (err) {
      get().applyInstall({ type: 'failed', message: errorMessage(err) })
    }
  },

  applyInstall(event) {
    set((state) => ({ install: installReducer(state.install, event) }))
  },

  async open(kind) {
    try {
      await getApi().updates.open(kind)
    } catch (err) {
      useStore.getState().setNotice(errorMessage(err))
    }
  },

  dismiss(version) {
    try {
      localStorage.setItem(DISMISSED_KEY, version)
    } catch {
      // Sin localStorage solo se oculta durante esta sesión.
    }
    set({ dismissedVersion: version })
  }
}))

/** Aviso de main cuando la comprobación automática encuentra una versión nueva. */
export function connectUpdates(): () => void {
  const api = getApi()
  const offAvailable = api.updates.onAvailable((result) => useUpdateStore.setState({ result }))
  const offProgress = api.updates.onProgress((progress) =>
    useUpdateStore.getState().applyInstall({ type: 'progress', progress })
  )
  return () => {
    offAvailable()
    offProgress()
  }
}
