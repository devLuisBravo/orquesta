import type { OrquestaApi } from '@shared/ipc'

declare global {
  interface Window {
    /** API expuesta por el preload con contextBridge. */
    orquesta: OrquestaApi
  }
}

export {}
