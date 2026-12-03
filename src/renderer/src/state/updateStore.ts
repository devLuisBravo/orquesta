import { create } from 'zustand'
import type { UpdateCheckResult, UpdateOpenKind } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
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
  check(): Promise<void>
  open(kind: UpdateOpenKind): Promise<void>
  dismiss(version: string): void
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  result: null,
  checking: false,
  dismissedVersion: readDismissed(),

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
          checkedAt: new Date().toISOString()
        }
      })
    } finally {
      set({ checking: false })
    }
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
  return getApi().updates.onAvailable((result) => useUpdateStore.setState({ result }))
}
