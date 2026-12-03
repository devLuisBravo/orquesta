import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, session } from 'electron'
import { EVENT } from '@shared/ipc'
import type { EventContract } from '@shared/ipc'
import type { AppInfo } from '@shared/types'
import { AgentManager } from './agents/agentManager'
import type { AgentSessionHooks } from './agents/agentManager'
import { windowsProcessOps } from './agents/processTree'
import { currentBranch } from './agents/worktree'
import { claudeVersion, findClaude } from './env/claudeBin'
import { cleanEnv, resolveShellEnv } from './env/shellEnv'
import type { Env } from './env/shellEnv'
import { createHookRouter } from './hooks/hookRouter'
import { HookServer } from './hooks/hookServer'
import { findNode, writeSessionFiles } from './hooks/sessionSettings'
import { registerIpc } from './ipc'
import { appUserModelId, Notifier } from './notify'
import { nodePtyFactory } from './pty/ptyFactory'
import { RateLimitsState } from './stats/rateLimits'
import { claudeProjectsDir, UsageTracker } from './stats/transcriptUsage'
import { AppStore } from './store/appStore'

let mainWindow: BrowserWindow | null = null
let quitting = false
let flushed = false

const store = new AppStore(app.getPath('userData'))
const envPromise: Promise<Env> = resolveShellEnv()
let appInfoPromise: Promise<AppInfo> | null = null

function platformName(): AppInfo['platform'] {
  const p = process.platform
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
}

/** Se resuelve una vez; si no se encontró claude, se vuelve a buscar en la siguiente llamada. */
function getAppInfo(): Promise<AppInfo> {
  if (!appInfoPromise) {
    appInfoPromise = (async () => {
      const env = await envPromise
      const claudePath = await findClaude(env)
      const version = claudePath ? await claudeVersion(claudePath, env) : null
      const info: AppInfo = {
        platform: platformName(),
        appVersion: app.getVersion(),
        claudePath,
        claudeVersion: version
      }
      if (!claudePath) appInfoPromise = null
      return info
    })()
  }
  return appInfoPromise
}

function send<C extends keyof EventContract>(channel: C, payload: EventContract[C]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

const notifier = new Notifier({
  getWindow: () => mainWindow,
  focusAgent: (agentId) => send(EVENT.focusAgent, agentId)
})

// Transcripts: solo dentro de `<CLAUDE_CONFIG_DIR o ~/.claude>/projects` (con el entorno resuelto en cuanto llegue).
let projectsDir = claudeProjectsDir(cleanEnv(process.env))
const usage = new UsageTracker({
  projectsDir: () => projectsDir,
  onUpdate: (agentId, tokens) => manager.setTokens(agentId, tokens)
})
const rateLimits = new RateLimitsState()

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
  onRemoved: (id) => usage.forget(id),
  pathExists: async (path) => {
    try {
      await fs.stat(path)
      return true
    } catch {
      return false
    }
  },
  currentBranch: async (dir) => currentBranch(dir, await envPromise),
  processOps: process.platform === 'win32' ? windowsProcessOps : null
})

const hookServer = new HookServer(
  createHookRouter({
    agents: manager,
    usage,
    rateLimits,
    emitRateLimits: (limits) => send(EVENT.rateLimits, limits)
  })
)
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
        projectsDir = claudeProjectsDir(env)
        const files = await writeSessionFiles({
          userDataDir: app.getPath('userData'),
          port,
          nodePath: await findNode(env),
          electronPath: process.execPath,
          platform: process.platform
        })
        return { settingsPath: files.settingsPath, token: hookServer.token, port }
      } catch (error) {
        console.error('[hooks] No se pudo preparar el servidor de hooks; los agentes no informarán de su estado:', error)
        return null
      }
    })()
  }
  return sessionHooksPromise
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
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Salir de Orquesta',
    message: live === 1 ? 'Hay 1 agente en marcha.' : `Hay ${live} agentes en marcha.`,
    detail:
      'Si sales, se cerrarán todos: primero se intenta una salida limpia y, si no responden, se terminan. Los worktrees se conservan.',
    buttons: ['Cerrar agentes y salir', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })
  if (response !== 0) return false
  await manager.closeAll()
  return true
}

function createWindow(): void {
  const win = new BrowserWindow({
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
    if (quitting || !manager.hasLiveAgents()) return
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
    try {
      await store.load()
    } catch (error) {
      console.error('[app] No se pudo cargar orquesta.json:', error)
    }
    registerIpc({
      getWindow: () => mainWindow,
      store,
      manager,
      getEnv: () => envPromise,
      getAppInfo,
      homeDir: homedir(),
      getSessionHooks,
      getRateLimits: () => rateLimits.get(),
      setBadge: (count, pngDataUrl) => notifier.setBadge(count, pngDataUrl)
    })
    void getAppInfo()
    void getSessionHooks()
    createWindow()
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
    void hookServer.stop()
    store
      .flush()
      .catch((error) => console.error('[app] No se pudo guardar al salir:', error))
      .finally(() => {
        flushed = true
        // Diferido: si flush() ya estaba resuelto, este callback corre mientras Electron aún procesa
        // el preventDefault de will-quit, y un app.quit() en ese momento se ignora (la app se queda colgada).
        setImmediate(() => app.quit())
      })
  })
}
