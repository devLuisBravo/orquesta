// Proveedores de IA (la CLI real que corre en el PTY de cada agente) y lo que la interfaz puede esperar de cada uno.
// Sin Node ni DOM. Lo que main sabe hacer con cada CLI vive en su adaptador (`src/main/providers/`).
// Añadir un proveedor = una línea en `PROVIDERS`, su entrada en `PROVIDER_INFO` y su adaptador.

/** Proveedores conocidos por esta versión. Un registro sin `provider` es de Claude (ver `agentProvider`). */
export const PROVIDERS = ['claude'] as const
export type ProviderId = (typeof PROVIDERS)[number]

export const DEFAULT_PROVIDER: ProviderId = 'claude'

// ── Catálogos de Claude Code (los reexporta `types.ts` con los mismos nombres) ──

export const MODEL_ALIASES = ['sonnet', 'opus', 'haiku', 'fable'] as const
export type ModelAlias = (typeof MODEL_ALIASES)[number]

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]

/** Modos de `--permission-mode` que ofrece la app. `bypassPermissions` no se ofrece a propósito. */
export const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const
export type PermissionMode = (typeof PERMISSION_MODES)[number]

/** Lo que tiene la CLI de un proveedor. La interfaz enseña solo lo que tiene. */
export interface ProviderCapabilities {
  /** Avisa de su estado con hooks hacia el servidor de Orquesta. */
  hooks: boolean
  /** Un permiso se puede retener y responder desde Orquesta (hook `PermissionRequest` o similar). */
  heldPermissions: boolean
  /** Status line con modelo, contexto, coste… */
  statusLine: boolean
  /** Límites de uso por ventanas (5 h y 7 d en Claude). */
  rateLimits: boolean
  /** Se le puede fijar el id de sesión al lanzar (Orquesta usa el id del agente). */
  fixedSessionId: boolean
  /** Se puede reanudar una conversación guardada. */
  resume: boolean
  /** Crea su propio worktree al lanzarse. */
  worktree: boolean
  /** Se pueden seguir sus subagentes. */
  subagentsView: boolean
  /** Dictado por voz configurable desde Orquesta. */
  voice: boolean
  /** Cómo recibe las instrucciones extra (orquestador y resumen): por archivo o como texto en la línea de comandos. */
  appendInstructions: 'file' | 'text'
}

export interface ProviderInfo {
  id: ProviderId
  /** Nombre de la herramienta para la interfaz. */
  name: string
  /** Nombre del ejecutable de su CLI (sin extensión). */
  cli: string
  capabilities: ProviderCapabilities
  /** Alias de modelo que ofrece la interfaz (además, se admite un id completo). */
  models: readonly string[]
  efforts: readonly string[]
  permissionModes: readonly string[]
}

export const PROVIDER_INFO: Readonly<Record<ProviderId, ProviderInfo>> = {
  claude: {
    id: 'claude',
    name: 'Claude Code',
    cli: 'claude',
    capabilities: {
      hooks: true,
      heldPermissions: true,
      statusLine: true,
      rateLimits: true,
      fixedSessionId: true,
      resume: true,
      worktree: true,
      subagentsView: true,
      voice: true,
      appendInstructions: 'file'
    },
    models: MODEL_ALIASES,
    efforts: EFFORT_LEVELS,
    permissionModes: PERMISSION_MODES
  }
}

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value)
}

/** Proveedor de un agente (o de una petición): sin el campo, Claude (registros anteriores a los proveedores). */
export function agentProvider(record: { provider?: ProviderId | null }): ProviderId {
  return record.provider ?? DEFAULT_PROVIDER
}

/**
 * Un proveedor según el anfitrión (`HostInfo.providers` y `welcome.providers`). El `id` es texto: un anfitrión más
 * nuevo puede anunciar proveedores que este visor no conoce.
 */
export interface AnnouncedProvider {
  id: string
  /** Salida de `--version` de su CLI; null si no está instalada o no se supo. */
  version: string | null
}

/**
 * ¿Se le puede pedir a ese anfitrión un agente de este proveedor? Un anfitrión antiguo no manda `providers` e ignora
 * `LaunchRequest.provider`: lanzaría Claude. Por eso, sin la lista solo vale Claude, y con ella, lo que anuncie.
 * Que la CLI esté instalada lo comprueba el anfitrión al lanzar (con su propio mensaje).
 */
export function hostAcceptsProvider(announced: readonly AnnouncedProvider[] | null | undefined, provider: ProviderId): boolean {
  if (provider === DEFAULT_PROVIDER) return true
  return !!announced && announced.some((p) => p.id === provider)
}
