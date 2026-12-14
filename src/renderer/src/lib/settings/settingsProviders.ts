// Qué IAs tienen pestaña en los ajustes de una máquina: las que tienes allí (su CLI está o usas alguna de sus cuentas).
// Puro: sin DOM ni store.
import { hasProviderSettings } from '@shared/cascade'
import { DEFAULT_PROVIDER, PROVIDERS, type ProviderId } from '@shared/providers'
import type { AccountsState, HostInfo, MachineInfo } from '@shared/types'
import { usesProvider } from '../providerNotices'
import { providerCliFound } from '../providers'

/**
 * Las IAs que tienes en una máquina, en el orden de `PROVIDERS`: su CLI está instalada o usas alguna de sus cuentas
 * (con sesión, con agentes o añadida por ti). Si no se sabe de ninguna, Claude (como antes de los proveedores).
 */
export function settingsProviders(info: HostInfo | null | undefined, accounts: AccountsState | null | undefined): ProviderId[] {
  const had = PROVIDERS.filter(
    (p) => providerCliFound(info, p) === true || (accounts ? usesProvider(accounts, p) : false)
  )
  return had.length > 0 ? had : [DEFAULT_PROVIDER]
}

/** ¿El anfitrión de esa máquina tiene ajustes por IA (`CAP_PROVIDER_SETTINGS`)? */
export function machineProviderSettings(
  machines: readonly Pick<MachineInfo, 'machineId' | 'hostCaps'>[],
  machineId: string
): boolean {
  return hasProviderSettings(machines.find((m) => m.machineId === machineId)?.hostCaps)
}
