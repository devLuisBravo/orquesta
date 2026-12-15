// Anfitrión: todo lo de esta máquina (spaces, repos, agentes, historial, cuentas y límites, servidores de
// desarrollo, tareas de la bienvenida, config de los repos y su vigilancia, ajustes por nivel y su cascada, hooks y
// `--settings`, sondeo de `/usage`) sin Electron. Hoy lo crea la ventana en su mismo proceso (`index.ts`); más
// adelante correrá aparte y le hablarán el visor local por un pipe y los remotos por Tailscale, siempre a través de
// `dispatch`.
//
// Lo que antes venía de Electron llega por opciones: carpeta de datos, versión, plataforma, ejecutable,
// cómo emitir los eventos y si hay algún visor que pueda responder a una petición.

import { promises as fs } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import treeKill from 'tree-kill'
import { HOST_EVENT } from '@shared/ipc'
import type { HostEventChannel, HostEventContract } from '@shared/ipc'
import type { StreamKind } from '@shared/protocol'
import { missingCliMessage, providerAcceptsEffort, recordProvider } from '@shared/providers'
import type { ProviderId } from '@shared/providers'
import type {
  AccountsState,
  AgentInfo,
  BufferDelta,
  ClaudeAuthStatus,
  HostInfo,
  HostLiveWork,
  HostProvider,
  HostSettings,
  HostStatus,
  HostStopOptions,
  MachineIconChoice,
  MachineIconId,
  MachineIdentity,
  MachineKind,
  Platform,
  PtySize,
  TokenUsage
} from '@shared/types'
import { inheritedConfigDir } from '../accounts/accountEnv'
import { AccountService } from '../accounts/accountService'
import { AgentHistory } from '../agents/agentHistory'
import { BackupService, FINAL_PASS_MS } from '../backup/backupService'
import type { BackupIdentity } from '../backup/backupService'
import { createGhRepoClient } from '../backup/ghRepo'
import { createBackupGit } from '../backup/git'
import { AgentManager, buildPtyEnv } from '../agents/agentManager'
import type { AgentSessionHooks } from '../agents/agentManager'
import { PROMPTS_DIR } from '../agents/orchestrator'
import { unixProcessOps, windowsProcessOps } from '../agents/processTree'
import type { ProcessTreeOps } from '../agents/processTree'
import { createSubagentFiles } from '../agents/subagents'
import { expiryOf } from '../agents/transcriptExpiry'
import { currentBranch } from '../agents/worktree'
import { CascadeService } from '../cascade/cascadeService'
import { cascadePaths, LaunchFiles } from '../cascade/launchFiles'
import { ConfigService } from '../config/configService'
import { ConfigWatcher } from '../config/configWatcher'
import { docsAgentInfo } from '../docs/agentLine'
import { DocsHost } from '../docs/docsHost'
import { DocsService } from '../docs/docsService'
import { DocsWatcher } from '../docs/docsWatcher'
import { DocsRoots } from '../docs/roots'
import { ConfigLevels } from '../config/levels'
import { claudeAuthLogout, claudeAuthStatus } from '../env/claudeAuth'
import { claudeVersion, findClaude } from '../env/claudeBin'
import { cleanEnv, resolveShellEnv } from '../env/shellEnv'
import type { Env } from '../env/shellEnv'
import { refreshWindowsPath } from '../env/windowsPath'
import { createHookRouter } from '../hooks/hookRouter'
import { HookServer } from '../hooks/hookServer'
import type { HookPayload } from '../hooks/payload'
import { findNode, writeSessionSettings } from '../hooks/sessionSettings'
import type { SessionFiles } from '../hooks/sessionSettings'
import { permissionHookSources, userHasPermissionHooks } from '../hooks/userPermissionHooks'
import { ProcRunner } from '../procs/procRunner'
import { SetupManager } from '../procs/setupTasks'
import { createClaudeAdapter } from '../providers/claude/claudeAdapter'
import { createGrokAdapter } from '../providers/grok/grokAdapter'
import type { GrokSystem } from '../providers/grok/grokAdapter'
import type { ProviderSessionFiles } from '../providers/types'
import { cliPathOf, cliVersionOf, createProviderRegistry } from '../providers/registry'
import { nodePtyFactory } from '../pty/ptyFactory'
import type { PtyFactory } from '../pty/ptyFactory'
import { ServerManager, STOP_ALL_TIMEOUT_MS } from '../servers/serverManager'
import { findRegisteredRepo } from '../spaces/scanRepos'
import { AccountLimits } from '../stats/accountLimits'
import { UsageTracker } from '../stats/transcriptUsage'
import { probeUsage, UsagePoller } from '../stats/usageProbe'
import type { UsageWindows } from '../stats/usageProbe'
import { AppStore } from '../store/appStore'
import { BUILD_ID } from '../buildInfo'
import { DictationService, pickDictationAccount } from '../voice/dictation'
import type { DictationLaunchResult } from '../voice/dictation'
import { supportsDictation } from '../voice/dictationSettings'
import type { HostAutostartApi } from './autostart/hostFlag'
import { createDispatcher } from './dispatch'
import type { HostDispatch, HostSendDispatch } from './dispatch'
import { createHostHandlers } from './handlers'
import { FolderBrowser } from './fsBrowse'
import { createGithub } from './github'
import type { GithubClient, GithubOptions } from './github'
import { GithubService } from './githubService'
import { AvailabilityMonitor } from './availability/availabilityMonitor'
import { createAvailabilitySource } from './availability/availabilitySource'
import { createFakeAvailability } from './availability/fakeAvailability'
import type { AvailabilitySource, AvailabilitySourceOptions } from './availability/availabilitySource'
import { HealthMonitor } from './health/healthMonitor'
import { createSystemHealth } from './health/systemHealth'
import type { HealthSource, SystemHealthOptions } from './health/systemHealth'
import { detectMachineKind } from './machineKind'
import type { HostNetworkApi } from './network'
import { hostPaths } from './paths'
import { HostAgentLinks } from './agentLinks'
import { anyLinksEnabled } from './handlers'
import { MCP_PORT_ENV, MCP_TOKEN_ENV } from '@shared/agentLinks'
import { startMcpServer } from '../mcp/mcpServer'
import type { McpServerHandle } from '../mcp/mcpServer'
import { McpTokens } from '../mcp/tokens'
import { createLinkTools } from '../mcp/tools'
import { ASSIST_FAST_MODEL, ASSIST_NAME, ASSIST_RELAY_TIMEOUT_MS } from '@shared/assist'
import { RelayArgsSchemas } from '@shared/assistSchemas'
import type { HostRelay } from './hostServer'
import type { AssistConfig } from '@shared/assist'
import { AssistFolder, createAssistGit } from '../assist/assistFolder'
import { AssistService } from '../assist/assistService'
import { AssistActions } from '../assist/assistActions'
import { createAssistExecutor, UNREACHABLE_MESSAGE } from '../assist/assistExecutor'
import type { HostPaths } from './paths'

/**
 * Con qué se ejecuta el anfitrión; decide cómo se lanza la status line si no hay `node` en el PATH:
 * - `electron-node`: `execPath` es Electron (hoy, la propia ventana; luego, Electron con `ELECTRON_RUN_AS_NODE=1`).
 *   Un envoltorio lo ejecuta en modo Node.
 * - `node`: `execPath` es Node (el anfitrión de Linux, con su Node oficial). Se usa ese mismo.
 */
export type HostRuntime = 'electron-node' | 'node'

/** El delta de una suscripción con el tamaño del PTY de esa terminal, si tiene. */
function withSize(delta: BufferDelta, size: PtySize | null): BufferDelta {
  return size ? { ...delta, size } : delta
}

/** Emite un evento del anfitrión a quien lo esté mirando (hoy, la ventana de este proceso; después, el servidor). */
export type HostEmit = <C extends HostEventChannel>(channel: C, payload: HostEventContract[C]) => void

/** Lo que el anfitrión toma del sistema. Los tests lo sustituyen (PTY falso, sin `claude` real). */
export interface HostSystem {
  ptyFactory: PtyFactory
  /** Entorno con el PATH de la shell de login. Se resuelve una vez, al crear el anfitrión. */
  resolveEnv(): Promise<Env>
  /**
   * El mismo entorno con el PATH al día (en Windows, el `Path` actual del registro: un anfitrión vivo desde que se
   * inició sesión no ve lo que se instaló después). Al volver a buscar `claude`. Nunca lanza.
   */
  refreshEnv(env: Env): Promise<Env>
  findClaude(env: Env): Promise<string | null>
  claudeVersion(claudePath: string, env: Env): Promise<string | null>
  claudeAuthStatus(claudePath: string, env: Env): Promise<ClaudeAuthStatus>
  claudeAuthLogout(claudePath: string, env: Env): Promise<void>
  probeUsage(claudePath: string, env: Env, cwd: string): Promise<UsageWindows | null>
  /** La CLI de Grok (`providers/grok`); lo que falte, la real. Los tests la sustituyen para no usar la `grok` real. */
  grok?: Partial<GrokSystem>
  /** Árbol de procesos de los agentes (null = sin foto ni limpieza de huérfanos). */
  agentProcessOps: ProcessTreeOps | null
  /** Árbol de procesos de los servidores de desarrollo. */
  serverProcessOps: ProcessTreeOps | null
  treeKill(pid: number): Promise<void>
  homeDir: string
  /** Entorno del proceso: cuenta heredada (`CLAUDE_CONFIG_DIR`) y carpetas que nunca se tocan. */
  processEnv: NodeJS.ProcessEnv
  /** Tipo de máquina (`machineKind.ts`); una vez, al crear el anfitrión. Nunca lanza. */
  machineKind(): Promise<MachineKind | null>
  /** Cliente de la CLI de GitHub (`github.ts`): localiza `gh`, su estado y los comandos de instalar e iniciar sesión. */
  createGithub(options: GithubOptions): GithubClient
  /** Qué mide la salud de la máquina (`health/systemHealth.ts`: CPU, GPU, RAM, discos y red). */
  createHealthSource(options: SystemHealthOptions): HealthSource
  /** Qué lee la disponibilidad de la máquina y el perfil de energía (`availability/availabilitySource.ts`). */
  createAvailabilitySource(options: AvailabilitySourceOptions): AvailabilitySource
}

export interface HostOptions {
  /** Carpeta de datos (absoluta). Hoy, la `userData` de la ventana. */
  userDataDir: string
  appVersion: string
  platform?: NodeJS.Platform
  runtime: HostRuntime
  /** Ejecutable que corre el anfitrión (para la status line). Omitido = `process.execPath`. */
  execPath?: string
  /** Primer oyente de los eventos (hoy, la ventana de este proceso). Se pueden añadir más con `onEmit`. */
  emit?: HostEmit
  /**
   * ¿Hay algún visor que pueda responder a una petición de permiso ahora? Si no, la petición no se retiene y
   * decide la terminal. Hoy: la ventana está abierta y la app no se está cerrando.
   */
  canHoldRequests(): boolean
  /**
   * Pide la parada ordenada del proceso («Parar este equipo», canal `host:stop`, con sus opciones). La da el
   * anfitrión aparte (`host/main.ts`); sin ella, `host:stop` responde con error.
   */
  requestStop?: (options: HostStopOptions) => void
  /** Compilación (`host:status`). Omitida = la de este build (`buildInfo.ts`). */
  buildId?: string
  /**
   * Lo que sabe el proceso y no el anfitrión (`host:status`): cuándo arrancó y cuántos visores tiene. Lo da el
   * anfitrión aparte (`hostProcess.ts`); omitido, cuándo se creó el anfitrión y 0 visores.
   */
  processStatus?: HostProcessStatus
  /**
   * Red del anfitrión aparte (escucha por Tailscale, códigos y dispositivos: `network.ts`). Se abre después de
   * crear el anfitrión, por eso va con una función. Omitida o null: sus canales responden que no está disponible.
   */
  network?: () => HostNetworkApi | null
  /**
   * Arranque con el sistema de `host.json` (`autostart/hostFlag.ts`). Lo da el anfitrión aparte; omitido o null,
   * sus canales responden que no está disponible.
   */
  autostart?: () => HostAutostartApi | null
  /**
   * Cambia el nombre de esta máquina (`host.json` y el `welcome`). Lo da el anfitrión aparte; omitido, `machine:rename`
   * responde que no está disponible. Si va bien, el anfitrión lo avisa a sus visores locales (`machine:renamed`).
   */
  renameMachine?: (name: string) => Promise<MachineIdentity>
  /**
   * Cambia (o, con null, quita) el icono de esta máquina (`host.json` y el `welcome`). Lo da el anfitrión aparte;
   * omitido, `machine:set-icon` responde que no está disponible. Si va bien, el anfitrión lo avisa a todos sus visores
   * (`machine:icon-changed`).
   */
  setMachineIcon?: (icon: MachineIconId | null) => Promise<MachineIconChoice>
  /**
   * Solo pruebas (`ORQUESTA_GH_CLI`, que lee `host/main.ts`): la CLI de GitHub en vez de buscarla; si el archivo no
   * existe, no está instalada.
   */
  githubCli?: string
  /** Solo pruebas (`ORQUESTA_WINGET_CLI`): el winget con el que se instala GitHub CLI. */
  wingetCli?: string
  /**
   * Solo pruebas (`ORQUESTA_FAKE_AVAILABILITY`): la disponibilidad sale de ese archivo JSON, con un `powercfg` falso
   * que escribe en él (`availability/fakeAvailability.ts`). Nunca el PowerShell ni el plan de energía de verdad.
   */
  availabilityFake?: string
  /**
   * `machineId` y nombre de esta máquina (`host.json`), para las refs y los commits de la copia en GitHub. Lo da el
   * anfitrión aparte cuando ya escucha; omitido o null, la copia no hace nada.
   */
  identity?: () => BackupIdentity | null
  /**
   * El relé de Assist por los visores conectados (el servidor local del anfitrión aparte). Omitido o null: Assist y
   * los agentes con `linksSee: 'all'` no llegan a otras máquinas (`unreachable`).
   */
  relay?: () => HostRelay | null
  /** Solo tests: sustituye partes del sistema. */
  system?: Partial<HostSystem>
  /** Solo tests: esperas entre lecturas de los tokens de un turno (omitido = `TOKEN_RETRY_DELAYS_MS`). */
  tokenRetryDelaysMs?: readonly number[]
}

/**
 * Esperas antes de volver a leer los tokens de un turno por la CLI. Grok guarda el uso de la sesión un momento
 * después del `Stop` (en la prueba real, 1,5 s): hasta entonces `grok usage` no encuentra la sesión del primer turno
 * o da los totales del turno anterior.
 */
export const TOKEN_RETRY_DELAYS_MS: readonly number[] = [1_500, 4_000]

function sameTokens(a: TokenUsage | null, b: TokenUsage | null): boolean {
  if (!a || !b) return a === b
  return a.input === b.input && a.output === b.output && a.cacheCreation === b.cacheCreation && a.cacheRead === b.cacheRead
}

export interface HostProcessStatus {
  /** ISO. */
  startedAt: string
  viewers(): number
}

/** Agentes y servidores en marcha (para el aviso de cerrar). */
export type LiveWork = HostLiveWork

export interface HostShutdownOptions {
  /**
   * Se para para actualizar: antes de cerrar los agentes, los que siguen en marcha se apuntan en `orquesta.json`
   * (`resumeOnStart`) y el siguiente `start()` los reanuda.
   */
  forUpdate?: boolean
}

/** Tamaño de terminal con el que se reanudan los agentes tras actualizar (el visor lo ajusta al mirarlos). */
export const RESUME_ON_START_COLS = 120
export const RESUME_ON_START_ROWS = 30

export interface Host {
  readonly paths: HostPaths
  /** Canales con respuesta: valida (ámbito y zod) y llama al handler. Nunca lanza. */
  dispatch: HostDispatch
  /** Canales sin respuesta (escribir y redimensionar terminales). */
  send: HostSendDispatch
  /**
   * Otro oyente de los eventos del anfitrión (p. ej. el servidor del protocolo). Se llama en el mismo orden en que
   * se emiten, sin esperar; el fallo de uno no afecta a los demás. Devuelve la baja.
   */
  onEmit(listener: HostEmit): () => void
  /** Emite un evento del anfitrión a todos los oyentes (lo usa la red del anfitrión aparte). */
  emit: HostEmit
  /**
   * Buffer de repetición de una terminal (agente o proceso auxiliar) para una suscripción: lo que va después de
   * `afterSeq`, o el buffer entero con `reset` (también si `epoch` no es el del buffer). Antes emite lo pendiente
   * (su `seq` queda dentro de lo devuelto). Un agente que no está en la sesión da un buffer vacío (`epoch` vacío).
   */
  streamBuffer(kind: StreamKind, id: string, afterSeq?: number, epoch?: string): BufferDelta
  /**
   * Carga `orquesta.json`, arranca lo que trabaja solo (cuentas, sondeo de `/usage`, hooks) y reanuda los agentes
   * que seguían vivos al parar para actualizar (`resumeOnStart`; el que falle se anota en el log y queda «de la
   * última vez»).
   */
  start(): Promise<void>
  /**
   * Cierre ordenado: para la vigilancia y los sondeos, cierra el servidor de hooks, cierra los agentes vivos
   * (quedan como «de la última vez», `endedWithApp`), servidores y tareas, y guarda. Idempotente: valen las
   * opciones de la primera llamada.
   */
  shutdown(options?: HostShutdownOptions): Promise<void>

  // Lo que hoy usa la ventana de este mismo proceso (al separar el anfitrión irá por el protocolo).

  hasLiveWork(): boolean
  liveWork(): LiveWork
  /** Cierra agentes (con `endedWithApp`), servidores y tareas, sin parar el resto («Cerrar agentes y salir»). */
  closeAll(): Promise<void>
  /** Ya no queda ningún visor que pueda responder: lo retenido vuelve a la terminal. */
  releaseHeldRequests(): void
  /** Información de un agente de la sesión (para el texto de las notificaciones); null si no está. */
  agentInfo(agentId: string): AgentInfo | null
  /** Preferencias del visor: siguen en `orquesta.json` hasta que el visor tenga su `client.json`. */
  readonly clientPrefs: Pick<AppStore, 'getClientPrefs' | 'setClientPrefs'>
}

export function platformName(p: NodeJS.Platform): Platform {
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
}

function defaultSystem(platform: NodeJS.Platform): HostSystem {
  return {
    ptyFactory: nodePtyFactory,
    resolveEnv: () => resolveShellEnv(),
    refreshEnv: (env) => refreshWindowsPath(env, undefined, platform),
    findClaude: (env) => findClaude(env),
    claudeVersion: (claudePath, env) => claudeVersion(claudePath, env),
    claudeAuthStatus: (claudePath, env) => claudeAuthStatus(claudePath, env),
    claudeAuthLogout: (claudePath, env) => claudeAuthLogout(claudePath, env),
    probeUsage: (claudePath, env, cwd) => probeUsage(claudePath, env, cwd),
    agentProcessOps: platform === 'win32' ? windowsProcessOps : null,
    serverProcessOps: platform === 'win32' ? windowsProcessOps : unixProcessOps,
    treeKill: (pid) =>
      new Promise<void>((resolve, reject) => treeKill(pid, (error) => (error ? reject(error) : resolve()))),
    homeDir: homedir(),
    processEnv: process.env,
    machineKind: () => detectMachineKind(platform),
    createGithub: (githubOptions) => createGithub(githubOptions),
    createHealthSource: (healthOptions) => createSystemHealth(healthOptions),
    createAvailabilitySource: (availabilityOptions) => createAvailabilitySource(availabilityOptions)
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch {
    return false
  }
}

/** Instrucciones de orquestador de antes de la cascada (un solo archivo compartido en la carpeta de datos). */
export const LEGACY_INSTRUCTIONS_FILE = 'orchestrator-instructions.md'

/**
 * Borra los prompts añadidos de antes de la cascada, que ya no usa nadie: `orchestrator-instructions.md` y la carpeta
 * `prompts/` (`InstructionsFile`). Hoy cada prompt va en `cascade/run/<sha>/prompt.md`. Nunca lanza.
 */
async function removeLegacyPromptFiles(userDataDir: string): Promise<void> {
  await Promise.all(
    [LEGACY_INSTRUCTIONS_FILE, PROMPTS_DIR].map((name) =>
      fs
        .rm(join(userDataDir, name), { recursive: true, force: true })
        .catch((error: unknown) => console.warn(`[host] No se pudo borrar ${name}, que ya no se usa:`, error))
    )
  )
}

export function createHost(options: HostOptions): Host {
  const platform = options.platform ?? process.platform
  const execPath = options.execPath ?? process.execPath
  const sys: HostSystem = { ...defaultSystem(platform), ...options.system }
  // Adaptadores de proveedor con el sistema de este anfitrión (los tests lo sustituyen).
  const providers = createProviderRegistry([
    createClaudeAdapter({
      findClaude: (env) => sys.findClaude(env),
      claudeVersion: (claudePath, env) => sys.claudeVersion(claudePath, env),
      authStatus: (claudePath, env) => sys.claudeAuthStatus(claudePath, env),
      logout: (claudePath, env) => sys.claudeAuthLogout(claudePath, env),
      probeUsage: (claudePath, env, cwd) => sys.probeUsage(claudePath, env, cwd)
    }),
    createGrokAdapter(sys.grok)
  ])
  const paths = hostPaths(options.userDataDir)
  const listeners = new Set<HostEmit>(options.emit ? [options.emit] : [])
  const emit: HostEmit = (channel, payload) => {
    for (const listener of [...listeners]) {
      try {
        listener(channel, payload)
      } catch (error) {
        console.error(`[host] Error al repartir ${channel}:`, error)
      }
    }
  }
  let shuttingDown: Promise<void> | null = null
  const processStatus: HostProcessStatus = options.processStatus ?? {
    startedAt: new Date().toISOString(),
    viewers: () => 0
  }

  const store = new AppStore(paths.userDataDir)
  // Se cambia al volver a buscar `claude` (PATH al día); todos lo leen al usarlo.
  let envPromise: Promise<Env> = sys.resolveEnv()
  let hostInfoPromise: Promise<HostInfo> | null = null
  // Desde ya, en paralelo con la búsqueda de `claude` (tiene su propio límite de tiempo). Solo lo espera
  // `host:machine-kind`: ni el saludo ni la búsqueda de `claude` (`getHostInfo`) esperan a esta detección.
  const machineKindPromise = sys.machineKind().catch(() => null)

  /** Se resuelve una vez; si no se encontró claude, se vuelve a buscar en la siguiente llamada. */
  function getHostInfo(): Promise<HostInfo> {
    if (!hostInfoPromise) {
      hostInfoPromise = (async () => {
        const env = await envPromise
        // Cada proveedor con su adaptador; `claudePath` y `claudeVersion` se conservan (visores y canales antiguos).
        const found: HostProvider[] = await Promise.all(
          providers.list().map(async (adapter) => ({ id: adapter.id, ...(await adapter.detect(env)) }))
        )
        const info: HostInfo = {
          platform: platformName(platform),
          appVersion: options.appVersion,
          claudePath: cliPathOf({ claudePath: null, providers: found }, 'claude'),
          claudeVersion: cliVersionOf({ claudeVersion: null, providers: found }, 'claude'),
          providers: found
        }
        // Si falta alguna CLI, se vuelve a buscar en la siguiente llamada (p. ej. recién instalada).
        if (found.some((p) => !p.path)) hostInfoPromise = null
        return info
      })()
    }
    return hostInfoPromise
  }

  /**
   * Pone el PATH al día (en Windows, el `Path` actual del registro): un instalador pudo cambiarlo después de arrancar
   * el anfitrión. Lo ven desde ya el anfitrión y los agentes nuevos. Nunca lanza.
   */
  async function refreshPath(): Promise<void> {
    const previous = envPromise
    envPromise = previous.then((env) => sys.refreshEnv(env)).catch(() => previous)
    await envPromise
  }

  /**
   * Vacía la caché y vuelve a buscar `claude` (también en `~/.local/bin`), p. ej. tras instalarlo. Antes pone el PATH
   * al día: el instalador pudo cambiar el `Path` de usuario después de arrancar el anfitrión.
   */
  async function recheckClaude(): Promise<HostInfo> {
    await refreshPath()
    hostInfoPromise = null
    const info = await getHostInfo()
    // Con otro `claude` (o recién instalado), la versión y las sesiones pueden ser otras.
    void accounts.refreshEnvironment()
    void accounts.refreshAll()
    return info
  }

  /** Compatibilidad (interfaz de una sola cuenta): la sesión de la cuenta global, comprobada ahora. */
  function getClaudeAuthStatus(): Promise<ClaudeAuthStatus> {
    return accounts.refreshAuth(accounts.globalId())
  }

  // Transcripts: solo dentro de `<carpeta de la cuenta del agente>/projects` (la 1: `CLAUDE_CONFIG_DIR` o `~/.claude`).
  const usage = new UsageTracker({
    projectsDir: (agentId) => accounts.projectsDirOf(manager.accountIdOf(agentId)),
    onUpdate: (agentId, tokens) => manager.setTokens(agentId, tokens),
    // Autotítulo: el `ai-title` (o un `/rename`) que Claude Code escribe en el transcript, en la misma lectura.
    onTitles: (agentId, titles) => manager.applySessionTitles(agentId, titles)
  })
  // Límites de 5 h y 7 d por cuenta. Se guardan en `orquesta.json` para verlos al arrancar, antes de que responda
  // ningún agente.
  const limits = new AccountLimits({ onPersist: (accountId, value) => store.setRateLimits(accountId, value) })

  /** Cambiaron los límites visibles de una cuenta: lista de cuentas y, si es la global, el canal antiguo. */
  function onLimitsChanged(accountId: string): void {
    accounts.emit()
    if (accountId === accounts.globalId()) emit(HOST_EVENT.rateLimits, limits.get(accountId))
  }

  // Sin status line, los límites salen de `claude -p /usage` (local, sin modelo) con la carpeta de cada cuenta con
  // sesión, de una en una, en una carpeta vacía de la app.
  const usagePoller = new UsagePoller({
    // Solo las de Claude: `claude -p /usage` con la carpeta de una cuenta de Grok no tendría sentido.
    accounts: () => accounts.loggedInIds('claude'),
    probe: async (accountId) => {
      const { claudePath } = await getHostInfo()
      if (!claudePath) return null
      const cwd = paths.usageProbeDir
      await fs.mkdir(cwd, { recursive: true })
      return sys.probeUsage(claudePath, buildPtyEnv(await accounts.envFor(accountId)), cwd)
    },
    apply: (accountId, windows) => {
      if (limits.update(accountId, windows)) onLimitsChanged(accountId)
    },
    lastStatusLineMs: (accountId) => limits.lastStatusLineMs(accountId),
    knownResets: (accountId) => limits.knownResets(accountId)
  })

  // Sin `agentDefaults` ni `instructionsFile`: cada lanzamiento y cada reanudación traen su cascada (`cascade`), con
  // «Nuevos agentes» ya resueltos y el prompt en `cascade/run/<sha>/`.
  // MCP de Orquesta (agentes que se coordinan): un token por agente que lo lleva, en memoria; el servidor arranca en
  // `start()` y, sin él, ningún agente recibe token.
  const mcpTokens = new McpTokens()
  let mcpServer: McpServerHandle | null = null
  const agentUpdateListeners = new Set<(info: AgentInfo) => void>()
  /** Assist (se arma más abajo, con los canales): mira la salida y los cambios de su agente. */
  let assist: AssistService | null = null
  const manager: AgentManager = new AgentManager({
    ptyFactory: sys.ptyFactory,
    platform,
    providers,
    persist: (record) => store.upsertAgent(record),
    emitData: (event) => {
      emit(HOST_EVENT.agentData, event)
      assist?.onAgentData(event.id, event.data)
    },
    emitSize: (event) => emit(HOST_EVENT.agentSize, event),
    emitUpdate: (info) => {
      emit(HOST_EVENT.agentUpdate, info)
      assist?.onAgentUpdate(info)
      for (const listener of agentUpdateListeners) {
        try {
          listener(info)
        } catch (error) {
          console.error('[mcp] Error en un oyente de agentes:', error)
        }
      }
    },
    mcpAccess: {
      issue: (agentId, issueOptions) =>
        mcpServer
          ? { [MCP_PORT_ENV]: String(mcpServer.port), [MCP_TOKEN_ENV]: mcpTokens.issue(agentId, issueOptions) }
          : null,
      revoke: (agentId) => mcpTokens.revoke(agentId)
    },
    emitTurn: (event) => emit(HOST_EVENT.agentTurn, event),
    // Cada visor suena y notifica con sus preferencias al recibir el evento. «Listo» también pide una copia del repo.
    emitAlert: (alert) => {
      // Assist responde en Foco mientras le hablas: ni sonido ni notificación por cada respuesta (ni copia de su
      // carpeta). Lo que te pide a ti sí avisa.
      if (alert.kind !== 'attention' && manager.has(alert.agentId) && manager.get(alert.agentId).record.kind === 'assist') return
      emit(HOST_EVENT.agentAlert, alert)
      if (alert.kind === 'done' && manager.has(alert.agentId)) backup.onAgentDone(manager.get(alert.agentId).record.projectPath)
    },
    onRemoved: (id) => {
      usage.forget(id)
      limits.forgetAgent(id)
    },
    pathExists,
    currentBranch: async (dir) => currentBranch(dir, await envPromise),
    processOps: sys.agentProcessOps,
    // Subagentes: solo archivos dentro de los `projects` de la cuenta del agente.
    subagentFilesFor: (record) => {
      const dir = accounts.projectsDirOf(record.accountId)
      return dir === null ? null : createSubagentFiles(() => dir)
    }
  })

  const history = new AgentHistory({
    manager,
    store,
    getEnv: () => envPromise,
    getAgentAccount: (record) => accounts.agentAccount(record),
    getCliPath: async (provider) => cliPathOf(await getHostInfo(), provider),
    getExpiry: (record) => expiryOf(record, accounts.configDirOf(record.accountId)),
    getSessionHooks: () => getSessionHooks(),
    // `--settings`, `--mcp-config` y `--add-dir` no se restauran con `--resume`: la cascada de ahora.
    prepareResume: (record, session) => cascade.prepareResume(record, session),
    // Assist: sus archivos de ahora y el mensaje que lo despertó.
    prepareAssistResume: async (record, accountId, session) => {
      const initialPrompt = assist?.takeResumePrompt() ?? null
      if (recordProvider(record) === 'claude') return { cascade: await cascade.prepareAssist(session), initialPrompt }
      const provider = recordProvider(record)
      if (provider && accountId) {
        await accounts.prepareLaunch(accountId, session?.providers?.[provider] ?? null, { mcp: true })
      }
      return { cascade: null, instructions: null, mcp: true, initialPrompt }
    },
    // Grok: sin cascada; sus hooks y su status line en el `GROK_HOME` de la cuenta y las instrucciones por `--rules`.
    prepareProviderResume: async (record, accountId, session) => {
      const provider = recordProvider(record)
      if (provider && accountId) {
        await accounts.prepareLaunch(accountId, session?.providers?.[provider] ?? null, { mcp: anyLinksEnabled(store) })
      }
      const extra = await cascade.providerInstructions(record.projectPath, record.kind, record.orchestrate === true)
      return { instructions: extra.text || null, mcp: await linksEnabledIn(record.projectPath) }
    },
    pathExists,
    // Los worktrees de Grok están en el `GROK_HOME` de la cuenta del agente; tras borrarlo, se quita de su registro.
    worktreeScope: async (record) => {
      const provider = recordProvider(record)
      const worktrees = provider ? providers.get(provider).worktrees : undefined
      if (!worktrees) return null
      const { env } = await accounts.agentAccount(record)
      const root = worktrees.root(env)
      if (!root) throw new Error('No se sabe dónde guarda los worktrees la cuenta de este agente.')
      const cliPath = provider ? cliPathOf(await getHostInfo(), provider) : null
      return { root, ...(cliPath ? { forget: (path: string) => worktrees.forget(cliPath, env, path) } : {}) }
    }
  })

  const procs = new ProcRunner({
    ptyFactory: sys.ptyFactory,
    emitData: (event) => emit(HOST_EVENT.procData, event),
    emitSize: (event) => emit(HOST_EVENT.procSize, event)
  })

  const setup = new SetupManager({
    procs,
    platform,
    homeDir: sys.homeDir,
    getEnv: () => envPromise,
    getClaudePath: async () => (await getHostInfo()).claudePath,
    emitUpdate: (info) => emit(HOST_EVENT.setupUpdate, info)
  })

  // GitHub con el `gh` de esta máquina: estado, instalar e iniciar sesión (en las terminales de `setup`).
  // El mismo cliente sirve a la copia en GitHub (`backup`): localiza la misma `gh`.
  const githubClient = sys.createGithub({
    cliPath: options.githubCli,
    wingetPath: options.wingetCli,
    getEnv: () => envPromise,
    platform
  })
  const github = new GithubService({
    client: githubClient,
    setup,
    getEnv: () => envPromise,
    refreshPath,
    emitChanged: (status) => emit(HOST_EVENT.githubChanged, status),
    emitDevice: (event) => emit(HOST_EVENT.githubDevice, event),
    platform,
    execPath,
    electron: options.runtime === 'electron-node',
    testCli: options.githubCli !== undefined || options.wingetCli !== undefined
  })

  let lastGlobalAccountId: string | null = null

  // Cuentas de Claude: cada una es una carpeta de configuración (`CLAUDE_CONFIG_DIR`); la 1 es el entorno heredado.
  const accounts: AccountService = new AccountService({
    store,
    userDataDir: paths.userDataDir,
    inheritedConfigDir: inheritedConfigDir(cleanEnv(sys.processEnv), sys.homeDir),
    platform,
    getEnv: () => envPromise,
    getCliPath: async (provider) => cliPathOf(await getHostInfo(), provider),
    getCliVersion: async (provider) => cliVersionOf(await getHostInfo(), provider),
    providers,
    setup,
    liveAgentAccounts: () => manager.liveAgents().map((r) => r.accountId ?? null),
    limits: (accountId) => limits.find(accountId),
    emitChanged: (state: AccountsState) => {
      emit(HOST_EVENT.accountsChanged, state)
      // Canal antiguo (una sola cuenta): si cambia la global, sus límites son otros.
      if (lastGlobalAccountId !== null && lastGlobalAccountId !== state.defaultAccountId) {
        emit(HOST_EVENT.rateLimits, limits.get(state.defaultAccountId))
        // El dictado usa la cuenta global: se rehace con la nueva.
        dictation.refresh()
      }
      lastGlobalAccountId = state.defaultAccountId
    },
    emitDevice: (event) => emit(HOST_EVENT.accountDevice, event),
    onLoggedIn: () => usagePoller.kick(),
    onLoggedOut: (accountId) => usagePoller.forget(accountId),
    onRemoved: (accountId) => {
      limits.forgetAccount(accountId)
      usagePoller.forget(accountId)
    }
  })

  const servers = new ServerManager({
    procs,
    platform,
    getServers: () => store.getServers(),
    setServers: (list) => store.setServers(list),
    findRepo: (projectPath) => findRegisteredRepo(projectPath, store.getSpaces()),
    getEnv: () => envPromise,
    emitUpdate: (info) => emit(HOST_EVENT.serverUpdate, info),
    emitRemoved: (id) => emit(HOST_EVENT.serverRemoved, id),
    processOps: sys.serverProcessOps,
    treeKill: (pid) => sys.treeKill(pid)
  })

  // Fase 4: archivos de configuración de Claude Code de los repos. Nunca `~/.claude`, `CLAUDE_CONFIG_DIR` ni la
  // carpeta de ninguna cuenta (la lista se consulta en cada operación: las cuentas cambian con la app abierta).
  const forbiddenDirs = (): string[] => [
    join(sys.homeDir, '.claude'),
    ...(sys.processEnv['CLAUDE_CONFIG_DIR'] ? [sys.processEnv['CLAUDE_CONFIG_DIR']] : []),
    ...accounts.configDirs()
  ]
  const configWatcher = new ConfigWatcher({ emit: (event) => emit(HOST_EVENT.configChanged, event) })
  const config = new ConfigService({
    getDisabledHooks: () => store.getDisabledHooks(),
    setDisabledHooks: (list) => store.setDisabledHooks(list),
    forbiddenDirs
  })

  // Ajustes en cascada equipo → space → repo (`docs/plan-cascada-ajustes.md`): las raíces de cada nivel, los archivos
  // por lanzamiento (`cascade/run/<sha>/`, que nunca copian nada de las carpetas prohibidas) y la resolución.
  const configLevels = new ConfigLevels({
    userDataDir: paths.userDataDir,
    getSpaces: () => store.getSpaces(),
    config,
    watcher: configWatcher
  })
  const launchFiles = new LaunchFiles({ dir: cascadePaths(paths.userDataDir).run, forbiddenDirs })
  const cascade = new CascadeService({
    store,
    levels: configLevels,
    config,
    launchFiles,
    dirsInUse: () => manager.cascadeDirsInUse(),
    // Docs: la línea del prompt y `--add-dir`, solo con las casillas de cada nivel (apagadas por defecto).
    docsAgent: (projectPath) =>
      docsAgentInfo(
        { roots: docsRoots, getSpaces: () => store.getSpaces(), getDocsLevel: (level) => store.getDocsLevel(level) },
        projectPath
      ),
    // «Nuevos agentes» del equipo son `HostSettings.agentDefaults`: lo mismo que tras `host-settings:set`.
    onHostSettingsChanged
  })

  /** Cierre de agentes y servidores en paralelo, con el tope total de los servidores. */
  async function closeAll(): Promise<void> {
    // Los agentes vivos quedan marcados como «de la última vez» (se guarda con el flush de la salida).
    await Promise.allSettled([
      manager.closeAll({ endedWithApp: true }),
      servers.stopAll(STOP_ALL_TIMEOUT_MS),
      setup.killAll()
    ])
  }

  const hasLiveWork = (): boolean => manager.hasLiveAgents() || servers.liveCount() > 0
  const liveWork = (): HostLiveWork => ({ agents: manager.liveAgents().length, servers: servers.liveCount() })

  /** `host:status`: el proceso, su compilación, sus visores y lo que sigue en marcha. */
  function hostStatus(): HostStatus {
    return {
      pid: process.pid,
      version: options.appVersion,
      buildId: options.buildId ?? BUILD_ID,
      startedAt: processStatus.startedAt,
      viewers: processStatus.viewers(),
      liveWork: liveWork()
    }
  }

  /**
   * Al parar para actualizar: apunta en `orquesta.json` los agentes en marcha para reanudarlos al volver. Uno que
   * ya se estaba cerrando lo cerró el usuario: no se apunta. Sin ninguno, la lista queda vacía.
   */
  function rememberLiveForUpdate(): void {
    const ids = manager
      .list()
      .filter((info) => info.runtime.status === 'running')
      .map((info) => info.record.id)
    store.setResumeOnStart(ids)
    if (ids.length > 0) console.info(`[host] Se reanudarán al volver a arrancar: ${ids.length} agente(s).`)
  }

  /**
   * Reanuda (como «Reanudar» de la interfaz) los agentes que seguían vivos al parar para actualizar y vacía la
   * lista antes, para no repetirlo en bucle si algo cae a mitad. El que falle queda «de la última vez». Nunca lanza.
   */
  async function resumeAfterUpdate(): Promise<void> {
    const ids = store.takeResumeOnStart()
    if (ids.length === 0) return
    console.info(`[host] Reanudando ${ids.length} agente(s) que seguían vivos al actualizar.`)
    const results = await Promise.allSettled(
      ids.map((id) => history.resume(id, RESUME_ON_START_COLS, RESUME_ON_START_ROWS))
    )
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') return
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason)
      console.warn(`[host] No se pudo reanudar el agente ${ids[i]} tras actualizar (queda «de la última vez»): ${reason}`)
    })
  }

  const hookServer = new HookServer(
    createHookRouter({
      agents: {
        resolveAgentId: (header, sessionId) => manager.resolveAgentId(header, sessionId),
        applyHook: (id, hook) => manager.applyHook(id, hook),
        applyStatus: (id, status) => manager.applyStatus(id, status),
        setLimitShare: (id, percent) => manager.setLimitShare(id, percent),
        accountOf: (id) => manager.accountIdOf(id) ?? accounts.primaryId(),
        providerOf: (id) => manager.providerOf(id),
        sessionOf: (id) => manager.sessionOf(id),
        markInterrupted: (id, onlyIfWaiting) => manager.markInterrupted(id, onlyIfWaiting)
      },
      usage,
      limits,
      providers,
      onTurnEnd: (agentId) => void refreshProviderTokens(agentId),
      emitRateLimits: (accountId) => onLimitsChanged(accountId),
      requests: { open: (agentId, payload, signal) => openAgentRequest(agentId, payload, signal) }
    })
  )

  /** Lecturas de tokens por la CLI en curso (una por agente; si llega otra mientras, se repite al terminar). */
  const tokenReads = new Map<string, { again: boolean }>()
  const retryDelays = options.tokenRetryDelaysMs ?? TOKEN_RETRY_DELAYS_MS

  /**
   * Tokens de un agente de un proveedor sin transcript que leer (Grok: `grok usage <id>`, toda la sesión, también lo de
   * antes de reanudar). Al terminar cada turno y, si aún no ha guardado ese turno, otra vez tras `TOKEN_RETRY_DELAYS_MS`.
   * Nunca lanza.
   */
  async function refreshProviderTokens(agentId: string): Promise<void> {
    const running = tokenReads.get(agentId)
    if (running) {
      running.again = true
      return
    }
    const slot = { again: false }
    tokenReads.set(agentId, slot)
    try {
      do {
        slot.again = false
        const provider = manager.providerOf(agentId)
        const sessionId = manager.sessionOf(agentId)
        const adapter = provider ? providers.get(provider) : null
        if (!provider || !sessionId || !adapter?.sessionUsage || !manager.isLive(agentId)) return
        const cliPath = cliPathOf(await getHostInfo(), provider)
        if (!cliPath) return
        const accountId = manager.accountIdOf(agentId) ?? accounts.primaryId()
        const env = await accounts.envFor(accountId)
        // Lo que ya se enseña: si la lectura da lo mismo (o nada), la CLI aún no ha guardado este turno.
        const before = manager.get(agentId).runtime.tokens
        let tokens = await adapter.sessionUsage(cliPath, env, sessionId)
        for (const delay of retryDelays) {
          if (tokens && !sameTokens(tokens, before)) break
          await new Promise((resolve) => setTimeout(resolve, delay))
          if (!manager.isLive(agentId)) return
          tokens = (await adapter.sessionUsage(cliPath, env, sessionId)) ?? tokens
        }
        if (tokens && manager.isLive(agentId)) manager.setTokens(agentId, tokens)
      } while (slot.again)
    } catch (error) {
      console.warn('[usage] No se pudieron leer los tokens del agente:', error)
    } finally {
      tokenReads.delete(agentId)
    }
  }

  /** ¿Se puede retener un `PermissionRequest` hasta que respondas? Hace falta un visor y no estar cerrando. */
  function canHoldRequests(): boolean {
    return !shuttingDown && options.canHoldRequests()
  }

  /**
   * `PermissionRequest` de un agente: se retiene hasta que respondas en la app, salvo sin ventana, con la app
   * cerrándose, con un agente que no está en marcha o si el usuario tiene hooks `PermissionRequest` propios para
   * ese agente (Claude Code espera a todos: retener retrasaría los suyos). null = 204 ya y decide la terminal.
   */
  async function openAgentRequest(agentId: string, payload: HookPayload, signal: AbortSignal): Promise<object | null> {
    const toolName = payload.toolName
    if (!toolName || !canHoldRequests() || !manager.isLive(agentId)) return null
    const { record } = manager.get(agentId)
    const dirs = [record.worktree?.path ?? '', record.projectPath]
    if (await userHasPermissionHooks(permissionHookSources(accounts.configDirOf(record.accountId), dirs), toolName)) return null
    if (!canHoldRequests()) return null
    const input = {
      toolName,
      toolInput: payload.toolInput,
      agentId: payload.agentId,
      permissionSuggestions: payload.permissionSuggestions,
      cwd: payload.cwd
    }
    return (await manager.openRequest(agentId, input, signal)) ?? null
  }

  let sessionHooksPromise: Promise<AgentSessionHooks | null> | null = null

  /**
   * Servidor de hooks y archivos de sesión (`--settings` y status line), una vez por arranque.
   * Si algo falla, los agentes se lanzan como en la Fase 1 (sin colores ni tokens).
   */
  function getSessionHooks(): Promise<AgentSessionHooks | null> {
    if (!sessionHooksPromise) {
      sessionHooksPromise = (async () => {
        try {
          const port = await hookServer.start()
          const env = await envPromise
          // Hooks y status line de Claude Code (el único proveedor con ellos por ahora).
          const files = await providers.get('claude').prepareSession({
            userDataDir: paths.userDataDir,
            port,
            // Con Node, el mismo que ejecuta el anfitrión; con Electron, el del PATH o, si no hay, el envoltorio.
            nodePath: options.runtime === 'node' ? execPath : await findNode(env),
            electronPath: execPath,
            platform,
            voiceLanguage: store.getHostSettings().voiceLanguage
          })
          sessionFiles = { ...files, port }
          // Los demás proveedores, cada uno por su lado: si uno falla, sus agentes no informarán, pero los otros sí.
          const others: Partial<Record<ProviderId, ProviderSessionFiles>> = {}
          for (const adapter of providers.list()) {
            if (adapter.id === 'claude') continue
            try {
              others[adapter.id] = await adapter.prepareSession({
                userDataDir: paths.userDataDir,
                port,
                nodePath: options.runtime === 'node' ? execPath : await findNode(env),
                electronPath: execPath,
                platform
              })
            } catch (error) {
              console.error(`[hooks] No se pudieron preparar los archivos de sesión de ${adapter.info.name}:`, error)
            }
          }
          return { settingsPath: files.settingsPath, token: hookServer.token, port, providers: others }
        } catch (error) {
          console.error('[hooks] No se pudo preparar el servidor de hooks; los agentes no informarán de su estado:', error)
          return null
        }
      })()
    }
    return sessionHooksPromise
  }

  let sessionFiles: (SessionFiles & { port: number }) | null = null
  let sessionSettingsWrite: Promise<void> = Promise.resolve()

  /**
   * Regenera `claude-session-settings.json` con el idioma del dictado actual (para los agentes nuevos).
   * En cola, para que la última escritura sea la del último cambio. Si aún no se escribió, ya saldrá con él.
   */
  function refreshSessionSettings(): void {
    sessionSettingsWrite = sessionSettingsWrite
      .then(async () => {
        if (!sessionHooksPromise || !(await sessionHooksPromise) || !sessionFiles) return
        await writeSessionSettings(sessionFiles.settingsPath, {
          port: sessionFiles.port,
          statusLineCommand: sessionFiles.statusLineCommand,
          voiceLanguage: store.getHostSettings().voiceLanguage
        })
      })
      .catch((error) => console.error('[hooks] No se pudo regenerar el settings de sesión:', error))
  }

  /** Tras guardar los ajustes del anfitrión (`host-settings:set` o «Nuevos agentes» del equipo): lo que depende. */
  function onHostSettingsChanged(patch: Partial<HostSettings>): void {
    if (patch.voiceLanguage !== undefined) {
      refreshSessionSettings()
      dictation.refresh()
    }
  }

  /**
   * Con qué se lanza el `claude` oculto del dictado: el de esta máquina (con `onFailure`), la cuenta global si tiene
   * sesión de claude.ai (si no, la primera de Claude que la tenga) y el idioma del dictado de los ajustes.
   */
  async function resolveDictationLaunch(): Promise<DictationLaunchResult> {
    const info = await getHostInfo()
    if (!info.claudePath) return { ok: false, reason: 'no-claude' }
    if (!supportsDictation(info.claudeVersion)) return { ok: false, reason: 'claude-outdated' }
    const ids = [
      ...new Set([
        accounts.globalId(),
        accounts.primaryId(),
        ...store
          .getAccounts()
          .filter((a) => a.provider === 'claude')
          .map((a) => a.id)
      ])
    ].filter((id) => accounts.providerOf(id) === 'claude')
    const candidates = await Promise.all(
      ids.map(async (id) => ({ id, auth: accounts.authOf(id) ?? (await accounts.refreshAuth(id)) }))
    )
    const picked = pickDictationAccount(candidates)
    if (!picked.ok) return picked
    return {
      ok: true,
      launch: {
        claudePath: info.claudePath,
        env: await accounts.envFor(picked.id),
        voiceLanguage: store.getHostSettings().voiceLanguage
      }
    }
  }

  // Dictado local: un `claude` oculto con el micro de esta máquina, solo para su visor local (`voice/dictation.ts`).
  const dictation = new DictationService({
    userDataDir: paths.userDataDir,
    platform,
    ptyFactory: sys.ptyFactory,
    resolveLaunch: resolveDictationLaunch,
    treeKill: (pid) => sys.treeKill(pid),
    emitState: (status) => emit(HOST_EVENT.dictationState, status),
    emitTranscript: (transcript) => emit(HOST_EVENT.dictationTranscript, transcript)
  })

  // Salud de la máquina (`machine:health`): solo se mide con algún visor conectado (local o remoto).
  const health = new HealthMonitor({
    source: sys.createHealthSource({
      platform,
      userDataDir: paths.userDataDir,
      spacePaths: () => store.getSpaces().map((space) => space.path)
    }),
    emit: (sample) => emit(HOST_EVENT.machineHealth, sample),
    hasViewers: () => processStatus.viewers() > 0
  })

  // Disponibilidad (`machine:availability`): se lee poco (cada 15 min con algún visor) y solo en Windows.
  const fakeAvailability = options.availabilityFake ? createFakeAvailability(options.availabilityFake) : null
  const availability = new AvailabilityMonitor({
    source: sys.createAvailabilitySource({
      platform,
      userDataDir: paths.userDataDir,
      tailscale: async () => (await options.network?.()?.tailscaleAvailability()) ?? null,
      autostartEnabled: () => options.autostart?.()?.get().enabled ?? null,
      audit: (event) => options.network?.()?.recordAudit(event),
      ...(fakeAvailability ?? {})
    }),
    emit: (value) => emit(HOST_EVENT.machineAvailability, value),
    hasViewers: () => processStatus.viewers() > 0
  })

  /** `machine:rename`: el nombre nuevo, y después el aviso a los visores locales. */
  const rename = options.renameMachine
  const renameMachine = rename
    ? async (name: string): Promise<MachineIdentity> => {
        const identity = await rename(name)
        emit(HOST_EVENT.machineRenamed, identity)
        return identity
      }
    : undefined

  /** `machine:set-icon`: el icono nuevo, y después el aviso a todos los visores. */
  const setIcon = options.setMachineIcon
  const setMachineIcon = setIcon
    ? async (icon: MachineIconId | null): Promise<MachineIconChoice> => {
        const choice = await setIcon(icon)
        emit(HOST_EVENT.machineIconChanged, choice)
        return choice
      }
    : undefined

  // Copia continua en GitHub (`backup/`): con el git y la `gh` de esta máquina, sin guardar credenciales.
  const backup = new BackupService({
    git: createBackupGit({ getEnv: () => envPromise }),
    gh: createGhRepoClient({ findCli: () => githubClient.findCli(), getEnv: () => envPromise }),
    githubLogin: async () => {
      const status = await github.status()
      return status.loggedIn && status.login ? status.login : null
    },
    identity: () => options.identity?.() ?? null,
    dataDir: join(paths.userDataDir, 'backup'),
    emit: (status) => emit(HOST_EVENT.backupChanged, status)
  })

  /** ¿Lleva el MCP de Orquesta un agente de ese repo? (la cascada de ahora; sin space, el equipo). */
  const linksEnabledIn = async (projectPath: string): Promise<boolean> => {
    try {
      return (await cascade.agentDefaults({ kind: 'repo', projectPath })).resolved.linksEnabled
    } catch {
      return store.getHostSettings().agentDefaults.linksEnabled
    }
  }

  // Docs por nivel (`docs/`): nunca la carpeta de datos, la de una cuenta, `~/.claude` ni `~/.grok`.
  const docsExcluded = (): string[] => [
    paths.userDataDir,
    join(sys.homeDir, '.claude'),
    join(sys.homeDir, '.grok'),
    ...accounts.configDirs()
  ]
  const docsRoots = new DocsRoots({
    userDataDir: paths.userDataDir,
    getSpaces: () => store.getSpaces(),
    getDocsLevel: (level) => store.getDocsLevel(level),
    folderRules: () => ({ platform, homeDir: sys.homeDir, excluded: docsExcluded() })
  })
  const docs = new DocsHost({
    roots: docsRoots,
    // Assist vive dentro de `userData`: solo se prohíbe lo demás para no cerrarle su propia raíz.
    service: new DocsService({ roots: docsRoots, forbidden: () => docsExcluded().filter((d) => d !== paths.userDataDir) }),
    watcher: new DocsWatcher({ emit: (event) => emit(HOST_EVENT.docsChanged, event) }),
    getDocsLevel: (level) => store.getDocsLevel(level),
    setDocsLevel: (level, patch) => store.setDocsLevel(level, patch)
  })

  // Assist en esta máquina (si es su casa): su carpeta, su conversación del día y lo que propone y hace.
  const assistFolder = new AssistFolder(paths.userDataDir, createAssistGit(() => envPromise))
  /** La conversación nueva de Assist: su IA, su cuenta y sus archivos (sin cascada de repo). */
  async function launchAssist(config: AssistConfig, initialPrompt: string): Promise<AgentInfo> {
    const provider = config.provider
    const { accountId } = await accounts.resolveForLaunch({
      chosen: config.accountId,
      repo: assistFolder.paths.dir,
      spaceId: null,
      provider
    })
    const cliPath = cliPathOf(await getHostInfo(), provider)
    if (!cliPath) throw new Error(missingCliMessage(provider))
    const env = await accounts.envFor(accountId)
    const session = await getSessionHooks()
    const base = {
      cliPath,
      env,
      accountId,
      projectPath: assistFolder.paths.dir,
      title: ASSIST_NAME,
      titleSource: 'user' as const,
      kind: 'assist' as const,
      agentName: null,
      worktree: null,
      branch: null,
      model: config.model ?? ASSIST_FAST_MODEL[provider],
      effort: providerAcceptsEffort(provider, config.effort) ? config.effort : null,
      orchestrate: false,
      session,
      initialPrompt
    }
    let info: AgentInfo
    if (provider === 'claude') {
      // Modo de permisos `default`: lo de fuera de `notas/` pregunta aunque el usuario tenga otro por defecto.
      info = manager.launch({ ...base, permissionMode: 'default', cascade: await cascade.prepareAssist(session) })
    } else {
      await accounts.prepareLaunch(accountId, session?.providers?.[provider] ?? null, { mcp: true })
      info = manager.launch({ ...base, provider, permissionMode: null, cascade: null, instructions: null, mcp: true })
    }
    accounts.emit()
    return info
  }
  assist = new AssistService({
    store,
    manager,
    folder: assistFolder,
    accountProvider: (accountId) => accounts.providerOf(accountId),
    launch: launchAssist,
    resume: (agentId) => history.resume(agentId, 120, 32),
    archive: (agentId) => {
      try {
        history.archive(agentId)
      } catch (error) {
        console.warn('[assist] No se pudo archivar la conversación anterior:', error)
      }
    },
    emit: (state) => emit(HOST_EVENT.assistChanged, state)
  })

  const handlers = createHostHandlers({
    assist: () => assist,
    store,
    manager,
    history,
    getEnv: () => envPromise,
    getHostInfo,
    getMachineKind: () => machineKindPromise,
    accounts,
    providers,
    getSessionHooks,
    getRateLimits: () => limits.get(accounts.globalId()),
    recheckClaude,
    claudeAuthStatus: getClaudeAuthStatus,
    setup,
    servers,
    procs,
    config,
    configWatcher,
    configLevels,
    cascade,
    onHostSettingsChanged,
    requestStop: options.requestStop,
    hostStatus,
    network: () => options.network?.() ?? null,
    autostart: () => options.autostart?.() ?? null,
    renameMachine,
    setMachineIcon,
    github,
    health,
    availability,
    dictation,
    backup,
    docs,
    // Nunca la carpeta de datos (cuentas, tokens) ni la de ninguna cuenta de Claude.
    folders: new FolderBrowser({
      platform,
      homeDir: sys.homeDir,
      excluded: () => [paths.userDataDir, join(sys.homeDir, '.claude'), ...accounts.configDirs()]
    })
  })
  const { dispatch, send } = createDispatcher(handlers)

  // Las herramientas de los agentes, contra este anfitrión: mismo «Nuevo agente», misma cascada y `logs/agents.log`.
  const agentLinks = new HostAgentLinks({
    manager,
    getSpaces: () => store.getSpaces(),
    repoDefaults: async (projectPath) => (await cascade.agentDefaults({ kind: 'repo', projectPath })).resolved,
    machineDefaults: () => store.getHostSettings().agentDefaults,
    launchAgent: (request, origin) => handlers.launchAgent(request, origin),
    providerOfAccount: (accountId) => accounts.providerOf(accountId),
    machineId: () => options.identity?.()?.machineId ?? 'local',
    machineName: () => options.identity?.()?.name ?? hostname(),
    logDir: join(paths.userDataDir, 'logs'),
    subscribe: (listener) => {
      agentUpdateListeners.add(listener)
      return () => agentUpdateListeners.delete(listener)
    },
    relayList: () => {
      const relay = options.relay?.() ?? null
      return relay ? relay.relay('', 'list', {}, ASSIST_RELAY_TIMEOUT_MS) : null
    }
  })

  // Lo que Assist pide: propuestas en Foco o, con un permiso de nivel 2, hecho ya (aquí o por el relé del visor).
  const assistActions = new AssistActions({
    config: () => store.getAssist(),
    executor: createAssistExecutor({
      machineId: () => agentLinks.machineId(),
      assistAgentId: () => assist?.agentId() ?? null,
      local: {
        deliver: (agentId, text) => manager.deliverMessage(agentId, text, ASSIST_NAME),
        launch: (request, createdBy) => handlers.launchAgent(request, createdBy ? { createdBy } : {}),
        repos: () => agentLinks.repos(),
        respondRequest: (agentId, requestId, response) => manager.respondRequest(agentId, requestId, response),
        close: (agentId) => manager.close(agentId),
        resume: (agentId) => history.resume(agentId, 120, 32),
        archive: (agentId) => {
          history.archive(agentId)
        },
        rename: (agentId, title) => manager.rename(agentId, title),
        isLive: (agentId) => manager.isLive(agentId),
        seen: (agentId) => emit(HOST_EVENT.assistSeen, { agentId })
      },
      relay: (machineId, op, args) => {
        const relay = options.relay?.() ?? null
        if (!relay) throw new Error(UNREACHABLE_MESSAGE)
        return relay.relay(machineId, op, RelayArgsSchemas[op].parse(args), ASSIST_RELAY_TIMEOUT_MS)
      }
    }),
    changed: () => assist?.emit(),
    isLive: (machineId, agentId) => (machineId === agentLinks.machineId() ? manager.isLive(agentId) : null),
    log: (entry) => agentLinks.log({ agentId: assist?.agentId() ?? 'assist', ...entry })
  })
  assist.setActions(assistActions)

  /** Arranca el MCP de Orquesta en `127.0.0.1` (puerto libre). Si falla, los agentes se lanzan sin él. */
  async function startMcp(): Promise<void> {
    try {
      mcpServer = await startMcpServer({
        tokens: mcpTokens,
        tools: createLinkTools(agentLinks, { assist: assistActions }),
        version: options.appVersion
      })
    } catch (error) {
      console.error('[mcp] No se pudo arrancar el servidor MCP de Orquesta:', error)
    }
  }

  async function start(): Promise<void> {
    // Sin agentes vivos todavía: fuera los archivos por lanzamiento de la vez anterior (va antes, en la cola de
    // `launchFiles`, que cualquier lanzamiento) y los prompts de antes de la cascada.
    const clearing = Promise.all([launchFiles.clearAll(), removeLegacyPromptFiles(paths.userDataDir)])
    try {
      await store.load()
    } catch (error) {
      console.error('[app] No se pudo cargar orquesta.json:', error)
    }
    await clearing
    await startMcp()
    limits.restore(store.getAllRateLimits())
    void getHostInfo()
    void getSessionHooks()
    // Primero el sondeo y luego las cuentas: cada cuenta que se vea con sesión se consulta enseguida (`kick`).
    usagePoller.start()
    accounts.start()
    health.start()
    availability.start()
    void backup.start().catch((error) => console.error('[backup] No se pudo arrancar la copia:', error))
    // Dentro de `start()`: el primer `agentsList` de un visor ya los ve en marcha.
    await resumeAfterUpdate()
  }

  function shutdown(shutdownOptions: HostShutdownOptions = {}): Promise<void> {
    shuttingDown ??= (async () => {
      if (shutdownOptions.forUpdate) rememberLiveForUpdate()
      usage.dispose()
      usagePoller.stop()
      accounts.stop()
      health.stop()
      availability.stop()
      // Una última pasada de la copia (20 s como mucho) antes de cerrar los agentes.
      await backup.stop({ finalPassMs: FINAL_PASS_MS }).catch((error) => console.error('[backup] Error al parar la copia:', error))
      const stopping = Promise.allSettled([
        hookServer.stop(),
        configWatcher.close(),
        docs.close(),
        dictation.shutdown(),
        mcpServer?.close() ?? Promise.resolve()
      ])
      // Si se sale sin pasar por la confirmación de la ventana, no pueden quedar agentes ni servidores vivos.
      await (hasLiveWork() ? closeAll() : setup.killAll()).catch((error) =>
        console.error('[app] Error al cerrar agentes y servidores:', error)
      )
      await store.flush().catch((error) => console.error('[app] No se pudo guardar al salir:', error))
      await stopping
    })()
    return shuttingDown
  }

  function onEmit(listener: HostEmit): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /** Lo que le falta a un visor de esa terminal y, si tiene PTY, su tamaño. */
  function streamBuffer(kind: StreamKind, id: string, afterSeq?: number, epoch?: string): BufferDelta {
    if (kind === 'proc') return withSize(procs.getBuffer(id, afterSeq, epoch), procs.size(id))
    if (!manager.has(id)) return { data: '', seq: 0, epoch: '', reset: afterSeq !== 0 }
    return withSize(manager.getBuffer(id, afterSeq, epoch), manager.size(id))
  }

  return {
    paths,
    dispatch,
    send,
    onEmit,
    emit,
    streamBuffer,
    start,
    shutdown,
    hasLiveWork,
    liveWork,
    closeAll,
    releaseHeldRequests: () => manager.releaseAllRequests(),
    agentInfo: (agentId) => (manager.has(agentId) ? manager.get(agentId) : null),
    clientPrefs: store
  }
}
