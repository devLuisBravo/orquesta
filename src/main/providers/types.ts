// Interfaz de un proveedor de IA: lo que Orquesta sabe hacer con su CLI (encontrarla, preparar la sesión, lanzar y
// reanudar un agente, y la sesión de cada cuenta). Los tipos son neutros: lo de Claude es un caso particular.

import type { AgentEffort, AgentPermissionMode, ProviderId, ProviderInfo, ProviderModel } from '@shared/providers'
import type { ProviderDeviceLogin } from '@shared/providers'
import type { TokenUsage } from '@shared/types'
import type { AgentHookEvent } from '../agents/agentManager'
import type { TurnFileReader } from '../agents/turnTimeline'
import type { Env } from '../env/shellEnv'
import type { UsageWindows } from '../stats/usageProbe'

/** La CLI en esta máquina. */
export interface ProviderDetection {
  /** Ruta resuelta (en Windows, .exe/.cmd) o null si no se encontró. */
  path: string | null
  /** Salida de `--version`; null si no está o no se supo. */
  version: string | null
}

/**
 * Sesión de una cuenta según la CLI (solo datos de cuenta, nunca credenciales). `ClaudeAuthStatus` encaja tal cual;
 * un proveedor que no sepa el plan o el email los deja sin poner.
 */
export interface ProviderAuthStatus {
  /** null si no se pudo comprobar. */
  loggedIn: boolean | null
  method?: string | null
  email?: string | null
  plan?: string | null
  orgName?: string | null
}

/** Lo que da la CLI al listar modelos (`ProviderModelsResult` sin el proveedor ni el error). */
export interface ProviderModelList {
  models: ProviderModel[]
  defaultModel: string | null
  /** Sesión según la propia salida; null si no lo dice. */
  loggedIn: boolean | null
}

/** Ejecutable y argumentos (como `buildSpawnCommand`: en Windows, `args` ya entrecomillado). */
export interface ProviderSpawnCommand {
  file: string
  args: string[] | string
}

/** Lo que necesita el agente para informar a Orquesta (servidor de hooks). */
export interface ProviderSessionHooks {
  token: string
  port: number
}

/** Archivos que Orquesta genera para un lanzamiento (con o sin cascada). null = no se pasa. */
export interface ProviderLaunchFiles {
  /** Settings de la sesión (hooks y status line); en Claude, `--settings`. */
  settingsPath: string | null
  /** Servidores MCP heredados; en Claude, `--mcp-config`. */
  mcpConfigPath: string | null
  /** Carpeta con agentes y skills heredados; en Claude, `--add-dir`. */
  addDir: string | null
  /** Carpetas de docs con «y darles acceso»; en Claude, más `--add-dir`. Omitido = ninguna. */
  docsDirs?: readonly string[]
  /** Instrucciones extra (orquestador y resumen) en un archivo; en Claude, `--append-system-prompt-file`. */
  instructionsPath: string | null
}

/** Entorno del PTY: el de la cuenta, lo que añade el lanzamiento y los datos del servidor de hooks. */
export interface ProviderEnvInput {
  /** Entorno de la cuenta (ya con su carpeta de configuración). */
  env: Env
  /** Variables que se ponen después de filtrar el entorno (límites del modo orquestador, `env` de la cascada). */
  extraEnv?: Env
  /** null si el servidor de hooks no arrancó: el agente no informará de su estado. */
  session: ProviderSessionHooks | null
  /** Id del agente en Orquesta (va al entorno para los hooks). */
  agentId: string
  /**
   * Lleva el MCP de Orquesta (su token y su puerto ya van en `extraEnv`). En Grok, además, `--allow` para sus
   * herramientas; en Claude, nada: va en los archivos de la cascada.
   */
  mcp?: boolean
  /**
   * Es Assist (`@shared/assist`), en su carpeta de Orquesta: en Claude, solo los MCP de `--mcp-config`
   * (`--strict-mcp-config`; sus permisos van en `--settings`); en Grok, `--trust` de esa carpeta y `--deny` de lo que
   * nunca puede usar.
   */
  assist?: boolean
}

export interface ProviderLaunchInput extends ProviderEnvInput {
  /** Id de la sesión nueva (con `fixedSessionId`, el del agente). */
  sessionId: string
  /** Nombre de la sesión en la CLI; null si el título es automático (Claude: sin `--name`, ver `buildClaudeArgs`). */
  title: string | null
  /** Agente con nombre (orquestador); en Claude, `--agent`. */
  agentName?: string | null
  /** Nombre del worktree que crea la CLI. */
  worktreeSlug?: string | null
  /** Ref de la que sale el worktree (la que enseña el diálogo); null = la que elija la CLI. */
  worktreeRef?: string | null
  model?: string | null
  effort?: AgentEffort | null
  permissionMode?: AgentPermissionMode | null
  files: ProviderLaunchFiles
  /**
   * Instrucciones extra (orquestador y resumen) como texto, para los proveedores con `appendInstructions: 'text'` (en
   * Grok, `--rules`). null u omitido = ninguna. Los de `'file'` usan `files.instructionsPath`.
   */
  instructions?: string | null
}

export interface ProviderResumeInput extends ProviderEnvInput {
  /** Sesión que se reanuda. */
  sessionId: string
  /** Solo si el worktree sigue existiendo. */
  worktreeSlug?: string | null
  /** Ruta del worktree (solo si sigue existiendo): los proveedores sin `--worktree` al reanudar se lanzan en ella. */
  worktreePath?: string | null
  permissionMode?: AgentPermissionMode | null
  effort?: AgentEffort | null
  files: ProviderLaunchFiles
  /** Como en `ProviderLaunchInput`. */
  instructions?: string | null
}

/** Qué hace un hook de un proveedor que informa por la URL (`/hook/<token>/<agente>/<Evento>`). */
export type ProviderHookAction =
  /** Un evento de actividad, ya en el formato común (`activity.ts`). */
  | { kind: 'hook'; hook: AgentHookEvent }
  /** Turno cancelado (rechazo o interrupción en la terminal): reposo sin aviso. */
  | { kind: 'interrupted' }
  /** Permiso denegado: reposo sin aviso si esperaba al usuario; si no (denegado por las reglas), nada. */
  | { kind: 'denied' }
  | { kind: 'ignore' }

/** Lo que sigue la salida de un inicio de sesión por código de dispositivo. */
export interface ProviderLoginWatcher {
  /** Lo encontrado cuando cambia; null si no hay nada nuevo. */
  push(chunk: string): ProviderDeviceLogin | null
}

/** Argumentos de la CLI y entorno del PTY (el ejecutable lo pone quien lanza, con `buildSpawnCommand`). */
export interface ProviderLaunch {
  args: string[]
  env: Env
  /** Carpeta del PTY; omitida = la del proyecto. */
  cwd?: string
}

/**
 * Worktrees que la CLI crea fuera del repo (Grok: `<GROK_HOME>/worktrees/<clave>/<nombre>`). Sin esto, los de Claude:
 * `<repo>/.claude/worktrees/<nombre>`. `env` es el de la cuenta del agente.
 */
export interface ProviderWorktrees {
  /** Carpeta donde los crea la cuenta: solo se borra lo que está dentro. null si no se sabe. */
  root(env: Env): string | null
  /** Ruta prevista antes de que exista; null si no se sabe. */
  expectedPath(env: Env, repo: string, slug: string): string | null
  /** Ruta real (raíz de un checkout del mismo repo) o null si aún no está. `gitEnv`: con el que se ejecuta git. */
  locate(env: Env, repo: string, slug: string, gitEnv?: Env): Promise<string | null>
  /** Nombres que la CLI ya no aceptaría. */
  takenSlugs(env: Env, repo: string): Promise<string[]>
  /** Tras `git worktree remove`: lo olvida el registro de la CLI. Nunca lanza. */
  forget(cliPath: string, env: Env, path: string): Promise<void>
}

/** Archivos de sesión de la máquina (hooks y status line), una vez por arranque del anfitrión. */
export interface ProviderSessionInput {
  userDataDir: string
  port: number
  /** `node` absoluto; null = envoltorio con Electron. */
  nodePath: string | null
  electronPath: string
  platform: NodeJS.Platform
  voiceLanguage?: string | null
}

export interface ProviderSessionFiles {
  /** Lo que se pasa a cada agente (en Claude, `--settings`). */
  settingsPath: string
  statusLinePath: string
  statusLineCommand: string
}

export interface ProviderAdapter {
  readonly id: ProviderId
  readonly info: ProviderInfo

  // ── Lanzar ──

  /** Busca la CLI y su versión. Nunca lanza. */
  detect(env: Env): Promise<ProviderDetection>
  /** Entorno de una cuenta: `configDir` null = la cuenta heredada (el entorno tal cual). */
  accountEnv(base: Env, configDir: string | null, platform?: NodeJS.Platform): Env
  /** Deja los archivos de sesión (hooks y status line) que se pasan a cada agente. */
  prepareSession(input: ProviderSessionInput): Promise<ProviderSessionFiles>
  /**
   * Deja en la carpeta de una cuenta lo que necesitan sus agentes antes de lanzarse (en Grok, los hooks de Orquesta y la
   * status line en su `GROK_HOME`). `session` null = el servidor de hooks no arrancó. Opcional: Claude lo pasa todo por
   * argumentos.
   */
  prepareAccount?(configDir: string, session: ProviderSessionFiles | null, options?: ProviderAccountOptions): Promise<void>
  buildLaunch(input: ProviderLaunchInput): ProviderLaunch
  buildResume(input: ProviderResumeInput): ProviderLaunch
  /** Con `capabilities.worktree` y worktrees fuera del repo (Grok). Omitido: los de Claude, en el repo. */
  worktrees?: ProviderWorktrees

  // ── Cuentas ──

  /** Sesión de la cuenta del entorno `env`. Sin CLI o si falla, `loggedIn: null`. Nunca lanza. */
  authStatus(cliPath: string | null, env: Env): Promise<ProviderAuthStatus>
  /** Inicio de sesión en una terminal visible. Lanza (en español) si no hay CLI. */
  loginCommand(cliPath: string | null, platform: NodeJS.Platform, comspec?: string): ProviderSpawnCommand
  /** Con `login: 'device-code'`: lo que busca la página y el código en la salida del inicio de sesión. */
  loginWatcher?(): ProviderLoginWatcher
  /** Cierra la sesión de la cuenta del entorno `env` con la propia CLI. Lanza (en español) si no se pudo. */
  logoutCommand(cliPath: string | null, env: Env): Promise<void>

  /**
   * Modelos que ofrece su CLI con la cuenta del entorno `env` (solo con `dynamicModels`). Lanza si no se pudo leer
   * (quien llama lo convierte en `error`).
   */
  listModels?(cliPath: string, env: Env): Promise<ProviderModelList>

  // ── Estados y tokens (opcionales) ──

  /**
   * Hook que llega por la URL (`/hook/<token>/<agente>/<Evento>`, los proveedores sin cabeceras en sus hooks).
   * `mainSessionId` es la sesión actual del agente: lo de otra sesión es de un subagente.
   */
  mapHook?(event: string, body: unknown, mainSessionId: string): ProviderHookAction
  /** Tokens de una sesión según su CLI (en Grok, `grok usage <id>`); null si no se pudo. */
  sessionUsage?(cliPath: string, env: Env, sessionId: string): Promise<TokenUsage | null>

  /** Tokens de una línea del transcript de un agente (con su id, para no contar dos veces); null si no trae. */
  readUsage?(line: string): { id: string; usage: TokenUsage } | null
  /** Límites de uso de la cuenta del entorno `env`, sin modelo; null si no se pudo. */
  rateLimits?(cliPath: string, env: Env, cwd: string): Promise<UsageWindows | null>
  /**
   * Lector de la línea de tiempo de los turnos («Más»): el transcript de Claude o `updates.jsonl` de la sesión de Grok,
   * siempre confinado a la carpeta de la cuenta. null si no hay archivo (o sale de ahí).
   */
  turnReader?(input: ProviderTurnReaderInput): Promise<TurnFileReader | null>
}

/** Lo que necesita un adaptador para abrir el archivo de los turnos de un agente. */
export interface ProviderTurnReaderInput {
  /** Entorno de la cuenta del agente (`CLAUDE_CONFIG_DIR`, `GROK_HOME`). */
  env: Env
  sessionId: string
  /** `transcript_path` del último hook del principal (Claude); null si aún no llegó. */
  transcriptPath: string | null
  /** Carpeta de trabajo del agente (rutas relativas). */
  cwd: string | null
  platform: NodeJS.Platform
}

/** Lo que se deja en la carpeta de una cuenta al lanzar. */
export interface ProviderAccountOptions {
  /**
   * El MCP de Orquesta en su configuración (Grok: `[mcp_servers.orquesta]` en su `config.toml`): true = ponerlo, false =
   * quitarlo, omitido = no tocarlo.
   */
  mcp?: boolean
}
