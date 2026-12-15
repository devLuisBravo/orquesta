// Cáscara del visor: ventana, tema, notificaciones e insignia, diálogos, actualizador, ciclo de vida y la conexión
// con el anfitrión de esta máquina. Todo lo de la máquina (spaces, agentes, cuentas, servidores, config, hooks) es
// del anfitrión, que corre en su propio proceso (`out/main/host.js`) y sobrevive a la ventana.
//
// - Arranque: preferencias del visor (`client.json`) → `ensureHost` (lo lanza si no está) → conexión local con el
//   token local → `welcome` y comprobación de versión (`client/localMachine.ts`) → solo entonces la ventana. Si el
//   anfitrión no arranca: diálogo con el error y la ruta de `logs/host.log`, y se sale.
// - Máquinas (`client/machineRouter.ts`): esta y las emparejadas por Tailscale (`client/remoteMachines.ts`, con
//   `machines.json` y sus tokens cifrados con `safeStorage`). Los canales del anfitrión llegan envueltos con la máquina
//   (`ipc.ts`) y van a su conexión, con las terminales por suscripción (`client/terminalBridge.ts`); sus eventos van a
//   la ventana marcados con la máquina y los avisos también a las notificaciones del sistema
//   (`client/agentDirectory.ts`, uno por máquina). El sonido lo pone el renderer con las preferencias del visor.
// - Conexión caída: franja «Sin conexión…» (`machineStatus`), se relanza el anfitrión si hace falta y, al volver,
//   se recarga el renderer.
// - Cerrar la ventana cierra solo el visor (decisión 3): el anfitrión y sus agentes siguen. La primera vez con
//   trabajo vivo, un aviso. «Parar este equipo» y «Actualizar ahora» paran el anfitrión a propósito.

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, nativeTheme, safeStorage, session, shell } from 'electron'
import type { MessageBoxOptions } from 'electron'
import treeKill from 'tree-kill'
import { parseMachineAvailability } from '@shared/availability'
import { parseMachineHealth } from '@shared/health'
import { CLIENT_EVENT, HOST_EVENT, HOST_INVOKE, LOCAL_MACHINE_ARG, MACHINE_IPC } from '@shared/ipc'
import type { EventContract } from '@shared/ipc'
import type { AgentAlert, AgentInfo, AppTheme, Platform } from '@shared/types'
import { BUILD_ID } from './buildInfo'
import { AgentDirectory } from './client/agentDirectory'
import { alertMachine } from './client/alertText'
import { AvailabilityAlertWatch, availabilityNotificationText } from './client/availabilityAlerts'
import { HealthAlertWatch, healthNotificationText } from './client/healthAlerts'
import { runHostOnly } from './client/autostart'
import { createAutostart } from './client/autostartElectron'
import { ClientStore } from './client/clientStore'
import { ensureHost, HostLaunchError } from './client/hostLauncher'
import { HostRestartDeclinedError, LocalMachine, liveWorkCount } from './client/localMachine'
import type { RestartChoice, RestartPrompt } from './client/localMachine'
import { MachineConnection, setRelayHandler } from './client/machineConnection'
import { createMcpRelay } from './client/mcpRelay'
import { localRoutedMachine, MachineRouter } from './client/machineRouter'
import { MachinesStore, safeStorageCipher } from './client/machinesStore'
import { RemoteMachines } from './client/remoteMachines'
import {
  BACKGROUND_NOTICE_BUTTONS,
  backgroundNoticeText,
  restartPromptText,
  STOP_MACHINE_BUTTONS,
  stopMachineText
} from './client/viewerTexts'
import { isHostLaunch } from './host/autostart/windows'
import { pidAlive, readHostLock, readLocalToken } from './host/hostLock'
import { hostLogPaths } from './host/hostLog'
import { localEndpoint } from './host/localEndpoint'
import { registerIpc } from './ipc'
import { appUserModelId, Notifier } from './notify'
import { ensureStartMenuShortcut } from './startMenu'
import { nativeThemeSource } from './store/appStore'
import { hasCustomTitleBar, titleBarOverlay, WINDOW_COLORS, windowFrameOptions, windowTheme } from './titleBar'
import type { WindowTheme } from './titleBar'
import { parseReleasesRepo, UpdateChecker } from './updates/updateChecker'
import { UpdateInstaller } from './updates/updateInstaller'
import type { DownloadResponse } from './updates/updateInstaller'

/** Lo que se espera a `host:status` al cerrar la ventana antes de cerrarla sin aviso. */
const CLOSE_STATUS_TIMEOUT_MS = 3000

let mainWindow: BrowserWindow | null = null
/** La app se está cerrando a propósito (parar, actualizar, salir): la ventana se cierra sin aviso. */
let quitting = false
let flushed = false
/** Conexión con el anfitrión (para la franja de un renderer que se recarga sin ella). */
let hostOnline = true
let clientStore: ClientStore | null = null
/** `machineId` de esta máquina (de su `welcome`), para el preload de la ventana. */
let localMachineId: string | null = null
/** Las otras máquinas (`machines.json`); null hasta abrirlo o si no se pudo leer. */
let remotes: RemoteMachines | null = null

const userDataDir = app.getPath('userData')

function platformName(): Platform {
  const p = process.platform
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
}

function liveWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

function send<C extends keyof EventContract>(channel: C, payload: EventContract[C]): void {
  liveWindow()?.webContents.send(channel, payload)
}

/** Diálogo nativo sobre la ventana (o suelto, si aún no hay). */
async function messageBox(options: MessageBoxOptions): Promise<number> {
  const win = liveWindow()
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
  return response
}

const notifier = new Notifier({
  getWindow: () => mainWindow,
  focusAgent: (target) => send(CLIENT_EVENT.focusAgent, target)
})

// ── Conexión con el anfitrión de esta máquina ──────────────────────────────────────────────────────────────

const connection = new MachineConnection({
  // El del lock (lo escribe el anfitrión al escuchar); si aún no hay, el de esta carpeta de datos.
  endpoint: async () => (await readHostLock(userDataDir))?.endpoint ?? localEndpoint(userDataDir),
  token: async () => {
    const token = await readLocalToken(userDataDir)
    if (!token) throw new Error('Aún no está el token local del anfitrión.')
    return token
  },
  client: { kind: 'desktop', version: app.getVersion() }
})

/** Las máquinas de la ventana: sus eventos van al renderer marcados con su `machineId`. */
const router = new MachineRouter({
  emitEvent: (machineId, channel, payload) => liveWindow()?.webContents.send(MACHINE_IPC.event, machineId, channel, payload),
  emitMachines: (machines) => send(CLIENT_EVENT.machinesChanged, machines)
})

/** Agentes de cada máquina, para el texto de las notificaciones del sistema. */
const directories = new Map<string, AgentDirectory>()

function directoryOf(machineId: string): AgentDirectory {
  let directory = directories.get(machineId)
  if (!directory) {
    directory = new AgentDirectory({
      listAgents: async () => {
        const result = await router.invoke(machineId, HOST_INVOKE.agentsList, [])
        return result.ok ? (result.value as AgentInfo[]) : null
      }
    })
    directories.set(machineId, directory)
  }
  return directory
}

/** Los de cualquier máquina conectada (con su nombre si no es esta); los de una desconectada, nunca. */
async function notifyAlert(machineId: string, alert: AgentAlert): Promise<void> {
  try {
    const machine = alertMachine(router.list(), machineId)
    if (!machine) return
    const info = await directoryOf(machineId).resolve(alert.agentId)
    if (info) notifier.alert(info, alert.kind, machineId, machine.name)
  } catch (error) {
    console.error('[notify] No se pudo mostrar el aviso:', error)
  }
}

const healthAlerts = new HealthAlertWatch()

/** Alertas de salud (disco, memoria, temperatura) de una máquina conectada: una notificación por cruce de umbral. */
function notifyHealth(machineId: string, payload: unknown): void {
  try {
    const health = parseMachineHealth(payload)
    const machine = router.list().find((m) => m.machineId === machineId)
    if (!health || !machine || machine.status !== 'online') return
    for (const alert of healthAlerts.update(machineId, health.alerts)) {
      const { title, body } = healthNotificationText(alert, machine.name)
      notifier.system(title, body)
    }
    // Corriente o batería: solo de las otras máquinas (quien está delante ya lo ve).
    if (!machine.isLocal) {
      for (const notice of availabilityAlerts.updatePower(machineId, health.power)) {
        const { title, body } = availabilityNotificationText(notice, machine.name)
        notifier.system(title, body)
      }
    }
  } catch (error) {
    console.error('[notify] No se pudo mostrar la alerta de salud:', error)
  }
}

const availabilityAlerts = new AvailabilityAlertWatch()

/** Disponibilidad de otra máquina conectada: avisa si se reinició y volvió o si hay un reinicio pendiente. */
function notifyAvailability(machineId: string, payload: unknown): void {
  try {
    const availability = parseMachineAvailability(payload)
    const machine = router.list().find((m) => m.machineId === machineId)
    if (!availability || !machine || machine.status !== 'online' || machine.isLocal) return
    for (const notice of availabilityAlerts.updateAvailability(machineId, availability)) {
      const { title, body } = availabilityNotificationText(notice, machine.name)
      notifier.system(title, body)
    }
  } catch (error) {
    console.error('[notify] No se pudo mostrar el aviso de disponibilidad:', error)
  }
}

/** Los avisos de cualquier máquina van también a las notificaciones del sistema. */
// Relé de Assist: el anfitrión casa de Assist pide por esta ventana lo de las otras máquinas que su dueño marcó aquí.
setRelayHandler(
  createMcpRelay({
    marked: () => clientStore?.getClientPrefs().assistMachines ?? [],
    machines: () =>
      router.list().map((m) => ({ machineId: m.machineId, name: m.name, online: m.status === 'online', isLocal: m.isLocal })),
    agents: (machineId) => directoryOf(machineId).list(),
    invoke: (machineId, channel, args) => router.invoke(machineId, channel, args),
    seen: (machineId, agentId) =>
      liveWindow()?.webContents.send(MACHINE_IPC.event, machineId, HOST_EVENT.assistSeen, { agentId })
  })
)

router.onEvent((machineId, channel, payload) => {
  if (channel === HOST_EVENT.agentUpdate) directoryOf(machineId).update(payload as AgentInfo)
  else if (channel === HOST_EVENT.agentAlert) void notifyAlert(machineId, payload as AgentAlert)
  else if (channel === HOST_EVENT.machineHealth) notifyHealth(machineId, payload)
  else if (channel === HOST_EVENT.machineAvailability) notifyAvailability(machineId, payload)
})

// Tras cada `welcome`, la lista de agentes de esa máquina para el texto de las notificaciones.
router.onStatus((machineId, status) => {
  if (status === 'online') void directoryOf(machineId).seed()
  if (status === 'online') void seedAvailability(machineId)
})

/**
 * Lo último de la disponibilidad de otra máquina al conectar, para tener con qué comparar: así un reinicio se avisa al
 * volver a conectar. Un anfitrión antiguo no lo tiene («Canal desconocido»): nada.
 */
async function seedAvailability(machineId: string): Promise<void> {
  if (router.list().find((m) => m.machineId === machineId)?.isLocal !== false) return
  const result = await router.invoke(machineId, HOST_INVOKE.availabilityGet, []).catch(() => null)
  if (result?.ok && result.value) notifyAvailability(machineId, result.value)
}

async function askRestart(prompt: RestartPrompt): Promise<RestartChoice> {
  const text = restartPromptText(prompt)
  const response = await messageBox({
    type: 'warning',
    title: text.title,
    message: text.message,
    detail: text.detail,
    buttons: text.buttons,
    defaultId: 0,
    cancelId: 1,
    noLink: true
  })
  return text.choices[response] ?? text.choices[1] ?? 'later'
}

const machine = new LocalMachine({
  connection,
  buildId: BUILD_ID,
  ensureHost: () => ensureHost({ userDataDir, execPath: process.execPath, hostScript: join(__dirname, 'host.js') }),
  readLock: () => readHostLock(userDataDir),
  pidAlive,
  killTree: (pid) =>
    new Promise<void>((resolve, reject) => treeKill(pid, 'SIGKILL', (error) => (error ? reject(error) : resolve()))),
  askRestart,
  onLinkChange: (online) => {
    hostOnline = online
    send(CLIENT_EVENT.machineStatus, { online })
  },
  // Lo más robusto para dejar el estado limpio: la interfaz vuelve a cargarlo todo del anfitrión.
  onReconnected: () => liveWindow()?.webContents.reload(),
  onQuitRequested: () => {
    quitting = true
    app.quit()
  }
})

// ── Parar este equipo ──────────────────────────────────────────────────────────────────────────────────────

let stoppingMachine = false

/**
 * «Parar este equipo»: con `confirm` y trabajo vivo, lo confirma; después `host:stop` (agentes «de la última vez»,
 * servidores parados) y se cierra la app. false si se cancela.
 */
async function stopMachine(confirm: boolean): Promise<boolean> {
  if (stoppingMachine) return false
  const status = await machine.hostStatus()
  if (!status) throw new Error('No se pudo hablar con el anfitrión de este equipo.')
  if (confirm && liveWorkCount(status.liveWork) > 0) {
    const text = stopMachineText(status.liveWork)
    const response = await messageBox({
      type: 'warning',
      title: text.title,
      message: text.message,
      detail: text.detail,
      buttons: [...STOP_MACHINE_BUTTONS],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    })
    if (response !== 0) return false
  }
  stoppingMachine = true
  try {
    await machine.stopHost()
  } catch (error) {
    stoppingMachine = false
    throw error
  }
  quitting = true
  // Después de responder al renderer; `will-quit` cierra la conexión.
  setTimeout(() => app.quit(), 50)
  return true
}

// ── Actualizador ───────────────────────────────────────────────────────────────────────────────────────────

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
  isAutoEnabled: () => clientStore?.getClientPrefs().checkUpdates ?? false,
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
  hostPid: async () => (await machine.hostStatus())?.pid ?? (await readHostLock(userDataDir))?.pid ?? null,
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
  // El anfitrión para con `forUpdate` (los agentes vivos se reanudan solos con el nuevo) y se espera a que salga:
  // tiene abiertos `Orquesta.exe`, `app.asar` y `pty.node`. Si no sale, se termina su árbol de procesos.
  quit: async () => {
    quitting = true
    try {
      await machine.stopHost({ forUpdate: true, waitForExit: true })
    } catch (error) {
      console.error('[updates] Error al parar el anfitrión antes de actualizar:', error)
    }
    app.quit()
  }
})

// ── Ventana ────────────────────────────────────────────────────────────────────────────────────────────────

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

/** El tema elegido en la app (`client.json`). */
let theme: AppTheme = 'dark'

/** El tema que se ve ahora: con «sistema», el de Windows (o macOS, Linux). */
function currentWindowTheme(): WindowTheme {
  return windowTheme(theme, nativeTheme.shouldUseDarkColors)
}

/** Fondo de la ventana y, en Windows, los botones nativos de la barra de título con los colores del tema. */
function updateWindowTheme(): void {
  const win = liveWindow()
  if (!win) return
  const look = currentWindowTheme()
  win.setBackgroundColor(WINDOW_COLORS[look].bg)
  if (hasCustomTitleBar(process.platform)) win.setTitleBarOverlay(titleBarOverlay(look))
}

/**
 * Aplica el tema elegido: a Windows y los diálogos nativos (y así a `prefers-color-scheme`) y a la ventana. Con
 * «sistema», los cambios del sistema llegan por `nativeTheme` `updated`.
 */
function applyTheme(next: AppTheme): void {
  theme = next
  nativeTheme.themeSource = nativeThemeSource(next)
  updateWindowTheme()
}

/** Icono propio: en Windows el .exe empaquetado es el electron.exe oficial (ver build/afterPack.cjs). */
function appIconPath(): string | null {
  const file = process.platform === 'win32' ? 'icon.ico' : 'icon.png'
  const path = app.isPackaged ? join(process.resourcesPath, file) : join(app.getAppPath(), 'build', file)
  return existsSync(path) ? path : null
}

/** `host:status` con tope: un anfitrión que no contesta no deja la ventana sin cerrar. */
async function hostStatusWithin(ms: number): Promise<Awaited<ReturnType<LocalMachine['hostStatus']>>> {
  let timer: NodeJS.Timeout | null = null
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  try {
    return await Promise.race([machine.hostStatus(), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Antes de cerrar la ventana por primera vez con agentes o servidores en marcha: «Tus agentes siguen trabajando en
 * segundo plano», con «Entendido» y «Parar este equipo». Se apunta en `client.json` y no vuelve a salir.
 * Devuelve true si la ventana se puede cerrar ya (false: «Parar este equipo» ya está cerrando la app).
 */
async function backgroundNotice(): Promise<boolean> {
  const status = await hostStatusWithin(CLOSE_STATUS_TIMEOUT_MS)
  if (!status || liveWorkCount(status.liveWork) === 0 || !clientStore) return true
  clientStore.markBackgroundNoticeShown()
  const text = backgroundNoticeText(status.liveWork)
  const response = await messageBox({
    type: 'info',
    title: text.title,
    message: text.message,
    detail: text.detail,
    buttons: [...BACKGROUND_NOTICE_BUTTONS],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  })
  if (response !== 1) return true
  try {
    return !(await stopMachine(false))
  } catch (error) {
    console.error('[app] No se pudo parar este equipo:', error)
    return true
  }
}

function createWindow(): void {
  const icon = appIconPath()
  const win = new BrowserWindow({
    ...(icon ? { icon } : {}),
    // En Windows, sin barra nativa: la cabecera de la app hace de barra de título (`titleBar.ts`).
    ...windowFrameOptions(process.platform, currentWindowTheme()),
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    show: false,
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
      autoplayPolicy: 'no-user-gesture-required',
      // El preload arma `window.orquesta` con la máquina de esta ventana.
      additionalArguments: localMachineId ? [`${LOCAL_MACHINE_ARG}=${localMachineId}`] : []
    }
  })
  mainWindow = win
  notifier.attach(win)

  win.once('ready-to-show', () => win.show())
  // Un renderer que carga (o se recarga) sin conexión también tiene que ver la franja.
  win.webContents.on('did-finish-load', () => {
    if (!hostOnline) send(CLIENT_EVENT.machineStatus, { online: false })
  })

  // Cerrar la ventana cierra solo el visor: el anfitrión y sus agentes siguen.
  let closeChecked = false
  let checking = false
  win.on('close', (event) => {
    if (quitting || closeChecked || !machine.online || clientStore?.getMarks().backgroundNoticeShown !== false) return
    event.preventDefault()
    if (checking) return
    checking = true
    backgroundNotice()
      .then((canClose) => {
        if (!canClose) return
        closeChecked = true
        if (!win.isDestroyed()) win.close()
      })
      .catch((error) => console.error('[app] Error al cerrar la ventana:', error))
      .finally(() => {
        checking = false
      })
  })

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
    // TODO(macOS): sin ventana la app sigue abierta y conectada, así que el anfitrión sigue reteniendo los permisos
    // hasta que caduquen; habría que soltar la conexión aquí y volver a conectar en `activate`.
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/** El anfitrión no arrancó (o no contesta): error, ruta del log y fuera. */
function failStartup(error: unknown): void {
  const logPath = error instanceof HostLaunchError ? error.logPath : hostLogPaths(userDataDir).file
  const message = error instanceof Error ? error.message : String(error)
  console.error('[app] No se pudo arrancar el anfitrión:', error)
  dialog.showErrorBox(
    'No se pudo arrancar Orquesta',
    `El anfitrión de este equipo (el proceso que lleva los agentes) no arrancó.\n\n${message}\n\nRegistro: ${logPath}`
  )
  quitting = true
  app.quit()
}

if (isHostLaunch(process.argv)) {
  // Arranque con el sistema (clave Run, `host/autostart/windows.ts`): sin ventana ni bloqueo de instancia única
  // (no le quita el sitio a una ventana que se abra a la vez); solo el anfitrión, y fuera.
  void runHostOnly({ userDataDir, execPath: process.execPath, hostScript: join(__dirname, 'host.js'), ensureHost }).then(
    (code) => app.exit(code)
  )
} else if (!app.requestSingleInstanceLock()) {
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

    let store: ClientStore
    try {
      // Preferencias del visor (la primera vez, copiadas de `orquesta.json` sin tocarlo).
      store = await ClientStore.open(userDataDir)
    } catch (error) {
      failStartup(error)
      return
    }
    clientStore = store
    applyTheme(store.getClientPrefs().theme)
    nativeTheme.on('updated', updateWindowTheme)

    let welcome: Awaited<ReturnType<LocalMachine['start']>>
    try {
      welcome = await machine.start()
    } catch (error) {
      if (error instanceof HostRestartDeclinedError) {
        quitting = true
        app.quit()
        return
      }
      failStartup(error)
      return
    }

    // Las otras máquinas (`machines.json`, con `safeStorage` ya disponible): si no se puede leer, solo esta.
    let machinesStore: MachinesStore | null = null
    try {
      machinesStore = await MachinesStore.open(userDataDir, { cipher: safeStorageCipher(safeStorage) })
    } catch (error) {
      console.error('[machines] No se pudo leer machines.json:', error)
    }

    // Esta máquina, por el mismo camino que las demás.
    const localId = welcome.machineId
    localMachineId = localId
    router.add(
      localRoutedMachine(connection, {
        machineId: localId,
        fallbackName: welcome.machineName,
        collapsed: () => machinesStore?.localCollapsed() ?? false
      })
    )
    void directoryOf(localId).seed()
    const localHost = router.host(localId)
    if (!localHost) throw new Error('No se pudo registrar la máquina de este equipo.')

    // Las emparejadas: cada una con su conexión por Tailscale, en la lista desde ya (sin conexión hasta que salude).
    if (machinesStore) {
      remotes = new RemoteMachines({
        store: machinesStore,
        router,
        client: { kind: 'desktop', version: app.getVersion() },
        deviceId: () => store.deviceId,
        deviceName: () => router.info(localId)?.name ?? hostname(),
        localHost: () => router.host(localId)
      })
      remotes.start()
    }

    // «Arrancar con el sistema»: la primera vez, el valor por defecto; si está activado, se vuelve a registrar.
    const autostart = createAutostart({ store, host: localHost, userDataDir })
    void autostart.syncOnStart()

    registerIpc({
      autostart,
      getWindow: () => mainWindow,
      host: localHost,
      router,
      machines: () => router.list(),
      setBadge: (count, pngDataUrl) => notifier.setBadge(count, pngDataUrl),
      updates,
      installer,
      clientInfo: { platform: platformName(), appVersion: app.getVersion() },
      prefs: store,
      applyTheme,
      profile: store,
      stopMachine: () => stopMachine(true),
      remotes: () => remotes,
      machineAddress: (machineId) => remotes?.reachableAddress(machineId) ?? null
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
    quitting = true
    updates.stop()
    // Solo se cierran las conexiones: el anfitrión sigue (y, sin visores, suelta lo retenido y vuelve a la terminal).
    // Las otras máquinas guardan cuándo se las vio por última vez.
    void Promise.allSettled([machine.close(), clientStore?.flush(), remotes?.close()]).finally(() => {
      flushed = true
      // Diferido: si todo ya estaba resuelto, este callback corre mientras Electron aún procesa el preventDefault
      // de will-quit, y un app.quit() en ese momento se ignora (la app se queda colgada).
      setImmediate(() => app.quit())
    })
  })
}
