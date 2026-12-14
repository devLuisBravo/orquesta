// Proveedores de IA (la CLI real que corre en el PTY de cada agente) y lo que la interfaz puede esperar de cada uno.
// Sin Node ni DOM. Lo que main sabe hacer con cada CLI vive en su adaptador (`src/main/providers/`).
// Añadir un proveedor = una línea en `PROVIDERS`, su entrada en `PROVIDER_INFO` y su adaptador.

/** Proveedores conocidos por esta versión. Un registro sin `provider` es de Claude (ver `agentProvider`). */
import { TURN_FIELDS } from './turn'
import type { TurnField } from './turn'

export const PROVIDERS = ['claude', 'grok'] as const
export type ProviderId = (typeof PROVIDERS)[number]

/**
 * Proveedor tal como se guarda en un registro (`AgentRecord.provider`): uno de `PROVIDERS` o el id de uno que esta
 * versión no conoce (lo dejó una versión más nueva). Uno desconocido se conserva y nunca se trata como Claude.
 */
export type StoredProviderId = ProviderId | (string & {})

/** Como mucho tantos caracteres en un id de proveedor guardado (uno desconocido se conserva tal cual). */
export const PROVIDER_ID_MAX = 64
/** Forma de un id de proveedor (también de uno desconocido). */
export const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/

export const DEFAULT_PROVIDER: ProviderId = 'claude'

// ── Catálogos de Claude Code (los reexporta `types.ts` con los mismos nombres) ──

export const MODEL_ALIASES = ['sonnet', 'opus', 'haiku', 'fable'] as const
export type ModelAlias = (typeof MODEL_ALIASES)[number]

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]

/** Modos de `--permission-mode` que ofrece la app. `bypassPermissions` no se ofrece a propósito. */
export const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const
export type PermissionMode = (typeof PERMISSION_MODES)[number]

// ── Catálogos de Grok Build (`grok --help`, 1.0.112) ──

/** `--effort` (alias de `--reasoning-effort`) de Grok. */
export const GROK_EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type GrokEffortLevel = (typeof GROK_EFFORT_LEVELS)[number]

/**
 * `--permission-mode` de Grok que ofrece la app. Sin `acceptEdits`: Grok lo admite, pero solo vale en la ruta daemon
 * (Orquesta lanza la ruta shell).
 */
export const GROK_PERMISSION_MODES = ['default', 'auto', 'dontAsk', 'bypassPermissions', 'plan'] as const
export type GrokPermissionMode = (typeof GROK_PERMISSION_MODES)[number]

// ── Catálogos de cualquier proveedor (lo que puede llevar una petición de lanzamiento o un registro) ──

/** Esfuerzo de un agente de cualquier proveedor, de menos a más. Cada proveedor admite los de su `efforts`. */
export const AGENT_EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type AgentEffort = (typeof AGENT_EFFORT_LEVELS)[number]

/** Modo de permisos de un agente de cualquier proveedor. Cada proveedor admite los de su `permissionModes`. */
export const AGENT_PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'] as const
export type AgentPermissionMode = (typeof AGENT_PERMISSION_MODES)[number]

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
  /**
   * El orquestador va como archivo de agente (`--agent orquestador`, con `orquestador.md`). Sin esto, un agente de tipo
   * orquestador es uno normal con las instrucciones de orquestador añadidas.
   */
  orchestratorAgentFile: boolean
  /**
   * Se le aplican «Nuevos agentes» y la cascada (modelo, effort, modo de permisos, `--settings`, MCP y skills
   * heredados). Sin esto, solo lo que pida el lanzamiento; lo demás, el valor por defecto de su CLI.
   */
  launchDefaults: boolean
  /** Tiene cuenta «heredada» (la carpeta por defecto de su CLI). Sin esto, cada cuenta usa su propia carpeta. */
  inheritedAccount: boolean
  /**
   * Cómo se inicia sesión: `browser` abre el navegador desde la terminal; `device-code` imprime una página y un código
   * (llegan por `account:device`) que se abren en el navegador del visor.
   */
  login: 'browser' | 'device-code'
  /** Su terminal captura el ratón: para seleccionar texto hay que mantener Mayús. */
  mouseCapture: boolean
  /**
   * Los modelos salen de su CLI (`provider:models`), sin lista fija: la interfaz ofrece «por defecto», los que dé la
   * CLI y texto libre. Sin esto, los alias de `models` y un id completo.
   */
  dynamicModels: boolean
  /**
   * De dónde sale el autotítulo (2-3 palabras, sin tokens): `transcript`, el `ai-title` que la CLI escribe en su
   * transcript; `prompt`, el primer prompt del usuario.
   */
  autoTitle: 'transcript' | 'prompt'
  /**
   * Lo que da para la ficha de Foco (`@shared/turn`): resumen del turno y línea de tiempo. Lo que falte se marca «no
   * disponible».
   */
  turn: readonly TurnField[]
}

// ── Qué archivos del repo lee cada proveedor (`docs/plan-multi-proveedor.md` §1) ──

/**
 * Secciones de Ajustes según qué IAs las leen. Las comunes (`COMMON_SETTINGS_SURFACES`) van en el bloque «Común» con
 * chips de qué IAs las leen; las demás, en la pestaña de cada IA que las tenga.
 */
export const SETTINGS_SURFACES = [
  'instructions',
  'skills',
  'mcp',
  'hooks',
  'permissions',
  'subagents',
  'orchestrator',
  'limits'
] as const
export type SettingsSurface = (typeof SETTINGS_SURFACES)[number]

/** Las que comparten los proveedores (el mismo archivo); el resto son por proveedor. */
export const COMMON_SETTINGS_SURFACES = ['instructions', 'skills', 'mcp', 'hooks', 'permissions'] as const satisfies readonly SettingsSurface[]
export type CommonSettingsSurface = (typeof COMMON_SETTINGS_SURFACES)[number]

/** Cómo lee un proveedor una sección: qué archivos (relativos al repo, con `/`) y, si los lee distinto, en qué. */
export interface ProviderSurface {
  files: readonly string[]
  /** Diferencias con Claude Code, para un tooltip (en español); null si lo lee igual. */
  note: string | null
}

export function isCommonSurface(surface: SettingsSurface): surface is CommonSettingsSurface {
  return (COMMON_SETTINGS_SURFACES as readonly SettingsSurface[]).includes(surface)
}

export interface ProviderInfo {
  id: ProviderId
  /** Nombre de la herramienta para la interfaz. */
  name: string
  /** Nombre del ejecutable de su CLI (sin extensión). */
  cli: string
  capabilities: ProviderCapabilities
  /** Alias de modelo que ofrece la interfaz (además, se admite un id completo). Vacío con `dynamicModels`. */
  models: readonly string[]
  /** Esfuerzos que admite, de menos a más (un subconjunto de `AGENT_EFFORT_LEVELS`). */
  efforts: readonly AgentEffort[]
  /** Modos de permisos que ofrece (un subconjunto de `AGENT_PERMISSION_MODES`). */
  permissionModes: readonly AgentPermissionMode[]
  /** Las secciones de Ajustes que lee del repo y de qué archivos. Las que faltan no las tiene. */
  settingsSurfaces: Readonly<Partial<Record<SettingsSurface, ProviderSurface>>>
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
      appendInstructions: 'file',
      orchestratorAgentFile: true,
      launchDefaults: true,
      inheritedAccount: true,
      login: 'browser',
      mouseCapture: false,
      dynamicModels: false,
      autoTitle: 'transcript',
      turn: TURN_FIELDS
    },
    models: MODEL_ALIASES,
    efforts: EFFORT_LEVELS,
    permissionModes: PERMISSION_MODES,
    settingsSurfaces: {
      // Los agentes de Orquesta leen los dos (`instructionFiles = claude-md-and-agents-md` en su `--settings`).
      instructions: { files: ['AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md'], note: null },
      skills: { files: ['.claude/skills'], note: null },
      mcp: { files: ['.mcp.json'], note: null },
      hooks: { files: ['.claude/settings.json', '.claude/settings.local.json'], note: null },
      permissions: { files: ['.claude/settings.json', '.claude/settings.local.json'], note: null },
      subagents: { files: ['.claude/agents'], note: null },
      orchestrator: { files: ['.claude/agents/orquestador.md'], note: null },
      limits: { files: ['.claude/settings.json'], note: null }
    }
  },
  grok: {
    id: 'grok',
    name: 'Grok',
    cli: 'grok',
    capabilities: {
      hooks: true,
      // No hay `PermissionRequest` y un hook no puede aprobar: los permisos se responden en la terminal.
      heldPermissions: false,
      statusLine: true,
      rateLimits: false,
      fixedSessionId: true,
      resume: true,
      // `-w <nombre>`: lo crea en `<GROK_HOME>/worktrees/<clave del repo>/<nombre>`, fuera del repo y sin rama (HEAD
      // desacoplado). Orquesta busca la ruta real, reanuda en ella y lo borra solo dentro de esa carpeta.
      worktree: true,
      subagentsView: true,
      voice: false,
      appendInstructions: 'text',
      orchestratorAgentFile: false,
      launchDefaults: false,
      inheritedAccount: false,
      login: 'device-code',
      mouseCapture: true,
      dynamicModels: true,
      autoTitle: 'prompt',
      // Los permisos se responden en su terminal. Las líneas +/− solo salen de su sesión: en el resumen en vivo, el
      // digest las marca no disponibles (`TurnDigest.unavailable`).
      turn: TURN_FIELDS.filter((f) => f !== 'answerInApp')
    },
    models: [],
    efforts: GROK_EFFORT_LEVELS,
    permissionModes: GROK_PERMISSION_MODES,
    // `docs/research/grok-build-capacidades.md` §13. Todo lo del repo, solo con la carpeta en confianza.
    settingsSurfaces: {
      instructions: {
        files: ['AGENTS.md', 'CLAUDE.md'],
        note: 'Lee AGENTS.md y CLAUDE.md a la vez, pero no los @imports: un CLAUDE.md que solo diga @AGENTS.md le llega como texto. No sube por encima de la raíz del repo: lo del equipo y del space le llega por --rules.'
      },
      skills: { files: ['.claude/skills'], note: 'También lee .grok/skills y .agents/skills.' },
      mcp: { files: ['.mcp.json'], note: 'Deja de leer .mcp.json si en Grok usas /import-claude.' },
      hooks: {
        files: ['.claude/settings.json', '.claude/settings.local.json'],
        note: 'Con diferencias: sin cabeceras en los hooks http, sin async ni statusMessage, y SessionStart con matcher new|load.'
      },
      permissions: {
        files: ['.claude/settings.json', '.claude/settings.local.json'],
        note: 'Lee allow, ask, deny y defaultMode; un defaultMode bypassPermissions del repo no lo activa.'
      },
      subagents: { files: ['.grok/agents'], note: null }
    }
  }
}

/** Los proveedores que leen esa sección (para los chips «Claude · Grok»), en el orden de `PROVIDERS`. */
export function providersReading(surface: SettingsSurface): ProviderId[] {
  return PROVIDERS.filter((p) => PROVIDER_INFO[p].settingsSurfaces[surface] !== undefined)
}

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value)
}

/** Proveedor de una petición (o de un registro ya comprobado): sin el campo, Claude (anteriores a los proveedores). */
export function agentProvider(record: { provider?: ProviderId | null }): ProviderId {
  return record.provider ?? DEFAULT_PROVIDER
}

/**
 * Proveedor de un registro guardado: sin el campo, Claude; null si es uno que esta versión no conoce (de una versión
 * más nueva). Un registro así se ve, pero no se lanza (`unknownProviderMessage`).
 */
export function recordProvider(record: { provider?: StoredProviderId | null }): ProviderId | null {
  const raw = record.provider ?? DEFAULT_PROVIDER
  return isProviderId(raw) ? raw : null
}

/** Error al reanudar un agente de un proveedor que esta versión no conoce. */
export function unknownProviderMessage(provider: string): string {
  return `Este agente es de un proveedor que esta versión de Orquesta no conoce («${provider}»). Actualiza Orquesta para abrirlo.`
}

/** Mensaje cuando falta la CLI de un proveedor en la máquina. */
export function missingCliMessage(provider: ProviderId): string {
  const info = PROVIDER_INFO[provider]
  return `No se encontró el ejecutable de ${info.cli}. Instala ${info.name} y reinicia Orquesta.`
}

/** ¿Es un esfuerzo de Claude Code? (los de Grok `none` y `minimal` no lo son). */
export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === 'string' && (EFFORT_LEVELS as readonly string[]).includes(value)
}

/** ¿Es un modo de permisos de los que ofrece la app para Claude Code? (`bypassPermissions` no). */
export function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && (PERMISSION_MODES as readonly string[]).includes(value)
}

/** ¿Ese proveedor admite ese esfuerzo? (null = sin esfuerzo: siempre vale). */
export function providerAcceptsEffort(provider: ProviderId, effort: string | null | undefined): boolean {
  return effort == null || (PROVIDER_INFO[provider].efforts as readonly string[]).includes(effort)
}

/** ¿Ese proveedor ofrece ese modo de permisos? (null = sin modo: siempre vale). */
export function providerAcceptsPermissionMode(provider: ProviderId, mode: string | null | undefined): boolean {
  return mode == null || (PROVIDER_INFO[provider].permissionModes as readonly string[]).includes(mode)
}

// ── Inicio de sesión por código de dispositivo ──

/**
 * Dominios de las páginas de inicio de sesión que se abren en el navegador del visor, por proveedor (solo https; vale
 * el dominio y sus subdominios).
 */
export const PROVIDER_LOGIN_HOSTS: Readonly<Record<ProviderId, readonly string[]>> = {
  claude: ['claude.ai', 'claude.com', 'anthropic.com'],
  grok: ['accounts.x.ai', 'auth.x.ai']
}

/** ¿`hostname` es uno de `hosts` o un subdominio suyo? */
function loginHostMatches(hostname: string, hosts: readonly string[]): boolean {
  return hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`))
}

/**
 * La URL normalizada si es una página de inicio de sesión de ese proveedor (https, en `PROVIDER_LOGIN_HOSTS`, sin
 * usuario, contraseña ni puerto); si no, null. Es lo único que se abre desde `account:open-device`.
 */
export function providerLoginUrl(provider: ProviderId, raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || !loginHostMatches(url.hostname, PROVIDER_LOGIN_HOSTS[provider])) return null
  if (url.username !== '' || url.password !== '' || url.port !== '') return null
  return url.href
}

/** Código y página de un inicio de sesión por código de dispositivo (cada uno null hasta que sale entero). */
export interface ProviderDeviceLogin {
  code: string | null
  url: string | null
}

/**
 * Evento `account:device`: el código y la página del inicio de sesión de una cuenta (terminal `taskId`, la tarea `login`
 * de esa cuenta), en cuanto aparecen en su salida. El visor enseña el código y abre la página en su navegador
 * (`accounts.openDevice`); la CLI espera sola a que se apruebe (no hace falta mandar nada a la terminal).
 */
export interface AccountDeviceEvent extends ProviderDeviceLogin {
  taskId: string
  accountId: string
  provider: ProviderId
}

// ── Modelos de un proveedor ──

/** Un modelo que ofrece la CLI de un proveedor (`grok models`). */
export interface ProviderModel {
  /** Lo que se pasa con `-m`. */
  id: string
  /** Es el que usa la CLI si no se pide ninguno. */
  isDefault: boolean
}

/** `provider:models`: los modelos de un proveedor con una cuenta (su sesión decide la lista). */
export interface ProviderModelsResult {
  provider: ProviderId
  /** Vacío si el proveedor no tiene lista dinámica, si falta su CLI o si no se pudo leer. */
  models: ProviderModel[]
  /** El que usa la CLI si no se pide ninguno; null si no se supo. */
  defaultModel: string | null
  /** Sesión según la propia salida (`true`/`false`); null si no se supo. */
  loggedIn: boolean | null
  /** Por qué no hay lista (en español); null si la hay. */
  error: string | null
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
