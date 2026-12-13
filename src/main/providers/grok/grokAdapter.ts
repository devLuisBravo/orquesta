// Adaptador de Grok Build (CLI `grok`). Esqueleto del contrato: el adaptador completo llega en el paso siguiente.

import { PROVIDER_INFO } from '@shared/providers'
import type { ProviderAdapter } from '../types'

const NOT_READY = 'Grok aún no está disponible en esta versión de Orquesta.'

export function createGrokAdapter(): ProviderAdapter {
  return {
    id: 'grok',
    info: PROVIDER_INFO.grok,
    detect: () => Promise.resolve({ path: null, version: null }),
    accountEnv: (base) => ({ ...base }),
    prepareSession: () => Promise.reject(new Error(NOT_READY)),
    buildLaunch: () => {
      throw new Error(NOT_READY)
    },
    buildResume: () => {
      throw new Error(NOT_READY)
    },
    authStatus: () => Promise.resolve({ loggedIn: null }),
    loginCommand: () => {
      throw new Error(NOT_READY)
    },
    logoutCommand: () => Promise.reject(new Error(NOT_READY))
  }
}
