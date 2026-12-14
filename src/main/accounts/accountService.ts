// Cuentas de Claude: cada una es una carpeta de configuración de Claude Code (`CLAUDE_CONFIG_DIR`).
// La cuenta 1 es el entorno heredado (nunca se mueve ni se borra); las nuevas viven en
// `<userData>/accounts/<id>/`. Orquesta nunca lee ni guarda credenciales: el inicio y el cierre de sesión
// los hace `claude` (en una terminal visible o con `claude auth logout`), y la sesión se consulta con
// `claude auth status` (solo datos de cuenta).

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { NO_ACCOUNT_WITH_SESSION_MESSAGE, resolveAccount } from '@shared/accounts'
import { DEFAULT_PROVIDER, missingCliMessage, PROVIDER_INFO } from '@shared/providers'
import type { AccountDeviceEvent, ProviderDeviceLogin, ProviderId, ProviderModelsResult } from '@shared/providers'
import type {
  AccountChoice,
  AccountCreateResult,
  AccountInfo,
  AccountRecord,
  AccountsState,
  AgentRecord,
  AuthOverrideVar,
  ClaudeAuthStatus,
  RateLimits,
  SetupTaskInfo
} from '@shared/types'
import { UNKNOWN_AUTH } from '../env/claudeAuth'
import type { Env } from '../env/shellEnv'
import type { SetupManager } from '../procs/setupTasks'
import type { ProviderRegistry } from '../providers/registry'
import type {
  ProviderAccountOptions,
  ProviderAdapter,
  ProviderAuthStatus,
  ProviderLoginWatcher,
  ProviderModelList,
  ProviderSessionFiles
} from '../providers/types'
import { isInside } from '../stats/transcriptUsage'
import type { AppStore } from '../store/appStore'
import { authOverrides, multiAccountVersionWarning } from './accountEnv'

/** Comprobación periódica (prudente) de la sesión de cada cuenta. */
export const AUTH_REFRESH_MS = 15 * 60_000

export const PRIMARY_NOT_REMOVABLE_MESSAGE = 'La cuenta principal no se puede quitar.'
export const ACCOUNT_NOT_FOUND_MESSAGE = 'Esa cuenta no existe.'
export const ACCOUNT_OTHER_PROVIDER_MESSAGE = 'Esa cuenta es de otro proveedor.'
export const AGENT_ACCOUNT_MISSING_MESSAGE = 'La cuenta de este agente ya no existe. Archívalo.'
export const NO_CLAUDE_MESSAGE = 'No se encontró el ejecutable de claude. Instala Claude Code y reinicia Orquesta.'

export interface AccountServiceDeps {
  store: Pick<
    AppStore,
    | 'getAccounts'
    | 'getAccount'
    | 'getPrimaryAccount'
    | 'addAccount'
    | 'renameAccount'
    | 'removeAccount'
    | 'getDefaultAccountId'
    | 'setDefaultAccountId'
    | 'getSpaceAccounts'
    | 'setSpaceAccount'
    | 'getRepoAccounts'
    | 'getRepoAccount'
    | 'setRepoAccount'
    | 'getAgents'
  >
  /** Carpeta de datos de la app: las cuentas nuevas van en `<userData>/accounts/<id>`. */
  userDataDir: string
  /** Carpeta de configuración de la cuenta 1 (`CLAUDE_CONFIG_DIR` heredado o `~/.claude`). */
  inheritedConfigDir: string
  platform: NodeJS.Platform
  /** Entorno heredado (PATH resuelto). */
  getEnv(): Promise<Env>
  /** CLI encontrada de ese proveedor, o null. */
  getCliPath(provider: ProviderId): Promise<string | null>
  /** Salida de `--version` de la CLI de ese proveedor, o null. */
  getCliVersion(provider: ProviderId): Promise<string | null>
  /** Adaptadores: entorno de cada cuenta, estado de su sesión, inicio y cierre (`claude auth …` en Claude). */
  providers: Pick<ProviderRegistry, 'get'>
  /** Tareas de inicio de sesión (terminal visible), una por cuenta. */
  setup: Pick<SetupManager, 'run' | 'get' | 'stop'>
  /** Cuentas de los agentes vivos de la sesión (null = registro sin cuenta: la 1). */
  liveAgentAccounts(): (string | null)[]
  /** Últimos límites de una cuenta (sin ventanas vencidas); null si nunca llegaron. */
  limits(accountId: string): RateLimits | null
  emitChanged(state: AccountsState): void
  /** Se vio por primera vez con sesión (al arrancar o tras iniciarla): p. ej. para consultar ya sus límites. */
  onLoggedIn?(accountId: string): void
  /** Se cerró su sesión desde Orquesta. */
  onLoggedOut?(accountId: string): void
  /** Se quitó la cuenta (soltar sus límites, su sondeo…). */
  onRemoved?(accountId: string): void
  /** Código y página del inicio de sesión (código de dispositivo) de una cuenta, en cuanto salen (`account:device`). */
  emitDevice?(event: AccountDeviceEvent): void
  newId?: () => string
  now?: () => Date
  authRefreshMs?: number
}

export class AccountService {
  private readonly auth = new Map<string, ClaudeAuthStatus>()
  private readonly checking = new Map<string, Promise<ClaudeAuthStatus>>()
  private readonly removing = new Set<string>()
  /** Código y página del inicio de sesión en marcha de cada cuenta (proveedores con código de dispositivo). */
  private readonly devices = new Map<string, AccountDeviceEvent>()
  private overrides: AuthOverrideVar[] = []
  private versionWarning: string | null = null
  /** Última comprobación del entorno y de la versión (crear o iniciar sesión la esperan). */
  private environment: Promise<void> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly newId: () => string
  private readonly now: () => Date

  constructor(private readonly deps: AccountServiceDeps) {
    this.newId = deps.newId ?? randomUUID
    this.now = deps.now ?? (() => new Date())
  }

  /** Comprueba el entorno y la sesión de todas las cuentas, y luego cada `AUTH_REFRESH_MS`. */
  start(): void {
    if (this.timer) return
    void this.refreshEnvironment()
    void this.refreshAll()
    this.timer = setInterval(() => void this.refreshAll(), this.deps.authRefreshMs ?? AUTH_REFRESH_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Variables de la shell que mandan sobre la sesión y aviso de versión (al arrancar y al volver a buscar `claude`). */
  refreshEnvironment(): Promise<void> {
    this.environment = this.checkEnvironment().catch((error) => {
      console.warn('[accounts] No se pudo comprobar el entorno:', error)
    })
    return this.environment
  }

  private async checkEnvironment(): Promise<void> {
    // Variables y aviso de versión de Claude Code (los únicos que hay por ahora).
    const [env, version] = await Promise.all([
      this.deps.getEnv(),
      this.deps.getCliVersion(DEFAULT_PROVIDER).catch(() => null)
    ])
    const overrides = authOverrides(env, this.deps.platform)
    const warning = multiAccountVersionWarning(this.deps.platform, version)
    if (overrides.join() === this.overrides.join() && warning === this.versionWarning) return
    this.overrides = overrides
    this.versionWarning = warning
    this.emit()
  }

  // ── Consultas ──

  primaryId(): string {
    return this.deps.store.getPrimaryAccount().id
  }

  /** La cuenta global (la última de la cascada). */
  globalId(): string {
    return this.deps.store.getDefaultAccountId()
  }

  /** Cuenta de un agente: la de su registro o, si es anterior a las cuentas, la 1. */
  accountIdOf(record: Pick<AgentRecord, 'accountId'>): string {
    return record.accountId ?? this.primaryId()
  }

  /**
   * Carpeta de configuración de una cuenta (null/omitida = la 1). null si la cuenta no existe: quien lee
   * archivos con ella no debe leer nada.
   */
  configDirOf(accountId: string | null | undefined): string | null {
    const account = accountId ? this.deps.store.getAccount(accountId) : this.deps.store.getPrimaryAccount()
    if (!account) return null
    return account.configDir ?? this.deps.inheritedConfigDir
  }

  /** `<carpeta de la cuenta>/projects` (transcripts); null si la cuenta no existe. */
  projectsDirOf(accountId: string | null | undefined): string | null {
    const dir = this.configDirOf(accountId)
    return dir === null ? null : join(dir, 'projects')
  }

  /** Carpeta raíz de las cuentas de Orquesta. */
  accountsRoot(): string {
    return join(this.deps.userDataDir, 'accounts')
  }

  /** Carpetas de configuración de todas las cuentas (la heredada incluida) y la raíz de las cuentas. */
  configDirs(): string[] {
    const dirs = this.deps.store.getAccounts().map((a) => a.configDir ?? this.deps.inheritedConfigDir)
    return [...new Set([...dirs, this.accountsRoot()])]
  }

  /** Entorno de una cuenta: la 1, el heredado tal cual; las demás, con su `CLAUDE_CONFIG_DIR`. */
  async envFor(accountId: string): Promise<Env> {
    const account = this.require(accountId)
    return this.adapterOf(account).accountEnv(await this.deps.getEnv(), account.configDir, this.deps.platform)
  }

  /** Cuenta y entorno de un agente guardado, para reanudarlo con la misma carpeta. */
  async agentAccount(record: Pick<AgentRecord, 'accountId'>): Promise<{ accountId: string; env: Env }> {
    const accountId = this.accountIdOf(record)
    if (!this.deps.store.getAccount(accountId)) throw new Error(AGENT_ACCOUNT_MISSING_MESSAGE)
    return { accountId, env: await this.envFor(accountId) }
  }

  /** Sesión conocida de una cuenta (null = aún no comprobada). */
  authOf(accountId: string): ClaudeAuthStatus | null {
    const status = this.auth.get(accountId)
    return status ? { ...status } : null
  }

  /** Cuentas con sesión iniciada confirmada (de ese proveedor, si se indica), en el orden de la lista. */
  loggedInIds(provider?: ProviderId): string[] {
    return this.deps.store
      .getAccounts()
      .filter((a) => (!provider || a.provider === provider) && this.auth.get(a.id)?.loggedIn === true)
      .map((a) => a.id)
  }

  /** Proveedor de una cuenta; null si no existe. */
  providerOf(accountId: string): ProviderId | null {
    return this.deps.store.getAccount(accountId)?.provider ?? null
  }

  /**
   * Deja en la carpeta de la cuenta lo que necesitan sus agentes antes de lanzarse (en Grok, los hooks y la status line
   * de Orquesta en su `GROK_HOME`). Nada en los proveedores que lo pasan todo por argumentos.
   */
  async prepareLaunch(
    accountId: string,
    session: ProviderSessionFiles | null,
    options?: ProviderAccountOptions
  ): Promise<void> {
    const account = this.require(accountId)
    const adapter = this.adapterOf(account)
    if (!adapter.prepareAccount || account.configDir === null) return
    await fs.mkdir(account.configDir, { recursive: true, mode: 0o700 })
    await adapter.prepareAccount(account.configDir, session, options)
  }

  /** Cuentas, global, fijadas por space y repo, y avisos. Sin rutas. */
  state(): AccountsState {
    const records = this.deps.store.getAccounts()
    const primaryId = this.primaryId()
    const counts = new Map<string, number>()
    for (const agent of this.deps.store.getAgents()) {
      const id = agent.accountId ?? primaryId
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return {
      accounts: records.map((a) => this.info(a, counts.get(a.id) ?? 0)),
      defaultAccountId: this.globalId(),
      spaceAccounts: this.deps.store.getSpaceAccounts(),
      repoAccounts: this.deps.store.getRepoAccounts(),
      authOverrides: [...this.overrides],
      versionWarning: this.versionWarning
    }
  }

  private info(account: AccountRecord, agents: number): AccountInfo {
    return {
      id: account.id,
      name: account.name,
      provider: account.provider,
      primary: account.configDir === null,
      auth: this.authOf(account.id),
      limits: this.deps.limits(account.id),
      agents,
      login: this.deps.setup.get('login', account.id),
      ...(this.adapterOf(account).info.capabilities.login === 'device-code'
        ? { device: deviceOf(this.devices.get(account.id)) }
        : {})
    }
  }

  /** Avisa al renderer (tras un cambio que no pasa por aquí: límites, agentes nuevos u olvidados…). */
  emit(): void {
    try {
      this.deps.emitChanged(this.state())
    } catch (error) {
      console.error('[accounts] No se pudo avisar del cambio:', error)
    }
  }

  // ── Sesión ──

  /** `claude auth status` con la carpeta de la cuenta. Dos llamadas a la vez comparten la consulta. */
  refreshAuth(accountId: string): Promise<ClaudeAuthStatus> {
    const pending = this.checking.get(accountId)
    if (pending) return pending
    const run = (async (): Promise<ClaudeAuthStatus> => {
      let status: ClaudeAuthStatus
      try {
        const account = this.require(accountId)
        const cliPath = await this.deps.getCliPath(account.provider)
        status = cliPath
          ? toAccountAuth(await this.adapterOf(account).authStatus(cliPath, await this.envFor(accountId)))
          : { ...UNKNOWN_AUTH }
      } catch {
        status = { ...UNKNOWN_AUTH }
      }
      // Se quitó mientras tanto: no se guarda nada.
      if (!this.deps.store.getAccount(accountId)) return status
      const before = this.auth.get(accountId)
      this.auth.set(accountId, status)
      if (!before || !sameAuth(before, status)) this.emit()
      if (status.loggedIn === true && before?.loggedIn !== true) this.deps.onLoggedIn?.(accountId)
      return { ...status }
    })().finally(() => this.checking.delete(accountId))
    this.checking.set(accountId, run)
    return run
  }

  async refreshAll(): Promise<void> {
    await Promise.all(this.deps.store.getAccounts().map((a) => this.refreshAuth(a.id)))
  }

  /** Para la cascada: las cuentas nunca comprobadas (o comprobándose) se esperan. */
  private async ensureChecked(): Promise<void> {
    const pending = this.deps.store
      .getAccounts()
      .filter((a) => !this.auth.has(a.id) || this.checking.has(a.id))
      .map((a) => this.refreshAuth(a.id))
    await Promise.all(pending)
  }

  /**
   * Cuenta de un agente nuevo: elegida > la del repo > la del space > la global, solo entre cuentas con
   * sesión (ver `resolveAccount`). Lanza con un mensaje claro si no hay ninguna.
   */
  async resolveForLaunch(input: {
    chosen?: string | null
    repo: string
    spaceId: string | null
    /**
     * Solo cuentas de ese proveedor; una elegida de otro proveedor es un error. Omitido: entre todas, y la cuenta que
     * salga decide el proveedor del agente (el lanzamiento con un clic no lo manda).
     */
    provider?: ProviderId
  }): Promise<AccountChoice> {
    const provider = input.provider ?? null
    if (input.chosen) {
      const chosen = this.deps.store.getAccount(input.chosen)
      if (!chosen) throw new Error(ACCOUNT_NOT_FOUND_MESSAGE)
      if (provider && chosen.provider !== provider) throw new Error(ACCOUNT_OTHER_PROVIDER_MESSAGE)
    }
    await this.ensureChecked()
    const choice = this.cascade(input.chosen ?? null, input.repo, input.spaceId, provider)
    if (!choice) throw new Error(noAccountWithSessionMessage(provider ?? DEFAULT_PROVIDER))
    return choice
  }

  /** La cuenta que tocaría ahora en ese repo, sin esperar a comprobar sesiones (para mostrar, no para lanzar). */
  peekForRepo(repo: string, spaceId: string | null): string {
    return this.cascade(null, repo, spaceId, null)?.accountId ?? this.globalId()
  }

  /** La cascada entre las cuentas de ese proveedor (las fijadas de otro se saltan); con null, entre todas. */
  private cascade(
    chosen: string | null,
    repo: string,
    spaceId: string | null,
    provider: ProviderId | null
  ): AccountChoice | null {
    return resolveAccount({
      accounts: this.deps.store
        .getAccounts()
        .filter((a) => provider === null || a.provider === provider)
        .map((a) => ({ id: a.id, loggedIn: this.auth.get(a.id)?.loggedIn ?? null })),
      chosen,
      repo: this.deps.store.getRepoAccount(repo),
      space: spaceId ? (this.deps.store.getSpaceAccounts()[spaceId] ?? null) : null,
      global: this.globalId()
    })
  }

  // ── Cambios ──

  /** Crea la cuenta (carpeta propia) de ese proveedor y lanza su inicio de sesión en una terminal visible. */
  async create(name: string, cols: number, rows: number, provider: ProviderId = DEFAULT_PROVIDER): Promise<AccountCreateResult> {
    if (provider === 'claude') await this.assertMultiAccountAllowed()
    if (!(await this.deps.getCliPath(provider))) throw new Error(provider === 'claude' ? NO_CLAUDE_MESSAGE : missingCliMessage(provider))
    const id = this.newId()
    const configDir = join(this.accountsRoot(), id)
    await fs.mkdir(configDir, { recursive: true, mode: 0o700 })
    this.deps.store.addAccount({ id, name, provider, configDir, createdAt: this.now().toISOString() })
    this.emit()
    const login = await this.login(id, cols, rows)
    return { account: this.info(this.require(id), 0), login }
  }

  /**
   * `provider:models`: los modelos de su CLI con esa cuenta (null = la global si es de ese proveedor o, si no, la primera
   * suya). Lanza si la cuenta no existe o es de otro proveedor; lo que falle de la CLI va en `error`.
   */
  async models(provider: ProviderId, accountId: string | null): Promise<ProviderModelsResult> {
    const result = (error: string | null, list?: ProviderModelList): ProviderModelsResult => ({
      provider,
      models: list?.models ?? [],
      defaultModel: list?.defaultModel ?? null,
      loggedIn: list?.loggedIn ?? null,
      error
    })
    const adapter = this.deps.providers.get(provider)
    if (!adapter.listModels) return result('Este proveedor no tiene lista de modelos.')
    let account: AccountRecord | undefined
    if (accountId) {
      account = this.require(accountId)
      if (account.provider !== provider) throw new Error(ACCOUNT_OTHER_PROVIDER_MESSAGE)
    } else {
      const global = this.deps.store.getAccount(this.globalId())
      account = global?.provider === provider ? global : this.deps.store.getAccounts().find((a) => a.provider === provider)
    }
    if (!account) return result(`No hay ninguna cuenta de ${PROVIDER_INFO[provider].name}.`)
    const cliPath = await this.deps.getCliPath(provider)
    if (!cliPath) return result(missingCliMessage(provider))
    try {
      const list = await adapter.listModels(cliPath, await this.envFor(account.id))
      return result(list.models.length > 0 ? null : 'La CLI no dio ningún modelo.', list)
    } catch (error) {
      console.warn('[accounts] No se pudo leer la lista de modelos:', error)
      return result('No se pudo leer la lista de modelos.')
    }
  }

  rename(accountId: string, name: string): AccountsState {
    if (!this.deps.store.renameAccount(accountId, name)) throw new Error(ACCOUNT_NOT_FOUND_MESSAGE)
    this.emit()
    return this.state()
  }

  /**
   * Quita la cuenta: nunca la 1 ni una que use algún agente (vivo o guardado, también archivado). Cierra su
   * sesión con `claude auth logout` (si falla, sigue: su carpeta se borra igual) y borra su carpeta, solo si
   * su ruta real está dentro de `<userData>/accounts/`.
   */
  async remove(accountId: string): Promise<AccountsState> {
    const account = this.require(accountId)
    if (account.configDir === null) throw new Error(PRIMARY_NOT_REMOVABLE_MESSAGE)
    if (this.removing.has(accountId)) throw new Error('Ya se está quitando esa cuenta.')
    const primaryId = this.primaryId()
    const live = this.deps.liveAgentAccounts().filter((id) => (id ?? primaryId) === accountId).length
    if (live > 0) throw new Error('Hay agentes en marcha con esta cuenta. Ciérralos antes de quitarla.')
    const saved = this.deps.store.getAgents().filter((r) => (r.accountId ?? primaryId) === accountId).length
    if (saved > 0) {
      const what = saved === 1 ? 'Hay 1 agente guardado' : `Hay ${saved} agentes guardados`
      throw new Error(`${what} (dormidos o archivados) con esta cuenta. Elimínalos antes de quitarla.`)
    }
    this.removing.add(accountId)
    try {
      await this.deps.setup.stop('login', accountId)
      await this.logoutQuietly(accountId)
      await this.removeFolder(account.configDir)
      this.deps.store.removeAccount(accountId)
      this.auth.delete(accountId)
      this.deps.onRemoved?.(accountId)
    } finally {
      this.removing.delete(accountId)
    }
    this.emit()
    return this.state()
  }

  /** `claude auth login` de la cuenta en una terminal visible; al terminar se vuelve a comprobar su sesión. */
  async login(accountId: string, cols: number, rows: number): Promise<SetupTaskInfo> {
    const account = this.require(accountId)
    if (account.configDir !== null) {
      if (account.provider === 'claude') await this.assertMultiAccountAllowed()
      // Por si se borró a mano: la CLI la necesita para guardar su sesión.
      await fs.mkdir(account.configDir, { recursive: true, mode: 0o700 })
    }
    const env = await this.envFor(accountId)
    // El comando lo da el adaptador de su proveedor (lanza si no está su CLI); la tarea sigue siendo `login`.
    const adapter = this.adapterOf(account)
    const cliPath = await this.deps.getCliPath(account.provider)
    const command = adapter.loginCommand(cliPath, this.deps.platform, env['ComSpec'] ?? env['COMSPEC'])
    // Código de dispositivo (Grok): la página y el código salen en su terminal; se mandan al visor en cuanto aparecen.
    const running = this.deps.setup.get('login', accountId)?.status === 'running'
    const watcher = running ? null : (adapter.loginWatcher?.() ?? null)
    if (watcher) this.devices.delete(accountId)
    const info = await this.deps.setup.run('login', cols, rows, {
      accountId,
      env,
      command,
      ...(watcher ? { onData: (chunk: string) => this.onLoginOutput(account, watcher, chunk) } : {}),
      // Al terminar se vuelve a comprobar la sesión (y se avisa: la tarea terminó aunque la sesión no cambie).
      onExit: () => {
        this.devices.delete(accountId)
        void this.refreshAuth(accountId).then(() => this.emit())
      }
    })
    this.emit()
    return info
  }

  /** `claude auth logout` de la cuenta y nueva comprobación de su sesión. */
  async logout(accountId: string): Promise<AccountsState> {
    const account = this.require(accountId)
    const cliPath = await this.deps.getCliPath(account.provider)
    if (!cliPath) throw new Error(NO_CLAUDE_MESSAGE)
    await this.adapterOf(account).logoutCommand(cliPath, await this.envFor(accountId))
    await this.refreshAuth(accountId)
    this.deps.onLoggedOut?.(accountId)
    this.emit()
    return this.state()
  }

  setDefault(accountId: string): AccountsState {
    this.require(accountId)
    this.deps.store.setDefaultAccountId(accountId)
    this.emit()
    return this.state()
  }

  /** Cuenta de un space (null la quita). Solo afecta a los agentes nuevos. */
  setSpace(spaceId: string, accountId: string | null): AccountsState {
    if (accountId !== null) this.require(accountId)
    this.deps.store.setSpaceAccount(spaceId, accountId)
    this.emit()
    return this.state()
  }

  /** Cuenta de un repo ya comprobado por quien llama (null la quita). Solo afecta a los agentes nuevos. */
  setRepo(repo: string, accountId: string | null): AccountsState {
    if (accountId !== null) this.require(accountId)
    this.deps.store.setRepoAccount(repo, accountId)
    this.emit()
    return this.state()
  }

  // ── Interno ──

  /** Salida del inicio de sesión: la página y el código, en cuanto cambian (nada más sale de aquí). */
  private onLoginOutput(account: AccountRecord, watcher: ProviderLoginWatcher, chunk: string): void {
    const found = watcher.push(chunk)
    // La tarea ya está apuntada: la salida llega después de lanzarla.
    const taskId = this.deps.setup.get('login', account.id)?.id
    if (!found || !taskId || !this.deps.store.getAccount(account.id)) return
    const event: AccountDeviceEvent = { taskId, accountId: account.id, provider: account.provider, ...found }
    this.devices.set(account.id, event)
    try {
      this.deps.emitDevice?.({ ...event })
    } catch (error) {
      console.error('[accounts] No se pudo avisar del código de inicio de sesión:', error)
    }
    this.emit()
  }

  /** Adaptador del proveedor de la cuenta. */
  private adapterOf(account: AccountRecord): ProviderAdapter {
    return this.deps.providers.get(account.provider)
  }

  private require(accountId: string): AccountRecord {
    const account = this.deps.store.getAccount(accountId)
    if (!account) throw new Error(ACCOUNT_NOT_FOUND_MESSAGE)
    return account
  }

  /** En macOS con un Claude Code antiguo, otra cuenta pisaría la sesión de la 1 en el Llavero: no se deja. */
  private async assertMultiAccountAllowed(): Promise<void> {
    await (this.environment ?? this.refreshEnvironment())
    if (this.versionWarning) throw new Error(this.versionWarning)
  }

  private async logoutQuietly(accountId: string): Promise<void> {
    if (this.auth.get(accountId)?.loggedIn === false) return
    try {
      const account = this.require(accountId)
      const cliPath = await this.deps.getCliPath(account.provider)
      if (cliPath) await this.adapterOf(account).logoutCommand(cliPath, await this.envFor(accountId))
    } catch (error) {
      console.warn('[accounts] No se pudo cerrar la sesión de la cuenta antes de quitarla:', error)
    }
  }

  /** Borra la carpeta de la cuenta, solo si su ruta real está dentro de `<userData>/accounts/`. */
  private async removeFolder(configDir: string): Promise<void> {
    let realRoot: string
    let realDir: string
    try {
      realRoot = await fs.realpath(this.accountsRoot())
      realDir = await fs.realpath(configDir)
    } catch {
      return // no existe (o no existe la raíz): nada que borrar
    }
    if (!isInside(realRoot, realDir, this.deps.platform)) {
      console.warn('[accounts] La carpeta de la cuenta no está dentro de las cuentas de Orquesta: no se borra.')
      return
    }
    await fs.rm(realDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  }
}

/** Código y página de un inicio de sesión para `AccountInfo.device` (null si no hay). */
function deviceOf(event: AccountDeviceEvent | undefined): ProviderDeviceLogin | null {
  return event ? { code: event.code, url: event.url } : null
}

/** Sin ninguna cuenta con sesión de ese proveedor para lanzar. */
export function noAccountWithSessionMessage(provider: ProviderId): string {
  if (provider === DEFAULT_PROVIDER) return NO_ACCOUNT_WITH_SESSION_MESSAGE
  return `Ninguna cuenta de ${PROVIDER_INFO[provider].name} tiene la sesión iniciada. Inicia sesión en una (en «Cuentas») y vuelve a intentarlo.`
}

/** Sesión tal como la guarda y la enseña Orquesta: lo que el proveedor no sepa, a null. */
function toAccountAuth(status: ProviderAuthStatus): ClaudeAuthStatus {
  return {
    loggedIn: status.loggedIn,
    method: status.method ?? null,
    email: status.email ?? null,
    plan: status.plan ?? null,
    orgName: status.orgName ?? null
  }
}

function sameAuth(a: ClaudeAuthStatus, b: ClaudeAuthStatus): boolean {
  return a.loggedIn === b.loggedIn && a.method === b.method && a.email === b.email && a.plan === b.plan && a.orgName === b.orgName
}
