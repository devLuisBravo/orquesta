// Adaptador IPC de la ventana. Solo se atiende a nuestra ventana.
// - Canales del visor (`CLIENT_INVOKE`): se resuelven aquí, en el main de la ventana (validados con zod).
// - Canales del anfitrión (`HOST_INVOKE`, `HOST_SEND`): van al anfitrión de esta máquina por la conexión local
//   (`client/localHost.ts`, ámbito `local`), que los valida en el otro lado. Los de ámbito `local`
//   (`HOST_LOCAL_INVOKE`) no se registran: solo los llama este main, tras un diálogo nativo o para parar el anfitrión.
// El renderer nunca manda rutas ni ve el token local.

import { resolve } from 'node:path'
import { clipboard, dialog, ipcMain, nativeTheme, shell } from 'electron'
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { ZodError } from 'zod'
import { HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND, INVOKE } from '@shared/ipc'
import type {
  ClientInvokeChannel,
  ClientInvokeContract,
  HostDispatchChannel,
  HostDispatchContract,
  IpcResult
} from '@shared/ipc'
import { clientInvokeArgSchemas } from '@shared/schemas'
import type { ClientInfo, ClientPrefs } from '@shared/types'
import type { LocalHost } from './client/localHost'
import { errorMessage } from './host/dispatch'
import { nativeThemeSource } from './store/appStore'
import type { UpdateChecker } from './updates/updateChecker'
import type { UpdateInstaller } from './updates/updateInstaller'

/** Dónde guarda el visor sus preferencias (`client.json`, ver `client/clientStore.ts`). */
export interface ClientPrefsStore {
  getClientPrefs(): ClientPrefs
  setClientPrefs(patch: Partial<ClientPrefs>): ClientPrefs
}

/** Lo que necesitan los canales del visor (la ventana y su instalación). */
export interface ClientIpcDeps {
  getWindow(): BrowserWindow | null
  clientInfo: ClientInfo
  prefs: ClientPrefsStore
  setBadge(count: number, pngDataUrl: string | null): void
  /** Aviso de versión nueva vía GitHub Releases. */
  updates: Pick<UpdateChecker, 'check' | 'open'>
  /** «Actualizar ahora» (ZIP portátil de Windows). */
  installer: Pick<UpdateInstaller, 'install'>
  /** «Parar este equipo»: confirma si hay trabajo vivo, para el anfitrión y cierra la app. false si se cancela. */
  stopMachine(): Promise<boolean>
}

export interface IpcDeps extends ClientIpcDeps {
  host: LocalHost
}

type ClientHandler<C extends ClientInvokeChannel> = (
  ...args: ClientInvokeContract[C]['args']
) => Promise<ClientInvokeContract[C]['result']> | ClientInvokeContract[C]['result']

/** Error que ya registró el anfitrión: se pasa al renderer sin volver a registrarlo. */
class HostCallError extends Error {}

function isFromOurWindow(event: IpcMainInvokeEvent | IpcMainEvent, getWindow: () => BrowserWindow | null): boolean {
  const win = getWindow()
  if (!win || win.isDestroyed()) return false
  return event.sender.id === win.webContents.id && event.senderFrame === win.webContents.mainFrame
}

function handleClient<C extends ClientInvokeChannel>(
  channel: C,
  getWindow: () => BrowserWindow | null,
  fn: ClientHandler<C>
): void {
  ipcMain.handle(channel, async (event, ...raw: unknown[]): Promise<IpcResult<ClientInvokeContract[C]['result']>> => {
    if (!isFromOurWindow(event, getWindow)) return { ok: false, error: 'Origen no permitido' }
    try {
      const args = clientInvokeArgSchemas[channel].parse(raw)
      const value = await fn(...args)
      return { ok: true, value }
    } catch (error) {
      if (!(error instanceof ZodError) && !(error instanceof HostCallError)) console.error(`[ipc] ${channel}:`, error)
      return { ok: false, error: errorMessage(error) }
    }
  })
}

/** Llama al anfitrión de esta máquina y devuelve el valor (o lanza con su mensaje). */
async function callHost<C extends HostDispatchChannel>(
  host: LocalHost,
  channel: C,
  args: HostDispatchContract[C]['args']
): Promise<HostDispatchContract[C]['result']> {
  const result = await host.dispatch(channel, args)
  if (!result.ok) throw new HostCallError(result.error)
  return result.value
}

/**
 * Canales del anfitrión que usa el renderer: solo `HOST_INVOKE` y `HOST_SEND`. Los de `HOST_LOCAL_INVOKE` no se
 * registran: solo los llama este main.
 */
export function registerHostIpc(getWindow: () => BrowserWindow | null, host: LocalHost): void {
  for (const channel of Object.values(HOST_INVOKE)) {
    ipcMain.handle(channel, async (event, ...raw: unknown[]): Promise<IpcResult<unknown>> => {
      if (!isFromOurWindow(event, getWindow)) return { ok: false, error: 'Origen no permitido' }
      return host.dispatch(channel, raw)
    })
  }
  for (const channel of Object.values(HOST_SEND)) {
    ipcMain.on(channel, (event, ...raw: unknown[]) => {
      if (!isFromOurWindow(event, getWindow)) return
      host.send(channel, raw)
    })
  }
}

/** Carpeta elegida en el diálogo nativo del visor; null si se cancela. */
async function pickDirectory(
  getWindow: () => BrowserWindow | null,
  options: Electron.OpenDialogOptions
): Promise<string | null> {
  const win = getWindow()
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  const picked = result.filePaths[0]
  return result.canceled || !picked ? null : resolve(picked)
}

/** Registra los canales del visor: la ventana, su instalación y los diálogos nativos de su máquina. */
export function registerClientIpc(deps: ClientIpcDeps, host: LocalHost): void {
  const { getWindow, prefs } = deps

  handleClient(INVOKE.appInfo, getWindow, () => deps.clientInfo)

  handleClient(INVOKE.spacesAdd, getWindow, async () => {
    const path = await pickDirectory(getWindow, {
      title: 'Añadir space',
      buttonLabel: 'Añadir',
      properties: ['openDirectory']
    })
    return path === null ? null : callHost(host, HOST_LOCAL_INVOKE.spacesAddPath, [path])
  })

  handleClient(INVOKE.projectAddExisting, getWindow, async (spaceId) => {
    // El diálogo se abre en la carpeta del space.
    const { spaces } = await callHost(host, HOST_INVOKE.spacesList, [])
    const space = spaces.find((s) => s.id === spaceId)
    if (!space) throw new Error('Ese space no existe.')
    const path = await pickDirectory(getWindow, {
      title: 'Añadir carpeta existente',
      buttonLabel: 'Añadir',
      defaultPath: space.path,
      properties: ['openDirectory']
    })
    return path === null ? { kind: 'canceled' } : callHost(host, HOST_LOCAL_INVOKE.projectAddPath, [spaceId, path])
  })

  handleClient(INVOKE.clipboardRead, getWindow, () => clipboard.readText())
  handleClient(INVOKE.clipboardWrite, getWindow, (text) => clipboard.writeText(text))

  handleClient(INVOKE.openExternal, getWindow, async (url) => {
    const protocol = new URL(url).protocol
    if (protocol !== 'http:' && protocol !== 'https:') throw new Error('Solo se abren enlaces http y https.')
    await shell.openExternal(url)
  })

  handleClient(INVOKE.clientPrefsGet, getWindow, () => prefs.getClientPrefs())
  handleClient(INVOKE.clientPrefsSet, getWindow, (patch) => {
    const next = prefs.setClientPrefs(patch)
    // Para que `prefers-color-scheme` y los diálogos nativos sigan el tema elegido.
    if (patch.theme !== undefined) nativeTheme.themeSource = nativeThemeSource(next.theme)
    return next
  })
  handleClient(INVOKE.setBadge, getWindow, (count, pngDataUrl) => deps.setBadge(count, pngDataUrl))

  // La comprobación manual funciona aunque `checkUpdates` esté desactivado. Abrir solo usa URLs de main.
  handleClient(INVOKE.updatesCheck, getWindow, () => deps.updates.check())
  handleClient(INVOKE.updatesOpen, getWindow, (kind) => deps.updates.open(kind))
  // Solo se descarga el ZIP de la última comprobación (github.com/.../releases/download/) y se descomprime.
  handleClient(INVOKE.updatesInstall, getWindow, () => deps.installer.install())

  handleClient(INVOKE.machineStop, getWindow, () => deps.stopMachine())
}

/** Los canales de la ventana: los del anfitrión (por la conexión local) y los del visor. */
export function registerIpc(deps: IpcDeps): void {
  registerHostIpc(deps.getWindow, deps.host)
  registerClientIpc(deps, deps.host)
}
