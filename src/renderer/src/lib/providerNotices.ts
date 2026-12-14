// Avisos de arriba (con spaces ya creados) sobre las IAs que usas: falta su CLI o ninguna de sus cuentas tiene sesión.
// Funciones puras: sin DOM ni store.
import { DEFAULT_PROVIDER, PROVIDERS, type ProviderId } from '@shared/providers'
import type { AccountInfo, AccountsState, HostInfo } from '@shared/types'
import { globalAccount, hasSession } from './account'
import { providerCliFound } from './providers'

export type ProviderNotice =
  /** Su CLI no está en este equipo. */
  | { provider: ProviderId; kind: 'missing' }
  /** Ninguna de sus cuentas tiene sesión: `account` es en la que iniciarla. */
  | { provider: ProviderId; kind: 'signed-out'; account: AccountInfo; several: boolean }
  /** La cuenta global es suya y no tiene sesión, pero otra suya sí. */
  | { provider: ProviderId; kind: 'global-signed-out'; account: AccountInfo }

/**
 * ¿Usas esa IA? Si tiene alguna cuenta con sesión, con agentes o añadida por ti (la principal de Claude existe
 * siempre: sola, sin sesión ni agentes, no cuenta).
 */
export function usesProvider(accounts: AccountsState, provider: ProviderId): boolean {
  return accounts.accounts.some((a) => a.provider === provider && (hasSession(a) || a.agents > 0 || !a.primary))
}

/**
 * Los avisos, uno como mucho por IA y en el orden de `PROVIDERS`, solo de las que usas. Si aún no usas ninguna, se
 * avisa de Claude (como antes de los proveedores). Sin la información del anfitrión o sin las cuentas, nada.
 */
export function providerNotices(info: HostInfo | null, accounts: AccountsState | null): ProviderNotice[] {
  if (!info || !accounts) return []
  const used = PROVIDERS.filter((p) => usesProvider(accounts, p))
  const watched = used.length > 0 ? used : [DEFAULT_PROVIDER]
  const global = globalAccount(accounts)
  const notices: ProviderNotice[] = []
  for (const provider of watched) {
    const cli = providerCliFound(info, provider)
    if (cli === false) {
      notices.push({ provider, kind: 'missing' })
      continue
    }
    if (cli === null) continue
    const own = accounts.accounts.filter((a) => a.provider === provider)
    if (own.some(hasSession)) {
      if (global?.provider === provider && global.auth?.loggedIn === false) {
        notices.push({ provider, kind: 'global-signed-out', account: global })
      }
      continue
    }
    const out = own.filter((a) => a.auth?.loggedIn === false)
    const account = out.find((a) => a.id === global?.id) ?? out.find((a) => a.primary) ?? out[0]
    if (account) notices.push({ provider, kind: 'signed-out', account, several: own.length > 1 })
  }
  return notices
}
