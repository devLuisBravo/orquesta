import { spawn } from 'node:child_process'
import { existsSync, promises as fs, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, nativeTheme, session, shell } from 'electron'
import treeKill from 'tree-kill'
import { EVENT } from '@shared/ipc'
import type { EventContract } from '@shared/ipc'
import type { AccountsState, ClaudeAuthStatus, HostInfo, Platform } from '@shared/types'
import { inheritedConfigDir } from './accounts/accountEnv'
import { AccountService } from './accounts/accountService'
import { AgentHistory } from './agents/agentHistory'
import { expiryOf } from './agents/transcriptExpiry'
import { AgentManager, buildPtyEnv } from './agents/agentManager'
import { InstructionsFile } from './agents/orchestrator'
import type { AgentSessionHooks } from './agents/agentManager'
import { unixProcessOps, windowsProcessOps } from './agents/processTree'
import { createSubagentFiles } from './agents/subagents'
import { currentBranch } from './agents/worktree'
import { ConfigService } from './config/configService'
import { ConfigWatcher } from './config/configWatcher'
import { claudeAuthLogout, claudeAuthStatus } from './env/claudeAuth'
import { claudeVersion, findClaude } from './env/claudeBin'
import { cleanEnv, resolveShellEnv } from './env/shellEnv'
import type { Env } from './env/shellEnv'
import { createHookRouter } from './hooks/hookRouter'
import { HookServer } from './hooks/hookServer'
import type { HookPayload } from './hooks/payload'
import { findNode, writeSessionFiles, writeSessionSettings } from './hooks/sessionSettings'
import type { SessionFiles } from './hooks/sessionSettings'
import { permissionHookFiles, userHasPermissionHooks } from './hooks/userPermissionHooks'
import { registerIpc } from './ipc'
import { appUserModelId, Notifier } from './notify'
import { ensureStartMenuShortcut } from './startMenu'
import { ProcRunner } from './procs/procRunner'
import { SetupManager } from './procs/setupTasks'
import { nodePtyFactory } from './pty/ptyFactory'
import { ServerManager, STOP_ALL_TIMEOUT_MS } from './servers/serverManager'
import { findRegisteredRepo } from './spaces/scanRepos'
import { AccountLimits } from './stats/accountLimits'
import { UsageTracker } from './stats/transcriptUsage'
import { probeUsage, UsagePoller } from './stats/usageProbe'
import { AppStore, nativeThemeSource } from './store/appStore'
import { parseReleasesRepo, UpdateChecker } from './updates/updateChecker'
import { UpdateInstaller } from './updates/updateInstaller'
import type { DownloadResponse } from './updates/updateInstaller'

let mainWindow: BrowserWindow | null = null
let quitting = false
let flushed = false

const store = new AppStore(app.getPath('userData'))
const envPromise: Promise<Env> = resolveShellEnv()
let hostInfoPromise: Promise<HostInfo> | null = null

function platformName(): Platform {
  const p = process.platform
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
}

/** Se resuelve una vez; si no se encontró claude, se vuelve a buscar en la siguiente llamada. */
function getHostInfo(): Promise<HostInfo> {
  if (!hostInfoPromise) {
    hostInfoPromise = (async () => {
      const env = await envPromise
      const claudePath = await findClaude(env)
      const version = claudePath ? await claudeVersion(claudePath, env) : null
      const info: HostInfo = {
        platform: platformName(),
        appVersion: app.getVersion(),
        claudePath,
        claudeVersion: version
      }
      if (!claudePath) hostInfoPromise = null
      return info
    })()
  }
  return hostInfoPromise
}

/** Vacía la caché y vuelve a buscar `claude` (también en `~/.local/bin`), p. ej. tras instalarlo. */
async function recheckClaude(): Promise<HostInfo> {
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

function send<C extends keyof EventContract>(channel: C, payload: EventContract[C]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

const notifier = new Notifier({
  getWindow: () => mainWindow,
  focusAgent: (agentId) => send(EVENT.focusAgent, agentId)
})

// Transcripts: solo dentro de `<carpeta de la cuenta del agente>/projects` (la 1: `CLAUDE_CONFIG_DIR` o `~/.claude`).
const usage = new UsageTracker({
  projectsDir: (agentId) => accounts.projectsDirOf(manager.accountIdOf(agentId)),
  onUpdate: (agentId, tokens) => manager.setTokens(agentId, tokens)
})
// Límites de 5 h y 7 d por cuenta. Se guardan en `orquesta.json` para verlos al arrancar, antes de que responda
// ningún agente.
const limits = new AccountLimits({ onPersist: (accountId, value) => store.setRateLimits(accountId, value) })

/** Cambiaron los límites visibles de una cuenta: lista de cuentas y, si es la global, el canal antiguo. */
function onLimitsChanged(accountId: string): void {
  accounts.emit()
  if (accountId === accounts.globalId()) send(EVENT.rateLimits, limits.get(accountId))
}

// Sin status line, los límites salen de `claude -p /usage` (local, sin modelo) con la carpeta de cada cuenta con
// sesión, de una en una, en una carpeta vacía de la app.
const usagePoller = new UsagePoller({
  accounts: () => accounts.loggedInIds(),
  probe: async (accountId) => {
    const { claudePath } = await getHostInfo()
    if (!claudePath) return null
    const cwd = join(app.getPath('userData'), 'usage-probe')
    await fs.mkdir(cwd, { recursive: true })
    return probeUsage(claudePath, buildPtyEnv(await accounts.envFor(accountId)), cwd)
  },
  apply: (accountId, windows) => {
    if (limits.update(accountId, windows)) onLimitsChanged(accountId)
  },
  lastStatusLineMs: (accountId) => limits.lastStatusLineMs(accountId),
  knownResets: (accountId) => limits.knownResets(accountId)
})

async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch {
    return false
  }
}

const manager: AgentManager = new AgentManager({
  ptyFactory: nodePtyFactory,
  platform: process.platform,
  persist: (record) => store.upsertAgent(record),
  emitData: (event) => send(EVENT.agentData, event),
  emitUpdate: (info) => send(EVENT.agentUpdate, info),
  emitAlert: (alert) => {
    send(EVENT.agentAlert, alert)
    try {
      notifier.alert(manager.get(alert.agentId), alert.kind)
    } catch (error) {
      console.error('[notify] No se pudo mostrar el aviso:', error)
    }
  },
  onRemoved: (id) => {
    usage.forget(id)
    limits.forgetAgent(id)
  },
  pathExists,
  currentBranch: async (dir) => currentBranch(dir, await envPromise),
  processOps: process.platform === 'win32' ? windowsProcessOps : null,
  // Subagentes: solo archivos dentro de los `projects` de la cuenta del agente.
  subagentFilesFor: (record) => {
    const dir = accounts.projectsDirOf(record.accountId)
    return dir === null ? null : createSubagentFiles(() => dir)
  },
  agentDefaults: () => store.getHostSettings().agentDefaults,
  instructionsFile: new InstructionsFile(app.getPath('userData'))
})

const history = new AgentHistory({
  manager,
  store,
  getEnv: () => envPromise,
  getAgentAccount: (record) => accounts.agentAccount(record),
  getClaudePath: async () => (await getHostInfo()).claudePath,
  getExpiry: (record) => expiryOf(record, accounts.configDirOf(record.accountId)),
  getSessionHooks: () => getSessionHooks(),
  pathExists
})

const procs = new ProcRunner({
  ptyFactory: nodePtyFactory,
  emitData: (event) => send(EVENT.procData, event)
})

const setup = new SetupManager({
  procs,
  platform: process.platform,
  homeDir: homedir(),
  getEnv: () => envPromise,
  getClaudePath: async () => (await getHostInfo()).claudePath,
  emitUpdate: (info) => send(EVENT.setupUpdate, info)
})

let lastGlobalAccountId: string | null = null

// Cuentas de Claude: cada una es una carpeta de configuración (`CLAUDE_CONFIG_DIR`); la 1 es el entorno heredado.
const accounts: AccountService = new AccountService({
  store,
  userDataDir: app.getPath('userData'),
  inheritedConfigDir: inheritedConfigDir(cleanEnv(process.env)),
  platform: process.platform,
  getEnv: () => envPromise,
  getClaudePath: async () => (await getHostInfo()).claudePath,
  getClaudeVersion: async () => (await getHostInfo()).claudeVersion,
  authStatus: (claudePath, env) => claudeAuthStatus(claudePath, buildPtyEnv(env)),
  logout: (claudePath, env) => claudeAuthLogout(claudePath, buildPtyEnv(env)),
  setup,
  liveAgentAccounts: () => manager.liveAgents().map((r) => r.accountId ?? null),
  limits: (accountId) => limits.find(accountId),
  emitChanged: (state: AccountsState) => {
    send(EVENT.accountsChanged, state)
    // Canal antiguo (una sola cuenta): si cambia la global, sus límites son otros.
    if (lastGlobalAccountId !== null && lastGlobalAccountId !== state.defaultAccountId) {
      send(EVENT.rateLimits, limits.get(state.defaultAccountId))
    }
    lastGlobalAccountId = state.defaultAccountId
  },
  onLoggedIn: () => usagePoller.kick(),
  onLoggedOut: (accountId) => usagePoller.forget(accountId),
  onRemoved: (accountId) => {
    limits.forgetAccount(accountId)
    usagePoller.forget(accountId)
  }
})

const servers = new ServerManager({
  procs,
  platform: process.platform,
  getServers: () => store.getServers(),
  setServers: (list) => store.setServers(list),
  findRepo: (projectPath) => findRegisteredRepo(projectPath, store.getSpaces()),
  getEnv: () => envPromise,
  emitUpdate: (info) => send(EVENT.serverUpdate, info),
  emitRemoved: (id) => send(EVENT.serverRemoved, id),
  processOps: process.platform === 'win32' ? windowsProcessOps : unixProcessOps,
  treeKill: (pid) =>
    new Promise<void>((resolve, reject) => treeKill(pid, (error) => (error ? reject(error) : resolve())))
})

// Fase 4: archivos de configuración de Claude Code de los repos. Nunca `~/.claude`, `CLAUDE_CONFIG_DIR` ni la
// carpeta de ninguna cuenta (la lista se consulta en cada operación: las cuentas cambian con la app abierta).
const configWatcher = new ConfigWatcher({ emit: (event) => send(EVENT.configChanged, event) })
const config = new ConfigService({
  getDisabledHooks: () => store.getDisabledHooks(),
  setDisabledHooks: (list) => store.setDisabledHooks(list),
  forbiddenDirs: () => [
    join(homedir(), '.claude'),
    ...(process.env['CLAUDE_CONFIG_DIR'] ? [process.env['CLAUDE_CONFIG_DIR']] : []),
    ...accounts.configDirs()
  ]
})

/** `orquesta.releasesRepo` del package.json de la app (va en el asar). null = sin aviso de versiones. */
function readReleasesRepo(): string | null {
  try {
    return parseReleasesRepo(JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')))
  } catch (error) {
    console.warn('[updates] No se pudo leer package.json:', error)
    return null
  }
}

const updates = new UpdateChecker({
  releasesRepo: readReleasesRepo(),
  currentVersion: app.getVersion(),
  platform: process.platform,
  fetch: (url, init) => fetch(url, init),
  isAutoEnabled: () => store.getClientPrefs().checkUpdates,
  emitAvailable: (result) => send(EVENT.updateAvailable, result),
  openExternal: (url) => shell.openExternal(url),
  canInstall: (update) => installer.canInstall(update)
})

const installer: UpdateInstaller = new UpdateInstaller({
  isPackaged: app.isPackaged,
  platform: process.platform,
  execPath: process.execPath,
  exists: existsSync,
  argv: process.argv,
  pid: process.pid,
  tmpDir: tmpdir(),
  systemRoot: process.env['SystemRoot'] ?? 'C:\\Windows',
  lastCheck: () => updates.lastResult,
  fetch: async (url, init): Promise<DownloadResponse> => {
    const r = await fetch(url, init)
    // El `body` de Node (ReadableStream web) se puede recorrer con `for await`.
    return { ok: r.ok, status: r.status, url: r.url, headers: r.headers, body: r.body as AsyncIterable<Uint8Array> | null }
  },
  emitProgress: (progress) => send(EVENT.updateProgress, progress),
  spawn: (file, args, options) => spawn(file, args, options),
  // El cierre de siempre (agentes con `endedWithApp`, servidores parados), sin el diálogo de confirmación.
  quit: () => {
    quitting = true
    closeEverything()
      .catch((error) => console.error('[updates] Error al cerrar antes de actualizar:', error))
      .finally(() => app.quit())
  }
})

/** Cierre de la app: agentes y servidores en paralelo, con el tope total de los servidores. */
async function closeEverything(): Promise<void> {
  // Los agentes vivos quedan marcados como «de la última vez» (se guarda con el flush de la salida).
  await Promise.allSettled([
    manager.closeAll({ endedWithApp: true }),
    servers.stopAll(STOP_ALL_TIMEOUT_MS),
    setup.killAll()
  ])
}

const hasLiveWork = (): boolean => manager.hasLiveAgents() || servers.liveCount() > 0

function liveWorkMessage(agents: number, serverCount: number): string {
  const a = agents === 1 ? '1 agente' : `${agents} agentes`
  const s = serverCount === 1 ? '1 servidor' : `${serverCount} servidores`
  if (agents > 0 && serverCount > 0) return `Hay ${a} y ${s} en marcha.`
  return `Hay ${agents > 0 ? a : s} en marcha.`
}

const hookServer = new HookServer(
  createHookRouter({
    agents: {
      resolveAgentId: (header, sessionId) => manager.resolveAgentId(header, sessionId),
      applyHook: (id, hook) => manager.applyHook(id, hook),
      applyStatus: (id, status) => manager.applyStatus(id, status),
      setLimitShare: (id, percent) => manager.setLimitShare(id, percent),
      accountOf: (id) => manager.accountIdOf(id) ?? accounts.primaryId()
    },
    usage,
    limits,
    emitRateLimits: (accountId) => onLimitsChanged(accountId),
    requests: { open: (agentId, payload, signal) => openAgentRequest(agentId, payload, signal) }
  })
)

/** ¿Se puede retener un `PermissionRequest` hasta que respondas en la app? Hace falta la ventana abierta. */
function canHoldRequests(): boolean {
  return !quitting && !!mainWindow && !mainWindow.isDestroyed()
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
  if (await userHasPermissionHooks(permissionHookFiles(accounts.configDirOf(record.accountId), dirs), toolName)) return null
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
        const files = await writeSessionFiles({
          userDataDir: app.getPath('userData'),
          port,
          nodePath: await findNode(env),
          electronPath: process.execPath,
          platform: process.platform,
          voiceLanguage: store.getHostSettings().voiceLanguage
        })
        sessionFiles = { ...files, port }
        return { settingsPath: files.settingsPath, token: hookServer.token, port }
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

function hardenSessions(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.on('will-attach-webview', (event) => event.preventDefault())
})

async function confirmAndCloseAgents(win: BrowserWindow): Promise<boolean> {
  const live = manager.liveAgents().length
  const liveServers = servers.liveCount()
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Salir de Orquesta',
    message: liveWorkMessage(live, liveServers),
    detail:
      'Si sales, se cerrará todo: primero se intenta una salida limpia y, si no responden, se terminan. Los worktrees se conservan.',
    buttons: [live > 0 ? 'Cerrar agentes y salir' : 'Parar servidores y salir', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })
  if (response !== 0) return false
  await closeEverything()
  return true
}

/** Icono propio: en Windows el .exe empaquetado es el electron.exe oficial (ver build/afterPack.cjs). */
function appIconPath(): string | null {
  const file = process.platform === 'win32' ? 'icon.ico' : 'icon.png'
  const path = app.isPackaged ? join(process.resourcesPath, file) : join(app.getAppPath(), 'build', file)
  return existsSync(path) ? path : null
}

function createWindow(): void {
  const icon = appIconPath()
  const win = new BrowserWindow({
    ...(icon ? { icon } : {}),
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    show: false,
    backgroundColor: '#0d1117',
    title: 'Orquesta',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      // Los sonidos de aviso (Web Audio) tienen que poder sonar sin un clic previo.
      autoplayPolicy: 'no-user-gesture-required'
    }
  })
  mainWindow = win
  notifier.attach(win)

  win.once('ready-to-show', () => win.show())

  let confirming = false
  win.on('close', (event) => {
    if (quitting || !hasLiveWork()) return
    event.preventDefault()
    if (confirming) return
    confirming = true
    confirmAndCloseAgents(win)
      .then((proceed) => {
        if (!proceed) return
        quitting = true
        app.quit()
      })
      .catch((error) => console.error('[app] Error al cerrar los agentes:', error))
      .finally(() => {
        confirming = false
      })
  })

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
    // Sin ventana nadie puede responder en la app: lo retenido vuelve a la terminal.
    manager.releaseAllRequests()
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  if (process.platform === 'win32') app.setAppUserModelId(appUserModelId(app.isPackaged, process.execPath))

  void app.whenReady().then(async () => {
    hardenSessions()
    // Versión en ZIP: sin acceso en el menú Inicio, Windows no muestra sus notificaciones.
    // No con un --user-data-dir propio (perfil secundario o de pruebas): el acceso es de la copia principal.
    try {
      if (!app.commandLine.hasSwitch('user-data-dir')) ensureStartMenuShortcut({
        platform: process.platform,
        isPackaged: app.isPackaged,
        execPath: process.execPath,
        appDataDir: app.getPath('appData'),
        appUserModelId: appUserModelId(app.isPackaged, process.execPath),
        iconPath: appIconPath(),
        shell,
        exists: existsSync
      })
    } catch (error) {
      console.warn('[app] No se pudo crear el acceso del menú Inicio:', error)
    }
    try {
      await store.load()
    } catch (error) {
      console.error('[app] No se pudo cargar orquesta.json:', error)
    }
    limits.restore(store.getAllRateLimits())
    nativeTheme.themeSource = nativeThemeSource(store.getClientPrefs().theme)
    registerIpc({
      getWindow: () => mainWindow,
      store,
      manager,
      history,
      getEnv: () => envPromise,
      getHostInfo,
      accounts,
      getSessionHooks,
      getRateLimits: () => limits.get(accounts.globalId()),
      setBadge: (count, pngDataUrl) => notifier.setBadge(count, pngDataUrl),
      recheckClaude,
      claudeAuthStatus: getClaudeAuthStatus,
      setup,
      servers,
      procs,
      config,
      configWatcher,
      updates,
      installer,
      clientInfo: { platform: platformName(), appVersion: app.getVersion() },
      prefs: store,
      onHostSettingsChanged: (patch) => {
        if (patch.voiceLanguage !== undefined) refreshSessionSettings()
      }
    })
    void getHostInfo()
    void getSessionHooks()
    createWindow()
    updates.start()
    // Primero el sondeo y luego las cuentas: cada cuenta que se vea con sesión se consulta enseguida (`kick`).
    usagePoller.start()
    accounts.start()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('will-quit', (event) => {
    if (flushed) return
    event.preventDefault()
    usage.dispose()
    updates.stop()
    usagePoller.stop()
    accounts.stop()
    void hookServer.stop()
    void configWatcher.close()
    // Si se sale sin pasar por la confirmación de la ventana, no pueden quedar agentes ni servidores vivos.
    const closing = hasLiveWork() ? closeEverything() : setup.killAll()
    closing
      .catch((error) => console.error('[app] Error al cerrar agentes y servidores:', error))
      .then(() => store.flush())
      .catch((error) => console.error('[app] No se pudo guardar al salir:', error))
      .finally(() => {
        flushed = true
        // Diferido: si flush() ya estaba resuelto, este callback corre mientras Electron aún procesa
        // el preventDefault de will-quit, y un app.quit() en ese momento se ignora (la app se queda colgada).
        setImmediate(() => app.quit())
      })
  })
}
