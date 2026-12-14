// Lo que la interfaz enseña de cada proveedor de IA (Claude, Grok): nombre, qué se puede añadir en una máquina, qué
// se oculta según sus capacidades y los catálogos del diálogo de nuevo agente. Puro: sin DOM ni store.
import {
  DEFAULT_PROVIDER,
  hostAcceptsProvider,
  PROVIDER_INFO,
  PROVIDERS,
  recordProvider,
  unknownProviderMessage,
  type AgentEffort,
  type AgentPermissionMode,
  type ProviderCapabilities,
  type ProviderId,
  type ProviderModelsResult,
  type StoredProviderId
} from '@shared/providers'
import { hostCanInstall } from '@shared/protocol'
import { PROVIDER_INSTALL_TASKS, type HostInfo, type SetupTask } from '@shared/types'
import { installCommand } from './format'

/** Nombre del proveedor para la interfaz («Claude Code», «Grok»). */
export function providerName(provider: ProviderId): string {
  return PROVIDER_INFO[provider].name
}

type BooleanCapability = {
  [K in keyof ProviderCapabilities]: ProviderCapabilities[K] extends boolean ? K : never
}[keyof ProviderCapabilities]

/** ¿Tiene el proveedor esa capacidad? Uno desconocido (null) no tiene ninguna. */
export function hasCapability(provider: ProviderId | null, capability: BooleanCapability): boolean {
  return provider !== null && PROVIDER_INFO[provider].capabilities[capability]
}

// ── Agentes ──────────────────────────────────────────────────────────────────────────────────────

/** Lo que se enseña de un agente según su proveedor (desconocido: nada de lo suyo). */
export interface AgentFeatures {
  /** Barras de 5 h y 7 d y su parte del límite. */
  limits: boolean
  /** Botón de dictado. */
  voice: boolean
  /** «Te necesita» se responde desde Orquesta (Aceptar/Rechazar); si no, en su terminal. */
  answerHere: boolean
  /** Su terminal captura el ratón: aviso «Selecciona con Mayús». */
  mouseHint: boolean
}

export function agentFeatures(provider: ProviderId | null): AgentFeatures {
  return {
    limits: hasCapability(provider, 'rateLimits'),
    voice: hasCapability(provider, 'voice'),
    answerHere: hasCapability(provider, 'heldPermissions'),
    mouseHint: hasCapability(provider, 'mouseCapture')
  }
}

/** Proveedor de un registro: sin el campo, Claude; null si esta versión no lo conoce. */
export function agentProviderOf(record: { provider?: StoredProviderId | null }): ProviderId | null {
  return recordProvider(record)
}

/** Por qué no se puede lanzar ni reanudar un agente (proveedor desconocido); null si se puede. */
export function agentBlockedReason(record: { provider?: StoredProviderId | null }): string | null {
  return recordProvider(record) === null ? unknownProviderMessage(String(record.provider)) : null
}

// ── Cuentas ──────────────────────────────────────────────────────────────────────────────────────

/**
 * ¿Está la CLI de ese proveedor en la máquina? null = aún no se sabe (o, en otro que Claude, un anfitrión que no
 * manda `providers`).
 */
export function providerCliFound(info: HostInfo | null | undefined, provider: ProviderId): boolean | null {
  if (!info) return null
  if (provider === DEFAULT_PROVIDER) return info.claudePath !== null
  const entry = info.providers?.find((p) => p.id === provider)
  return entry ? entry.path !== null : null
}

/** Una IA que se puede elegir al añadir una cuenta en una máquina. */
export interface AddableProvider {
  id: ProviderId
  name: string
  /** Su CLI está en esa máquina (null = aún no se sabe). */
  installed: boolean | null
  /** Por qué no se puede elegir en esa máquina (su anfitrión es antiguo); null si se puede. */
  unavailable: string | null
}

/** Primera versión de Orquesta cuyo anfitrión admite cuentas de cada proveedor (null: cualquiera). */
export const PROVIDER_MIN_HOST_VERSION: Readonly<Record<ProviderId, string | null>> = {
  claude: null,
  grok: '1.4'
}

/** La máquina donde se añade la cuenta, para explicar por qué una IA no está. */
export interface AddableHost {
  /** Nombre de la máquina («Torre»). */
  machineName: string
  /** Versión de Orquesta de su anfitrión; null o vacía si no se sabe. */
  hostVersion?: string | null
}

/** «Grok necesita Orquesta 1.4 o posterior en Torre (tiene 1.3.2). Actualízala desde su ventana.» */
export function hostTooOldText(provider: ProviderId, host: AddableHost): string {
  const min = PROVIDER_MIN_HOST_VERSION[provider] ?? ''
  const version = host.hostVersion?.trim().split(/\s+/)[0] ?? ''
  const has = version ? ` (tiene ${version})` : ''
  return `${providerName(provider)} necesita Orquesta ${min} o posterior en ${host.machineName}${has}. Actualízala desde su ventana.`
}

/**
 * Las IAs con las que se puede añadir una cuenta en una máquina: Claude siempre (cualquier anfitrión lo admite) y las
 * demás si su anfitrión las anuncia. Un anfitrión antiguo (sin la lista `providers`, ni `account:create-for`) no las
 * admite: con `host`, salen desactivadas con el motivo; sin él, no salen. `info` null: aún no se sabe (solo Claude).
 */
export function addableProviders(info: HostInfo | null | undefined, host?: AddableHost): AddableProvider[] {
  const out: AddableProvider[] = []
  for (const id of PROVIDERS) {
    const entry = { id, name: providerName(id), installed: providerCliFound(info, id) }
    if (hostAcceptsProvider(info?.providers, id)) out.push({ ...entry, unavailable: null })
    else if (info && !info.providers && host) out.push({ ...entry, unavailable: hostTooOldText(id, host) })
  }
  return out
}

/** «Grok no está instalado en esta máquina.» */
export function notInstalledText(provider: ProviderId): string {
  return `${providerName(provider)} no está instalado en esta máquina.`
}

/**
 * Comando oficial para instalar la CLI de un proveedor a mano, según el sistema. Grok: el de su guía
 * (`user-guide/01-getting-started.md`), con el instalador de PowerShell en Windows.
 */
const INSTALL_COMMANDS: Readonly<Record<ProviderId, (platform: string | null | undefined) => string>> = {
  claude: installCommand,
  grok: (platform) =>
    platform === 'win32' ? 'irm https://x.ai/cli/install.ps1 | iex' : 'curl -fsSL https://x.ai/cli/install.sh | bash'
}

export function providerInstallCommand(provider: ProviderId, platform: string | null | undefined): string {
  return INSTALL_COMMANDS[provider](platform)
}

/**
 * La tarea que instala su CLI desde Orquesta en una máquina (`install-claude`, `install-grok`), o null si su anfitrión
 * no la tiene (uno anterior a `CAP_INSTALL_GROK`): entonces se da el comando para copiar. `hostCaps` son las de la
 * máquina (`MachineInfo.hostCaps`).
 */
export function providerInstallTask(provider: ProviderId, hostCaps: readonly string[] | null | undefined): SetupTask | null {
  return hostCanInstall(provider, hostCaps) ? PROVIDER_INSTALL_TASKS[provider] : null
}

// ── Nuevo agente: catálogos por proveedor ────────────────────────────────────────────────────────

/** Valor del selector de modelo para «el de su CLI» y para escribir uno a mano. */
export const DEFAULT_MODEL_CHOICE = ''
export const CUSTOM_MODEL_CHOICE = '__custom__'

export interface ModelOption {
  value: string
  label: string
}

/** «El de Claude Code», «El de Grok»: lo que pasa si no se pide nada. */
export function cliDefaultLabel(provider: ProviderId): string {
  return `El de ${providerName(provider)}`
}

/**
 * Opciones del selector de modelo. Con lista fija (Claude): su CLI, los alias y «Otro». Con `dynamicModels` (Grok):
 * «Por defecto (<modelo>)», los que dé su CLI (`provider:models`) y «Otro».
 */
export function modelOptions(provider: ProviderId, models: ProviderModelsResult | null): ModelOption[] {
  const info = PROVIDER_INFO[provider]
  if (!info.capabilities.dynamicModels) {
    return [
      { value: DEFAULT_MODEL_CHOICE, label: cliDefaultLabel(provider) },
      ...info.models.map((alias) => ({ value: alias, label: alias })),
      { value: CUSTOM_MODEL_CHOICE, label: 'Otro (ID completo)…' }
    ]
  }
  const fallback = models?.defaultModel ?? models?.models.find((m) => m.isDefault)?.id ?? null
  return [
    { value: DEFAULT_MODEL_CHOICE, label: fallback ? `Por defecto (${fallback})` : 'Por defecto' },
    ...(models?.models ?? []).map((m) => ({ value: m.id, label: m.id })),
    { value: CUSTOM_MODEL_CHOICE, label: 'Otro (ID)…' }
  ]
}

/** Opción del selector para un modelo: el suyo si está en la lista; si no, «Otro». null o vacío: el por defecto. */
export function modelChoiceOf(options: readonly ModelOption[], model: string | null): string {
  if (!model) return DEFAULT_MODEL_CHOICE
  return options.some((o) => o.value === model && o.value !== CUSTOM_MODEL_CHOICE) ? model : CUSTOM_MODEL_CHOICE
}

export function effortOptions(provider: ProviderId): readonly AgentEffort[] {
  return PROVIDER_INFO[provider].efforts
}

export function permissionOptions(provider: ProviderId): readonly AgentPermissionMode[] {
  return PROVIDER_INFO[provider].permissionModes
}

/** Modelo, esfuerzo y permisos de partida de un agente nuevo. */
export interface LaunchChoices {
  model: string | null
  effort: AgentEffort | null
  permissionMode: AgentPermissionMode | null
}

/**
 * De partida: los «Nuevos agentes» si el proveedor los usa (`launchDefaults`); si no, ninguno (los de su CLI). Un
 * valor que el proveedor no admite se queda en ninguno.
 */
export function initialLaunchChoices(provider: ProviderId, prefs: LaunchChoices): LaunchChoices {
  if (!PROVIDER_INFO[provider].capabilities.launchDefaults) return { model: null, effort: null, permissionMode: null }
  const effort = prefs.effort && effortOptions(provider).includes(prefs.effort) ? prefs.effort : null
  const mode =
    prefs.permissionMode && permissionOptions(provider).includes(prefs.permissionMode) ? prefs.permissionMode : null
  return { model: prefs.model, effort, permissionMode: mode }
}

/** `provider` de la petición de lanzamiento: omitido en Claude (un anfitrión antiguo no lo conoce). */
export function launchProviderField(provider: ProviderId): { provider?: ProviderId } {
  return provider === DEFAULT_PROVIDER ? {} : { provider }
}

/**
 * Lo elegido en el diálogo tal cual (sin cascada): el modo orquestador y, si los hay, modelo, esfuerzo y permisos. Es lo
 * que se manda sin niveles y siempre con un proveedor sin `launchDefaults`.
 */
export function explicitLaunchFields(choices: LaunchChoices & { orchestrate: boolean }): {
  orchestrate: boolean
  model?: string
  effort?: AgentEffort
  permissionMode?: AgentPermissionMode
} {
  return {
    orchestrate: choices.orchestrate,
    ...(choices.model ? { model: choices.model } : {}),
    ...(choices.effort ? { effort: choices.effort } : {}),
    ...(choices.permissionMode ? { permissionMode: choices.permissionMode } : {})
  }
}
