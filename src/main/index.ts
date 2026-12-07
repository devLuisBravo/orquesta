// Cáscara del visor: ventana, tema, notificaciones e insignia, diálogos, actualizador y ciclo de vida. Todo lo de
// esta máquina (spaces, agentes, cuentas, servidores, config, hooks) es del anfitrión (`host/createHost.ts`),
// que hoy corre en este mismo proceso: sus eventos van a la ventana y sus canales llegan por `ipc.ts`.

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, nativeTheme, session, shell } from 'electron'
import { CLIENT_EVENT, HOST_EVENT } from '@shared/ipc'
import type { EventContract, HostEventChannel, HostEventContract } from '@shared/ipc'
import type { Platform } from '@shared/types'
import { createHost } from './host/createHost'
import { registerIpc } from './ipc'
import { appUserModelId, Notifier } from './notify'
import { ensureStartMenuShortcut } from './startMenu'
import { nativeThemeSource } from './store/appStore'
import { parseReleasesRepo, UpdateChecker } from './updates/updateChecker'
import { UpdateInstaller } from './updates/updateInstaller'
import type { DownloadResponse } from './updates/updateInstaller'

let mainWindow: BrowserWindow | null = null
let quitting = false
let flushed = false

function platformName(): Platform {
  const p = process.platform
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
}

function send<C extends keyof EventContract>(channel: C, payload: EventContract[C]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

const notifier = new Notifier({
  getWindow: () => mainWindow,
  focusAgent: (agentId) => send(CLIENT_EVENT.focusAgent, agentId)
})

/**
 * Eventos del anfitrión: van a la ventana y, los avisos, también a las notificaciones del sistema. El sonido lo
 * pone el renderer con las preferencias del visor.
 */
function onHostEvent<C extends HostEventChannel>(channel: C, payload: HostEventContract[C]): void {
  send(channel, payload as EventContract[C])
  if (channel !== HOST_EVENT.agentAlert) return
  const alert = payload as HostEventContract[typeof HOST_EVENT.agentAlert]
  try {
    const info = host.agentInfo(alert.agentId)
    if (info) notifier.alert(info, alert.kind)
  } catch (error) {
    console.error('[notify] No se pudo mostrar el aviso:', error)
  }
}

// El anfitrión de esta máquina, en este mismo proceso.
const host = createHost({
  userDataDir: app.getPath('userData'),
  appVersion: app.getVersion(),
  platform: process.platform,
  runtime: 'electron-node',
  execPath: process.execPath,
  emit: onHostEvent,
  // Para retener un `PermissionRequest` hace falta la ventana abierta (y que la app no se esté cerrando).
  canHoldRequests: () => !quitting && !!mainWindow && !mainWindow.isDestroyed()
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
  isAutoEnabled: () => host.clientPrefs.getClientPrefs().checkUpdates,
  emitAvailable: (result) => send(CLIENT_EVENT.updateAvailable, result),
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
  emitProgress: (progress) => send(CLIENT_EVENT.updateProgress, progress),
  spawn: (file, args, options) => spawn(file, args, options),
  // El cierre de siempre (agentes con `endedWithApp`, servidores parados), sin el diálogo de confirmación.
  quit: () => {
    quitting = true
    host
      .closeAll()
      .catch((error) => console.error('[updates] Error al cerrar antes de actualizar:', error))
      .finally(() => app.quit())
  }
})

function liveWorkMessage(agents: number, serverCount: number): string {
  const a = agents === 1 ? '1 agente' : `${agents} agentes`
  const s = serverCount === 1 ? '1 servidor' : `${serverCount} servidores`
  if (agents > 0 && serverCount > 0) return `Hay ${a} y ${s} en marcha.`
  return `Hay ${agents > 0 ? a : s} en marcha.`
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
  const { agents: live, servers: liveServers } = host.liveWork()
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
  await host.closeAll()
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
    if (quitting || !host.hasLiveWork()) return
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
    host.releaseHeldRequests()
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
    // Carga `orquesta.json` (también las preferencias del visor) y arranca cuentas, sondeo de `/usage` y hooks.
    await host.start()
    nativeTheme.themeSource = nativeThemeSource(host.clientPrefs.getClientPrefs().theme)
    registerIpc({
      getWindow: () => mainWindow,
      host,
      setBadge: (count, pngDataUrl) => notifier.setBadge(count, pngDataUrl),
      updates,
      installer,
      clientInfo: { platform: platformName(), appVersion: app.getVersion() },
      prefs: host.clientPrefs
    })
    createWindow()
    updates.start()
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
    updates.stop()
    // Cierre ordenado del anfitrión: si se sale sin pasar por la confirmación de la ventana, tampoco quedan
    // agentes ni servidores vivos. No lanza (registra sus errores).
    host
      .shutdown()
      .catch((error) => console.error('[app] Error al cerrar el anfitrión:', error))
      .finally(() => {
        flushed = true
        // Diferido: si flush() ya estaba resuelto, este callback corre mientras Electron aún procesa
        // el preventDefault de will-quit, y un app.quit() en ese momento se ignora (la app se queda colgada).
        setImmediate(() => app.quit())
      })
  })
}
