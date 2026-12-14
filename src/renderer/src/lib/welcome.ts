// Bienvenida: el estado de cada IA, cuándo se puede «Empezar» y qué falta. Funciones puras.
import { PROVIDERS, type ProviderId } from '@shared/providers'
import type { AccountInfo, AccountsState, HostInfo } from '@shared/types'
import { globalAccount, hasSession, isLoggingIn, planLabel } from './account'
import { providerCliFound } from './providers'

/**
 * Estado de una IA en este equipo: aún se mira, sin instalar, instalada sin sesión, sin poder comprobar la sesión,
 * iniciando sesión o lista (con una cuenta con sesión).
 */
export type AiSetupState = 'checking' | 'missing' | 'signed-out' | 'unknown' | 'logging-in' | 'ready'

export interface WelcomeAi {
  provider: ProviderId
  state: AiSetupState
  /**
   * La cuenta de la fila: la que tiene sesión (`ready`), la que la está iniciando (`logging-in`) o en la que
   * iniciarla (`signed-out`, `unknown`); null si la IA aún no tiene cuentas (Grok antes de añadir una) o no está.
   */
  account: AccountInfo | null
}

/** De las cuentas, la que se enseña: la global si está entre ellas; si no, la principal; si no, la primera. */
function preferred(list: readonly AccountInfo[], global: AccountInfo | null): AccountInfo | null {
  return list.find((a) => a.id === global?.id) ?? list.find((a) => a.primary) ?? list[0] ?? null
}

/** El estado de una IA según su CLI en el anfitrión y sus cuentas. */
export function welcomeAi(provider: ProviderId, info: HostInfo | null, accounts: AccountsState | null): WelcomeAi {
  const cli = providerCliFound(info, provider)
  if (cli === false) return { provider, state: 'missing', account: null }
  if (cli === null || accounts === null) return { provider, state: 'checking', account: null }
  const own = accounts.accounts.filter((a) => a.provider === provider)
  const global = globalAccount(accounts)
  const ready = own.filter(hasSession)
  if (ready.length > 0) return { provider, state: 'ready', account: preferred(ready, global) }
  const logging = own.find(isLoggingIn)
  if (logging) return { provider, state: 'logging-in', account: logging }
  if (own.some((a) => a.auth === null)) return { provider, state: 'checking', account: preferred(own, global) }
  if (own.length === 0) return { provider, state: 'signed-out', account: null }
  const out = own.filter((a) => a.auth?.loggedIn === false)
  if (out.length > 0) return { provider, state: 'signed-out', account: preferred(out, global) }
  return { provider, state: 'unknown', account: preferred(own, global) }
}

/** Una fila por cada proveedor que conoce esta versión, en el orden de `PROVIDERS`. */
export function welcomeAis(info: HostInfo | null, accounts: AccountsState | null): WelcomeAi[] {
  return PROVIDERS.map((provider) => welcomeAi(provider, info, accounts))
}

/** Hay al menos una IA lista: la que sea. */
export function anyAiReady(ais: readonly WelcomeAi[]): boolean {
  return ais.some((ai) => ai.state === 'ready')
}

/** La línea de estado de una fila: «No instalado», «Sesión iniciada · luis@ejemplo.com · plan Max»… */
export function welcomeAiText(ai: WelcomeAi): string {
  switch (ai.state) {
    case 'checking':
      return 'Comprobando…'
    case 'missing':
      return 'No instalado'
    case 'signed-out':
      return 'Instalado · sin sesión'
    case 'unknown':
      return 'Instalado · no se pudo comprobar la sesión'
    case 'logging-in':
      return 'Iniciando sesión…'
    case 'ready': {
      const auth = ai.account?.auth
      const plan = planLabel(auth?.plan ?? null)
      return ['Sesión iniciada', auth?.email ?? auth?.orgName ?? null, plan ? `plan ${plan}` : null]
        .filter(Boolean)
        .join(' · ')
    }
  }
}

export interface WelcomeProgress {
  /** Al menos una IA instalada y con la sesión iniciada en este equipo. */
  aiReady: boolean
  /** La máquina de cada space (de todas las máquinas conectadas). */
  spaceMachines: readonly string[]
  localMachineId: string
}

export interface WelcomeStart {
  canStart: boolean
  /** Lo que falta, en una línea; null si nada. */
  missing: string | null
}

/**
 * «Empezar» pide una IA con sesión en este equipo (cualquiera) y un space. Un space de otra máquina conectada basta:
 * sus agentes corren allí, con las IAs de allí (así se puede usar Orquesta solo para manejar otro PC).
 */
export function welcomeStart(progress: WelcomeProgress): WelcomeStart {
  const hasSpace = progress.spaceMachines.length > 0
  const remoteSpace = progress.spaceMachines.some((machineId) => machineId !== progress.localMachineId)
  const needAi = !progress.aiReady && !remoteSpace
  if (hasSpace && !needAi) return { canStart: true, missing: null }
  if (!hasSpace && needAi) return { canStart: false, missing: 'Faltan una IA con sesión y tu primer space' }
  return { canStart: false, missing: needAi ? 'Falta una IA con sesión' : 'Falta tu primer space' }
}
