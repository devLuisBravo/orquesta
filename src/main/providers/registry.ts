// Registro de adaptadores: uno por proveedor de `PROVIDERS`. El anfitrión crea el suyo con su sistema (`HostSystem`,
// que los tests sustituyen); el registro por defecto usa el sistema real.

import { PROVIDERS } from '@shared/providers'
import type { ProviderId } from '@shared/providers'
import type { HostInfo } from '@shared/types'
import { createClaudeAdapter } from './claude/claudeAdapter'
import { createGrokAdapter } from './grok/grokAdapter'
import type { ProviderAdapter } from './types'

export interface ProviderRegistry {
  /** El adaptador de ese proveedor. Lanza si no hay (no debería: el tipo solo admite los de `PROVIDERS`). */
  get(id: ProviderId): ProviderAdapter
  /** Todos, en el orden de `PROVIDERS`. */
  list(): ProviderAdapter[]
}

/** Un registro con estos adaptadores. Debe haber uno por cada proveedor de `PROVIDERS`. */
export function createProviderRegistry(adapters: readonly ProviderAdapter[]): ProviderRegistry {
  const byId = new Map<ProviderId, ProviderAdapter>()
  for (const adapter of adapters) {
    if (byId.has(adapter.id)) throw new Error(`Adaptador duplicado: ${adapter.id}`)
    byId.set(adapter.id, adapter)
  }
  const missing = PROVIDERS.filter((id) => !byId.has(id))
  if (missing.length > 0) throw new Error(`Faltan adaptadores: ${missing.join(', ')}`)
  const ordered = PROVIDERS.map((id) => byId.get(id) as ProviderAdapter)
  return {
    get(id) {
      const adapter = byId.get(id)
      if (!adapter) throw new Error(`Proveedor desconocido: ${String(id)}`)
      return adapter
    },
    list: () => [...ordered]
  }
}

/** Los adaptadores con el sistema real. Un proveedor nuevo añade aquí el suyo. */
export function defaultProviderAdapters(): ProviderAdapter[] {
  return [createClaudeAdapter(), createGrokAdapter()]
}

let defaultRegistry: ProviderRegistry | null = null

function registry(): ProviderRegistry {
  defaultRegistry ??= createProviderRegistry(defaultProviderAdapters())
  return defaultRegistry
}

export function getProviderAdapter(id: ProviderId): ProviderAdapter {
  return registry().get(id)
}

export function listProviderAdapters(): ProviderAdapter[] {
  return registry().list()
}

/** El registro por defecto (para inyectarlo donde se espera un `ProviderRegistry`). */
export function defaultProviderRegistry(): ProviderRegistry {
  return registry()
}

/**
 * Ruta de la CLI de un proveedor según lo que detectó el anfitrión. Sin `providers` (un `HostInfo` hecho a mano o
 * anterior a los proveedores), la de Claude sale de `claudePath`.
 */
export function cliPathOf(info: Pick<HostInfo, 'claudePath' | 'providers'>, id: ProviderId): string | null {
  const found = info.providers?.find((p) => p.id === id)
  if (found) return found.path
  return id === 'claude' ? info.claudePath : null
}

/** Versión de la CLI de un proveedor según el anfitrión (como `cliPathOf`). */
export function cliVersionOf(info: Pick<HostInfo, 'claudeVersion' | 'providers'>, id: ProviderId): string | null {
  const found = info.providers?.find((p) => p.id === id)
  if (found) return found.version
  return id === 'claude' ? info.claudeVersion : null
}
