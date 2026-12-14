// Adaptador IPC de la ventana. Solo se atiende a nuestra ventana.
// - Canales del visor (`CLIENT_INVOKE`): se resuelven aquí, en el main de la ventana (validados con zod).
// - Canales del anfitrión (`HOST_INVOKE`, `HOST_SEND`): llegan envueltos con la máquina (`MACHINE_IPC`) y van al
//   anfitrión de esa máquina por su conexión (`client/machineRouter.ts`), que los valida en el otro lado. Los de
//   ámbito `local` (`HOST_LOCAL_INVOKE`) no se atienden así: solo los llama este main con su máquina, tras un diálogo
//   nativo o para parar el anfitrión.
// El renderer nunca manda rutas ni ve el token local.

import { resolve } from 'node:path'
import { clipboard, dialog, ipcMain, shell } from 'electron'
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { z, ZodError } from 'zod'
import { HOST_INVOKE, HOST_LOCAL_INVOKE, INVOKE, MACHINE_IPC } from '@shared/ipc'
import type {
  ClientInvokeChannel,
  ClientInvokeContract,
  HostDispatchChannel,
  HostDispatchContract,
  IpcResult
} from '@shared/ipc'
import { githubHttpsUrl } from '@shared/github'
import { PROVIDERS, providerLoginUrl } from '@shared/providers'
import { clientInvokeArgSchemas } from '@shared/schemas'
import type { AppTheme, ClientInfo, ClientPrefs, ClientProfile, MachineInfo } from '@shared/types'
import type { AutostartController } from './client/autostart'
import type { LocalHost } from './client/localHost'
import { isHostInvokeChannel, isHostSendChannel } from './client/machineRouter'
import type { MachineRouter } from './client/machineRouter'
import { MACHINES_UNAVAILABLE_MESSAGE } from './client/remoteMachines'
import type { RemoteMachines } from './client/remoteMachines'
import { probeTcp, viewServer } from './client/serverView'
import { errorMessage } from './host/dispatch'
import type { DocFile, DocsLevelSettings } from '@shared/docs'
import { ClientDocs } from './client/clientDocs'
import type { UpdateChecker } from './updates/updateChecker'
import type { UpdateInstaller } from './updates/updateInstaller'

/** Dónde guarda el visor sus preferencias (`client.json`, ver `client/clientStore.ts`). */
export interface ClientPrefsStore {
  getClientPrefs(): ClientPrefs
  setClientPrefs(patch: Partial<ClientPrefs>): ClientPrefs
}

/** Dónde guarda el visor el «Perfil» de Ajustes de la app (`client.json`). */
export interface ClientProfileStore {
  getProfile(): ClientProfile
  setProfileAlias(alias: string | null): ClientProfile
}

/** La página del inicio de sesión de GitHub, si es https de github.com; si no, lanza sin abrir nada. */
export function githubDeviceUrlToOpen(url: string): string {
  const safe = githubHttpsUrl(url)
  if (!safe) throw new Error('Solo se abren páginas https de github.com.')
  return safe
}

/** La página del inicio de sesión de una cuenta, si es de algún proveedor (`providerLoginUrl`); si no, lanza. */
export function accountDeviceUrlToOpen(url: string): string {
  for (const provider of PROVIDERS) {
    const safe = providerLoginUrl(provider, url)
    if (safe) return safe
  }
  throw new Error('Solo se abren las páginas de inicio de sesión de los proveedores.')
}

/** Lo que necesitan los canales del visor (la ventana y su instalación). */
export interface ClientIpcDeps {
  getWindow(): BrowserWindow | null
  clientInfo: ClientInfo
  prefs: ClientPrefsStore
  /** Aplica el tema elegido: a Windows y los diálogos nativos, al fondo de la ventana y a su barra de título. */
  applyTheme(theme: AppTheme): void
  /** «Perfil» de Ajustes de la app (el alias). */
  profile: ClientProfileStore
  setBadge(count: number, pngDataUrl: string | null): void
  /** Aviso de versión nueva vía GitHub Releases. */
  updates: Pick<UpdateChecker, 'check' | 'open'>
  /** «Actualizar ahora» (ZIP portátil de Windows). */
  installer: Pick<UpdateInstaller, 'install'>
  /** «Parar este equipo»: confirma si hay trabajo vivo, para el anfitrión y cierra la app. false si se cancela. */
  stopMachine(): Promise<boolean>
  /** Las máquinas de la ventana con su estado. */
  machines(): MachineInfo[]
  /** «Arrancar con el sistema» de esta máquina (`client/autostart.ts`). */
  autostart: Pick<AutostartController, 'info' | 'set'>
  /** Las otras máquinas (`client/remoteMachines.ts`); null si no se pudo abrir `machines.json`. */
  remotes(): RemoteMachinesApi | null
  /**
   * Dirección por Tailscale de otra máquina (sin puerto), para abrir sus servidores: la de su conexión (puede ser su
   * otra IP de Tailscale, si la guardada la bloquea este equipo); null si no se sabe.
   */
  machineAddress?(machineId: string): string | null
}

/** Lo que usan los canales `machines:*` de las otras máquinas. */
export type RemoteMachinesApi = Pick<
  RemoteMachines,
  | 'peers'
  | 'pairNew'
  | 'repair'
  | 'rename'
  | 'setIcon'
  | 'disconnect'
  | 'reconnect'
  | 'remove'
  | 'setCollapsed'
  | 'setHiddenSpaces'
>

/** Las otras máquinas, o un error si no se pudo leer su lista. */
function remotesOf(deps: Pick<ClientIpcDeps, 'remotes'>): RemoteMachinesApi {
  const remotes = deps.remotes()
  if (!remotes) throw new Error(MACHINES_UNAVAILABLE_MESSAGE)
  return remotes
}

export interface IpcDeps extends ClientIpcDeps {
  /** El anfitrión de esta máquina (diálogos nativos y canales de ámbito `local`). */
  host: LocalHost
  /** Todas las máquinas de la ventana (también esta): por aquí van los canales envueltos del renderer. */
  router: Pick<MachineRouter, 'invoke' | 'send'>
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

/** `machineId` que manda el renderer en los canales envueltos (un UUID en la práctica). */
const MachineIdArgSchema = z.string().min(1).max(200)

/**
 * Canales del anfitrión que usa el renderer, envueltos con la máquina: solo `HOST_INVOKE` y `HOST_SEND` (los
 * argumentos los valida el anfitrión). Los de `HOST_LOCAL_INVOKE` no pasan: solo los llama este main.
 */
export function registerHostIpc(
  getWindow: () => BrowserWindow | null,
  router: Pick<MachineRouter, 'invoke' | 'send'>
): void {
  ipcMain.handle(
    MACHINE_IPC.invoke,
    async (event, machineId: unknown, channel: unknown, ...raw: unknown[]): Promise<IpcResult<unknown>> => {
      if (!isFromOurWindow(event, getWindow)) return { ok: false, error: 'Origen no permitido' }
      const id = MachineIdArgSchema.safeParse(machineId)
      if (!id.success || !isHostInvokeChannel(channel)) return { ok: false, error: 'Datos no válidos' }
      return router.invoke(id.data, channel, raw)
    }
  )
  ipcMain.on(MACHINE_IPC.send, (event, machineId: unknown, channel: unknown, ...raw: unknown[]) => {
    if (!isFromOurWindow(event, getWindow)) return
    const id = MachineIdArgSchema.safeParse(machineId)
    if (!id.success || !isHostSendChannel(channel)) return
    router.send(id.data, channel, raw)
  })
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
    // Para que `prefers-color-scheme`, los diálogos nativos y la barra de título sigan el tema elegido.
    if (patch.theme !== undefined) deps.applyTheme(next.theme)
    return next
  })
  handleClient(INVOKE.setBadge, getWindow, (count, pngDataUrl) => deps.setBadge(count, pngDataUrl))
  registerProfileAndGithubIpc(deps)

  // La comprobación manual funciona aunque `checkUpdates` esté desactivado. Abrir solo usa URLs de main.
  handleClient(INVOKE.updatesCheck, getWindow, () => deps.updates.check())
  handleClient(INVOKE.updatesOpen, getWindow, (kind) => deps.updates.open(kind))
  // Solo se descarga el ZIP de la última comprobación (github.com/.../releases/download/) y se descomprime.
  handleClient(INVOKE.updatesInstall, getWindow, () => deps.installer.install())

  handleClient(INVOKE.machineStop, getWindow, () => deps.stopMachine())
  handleClient(INVOKE.machinesList, getWindow, () => deps.machines())
  registerMachinesIpc(deps)

  // Este equipo: a los canales de ámbito `local` de su anfitrión (el renderer no puede llamarlos).
  handleClient(INVOKE.thisMachineListenGet, getWindow, () => callHost(host, HOST_LOCAL_INVOKE.listenGet, []))
  handleClient(INVOKE.thisMachineListenSet, getWindow, (patch) => callHost(host, HOST_LOCAL_INVOKE.listenSet, [patch]))
  handleClient(INVOKE.thisMachinePairCreate, getWindow, () => callHost(host, HOST_LOCAL_INVOKE.pairCreate, []))
  handleClient(INVOKE.thisMachinePairCancel, getWindow, () => callHost(host, HOST_LOCAL_INVOKE.pairCancel, []))
  handleClient(INVOKE.thisMachineTailscaleLogin, getWindow, async () => {
    const result = await callHost(host, HOST_LOCAL_INVOKE.tailscaleLogin, [])
    // La página de inicio de sesión de Tailscale (solo https), en el navegador de este equipo.
    if (result.kind === 'url' && new URL(result.url).protocol === 'https:') await shell.openExternal(result.url)
    return result
  })
  handleClient(INVOKE.thisMachineAutostartGet, getWindow, () => deps.autostart.info())
  handleClient(INVOKE.thisMachineAutostartSet, getWindow, (enabled) => deps.autostart.set(enabled))
  // El nombre nuevo llega a la lista de máquinas con `machine:renamed` (antes que esta respuesta).
  handleClient(INVOKE.thisMachineRename, getWindow, async (name) => {
    await callHost(host, HOST_LOCAL_INVOKE.machineRename, [name])
  })
  // El icono nuevo, igual: con `machine:icon-changed` (antes que esta respuesta).
  handleClient(INVOKE.thisMachineSetIcon, getWindow, async (icon) => {
    await callHost(host, HOST_LOCAL_INVOKE.machineSetIcon, [icon])
  })
  // Dictado con el micro de este equipo: solo el anfitrión local (los remotos no tienen estos canales).
  handleClient(INVOKE.thisMachineDictationStatus, getWindow, () => callHost(host, HOST_LOCAL_INVOKE.dictationStatus, []))
  handleClient(INVOKE.thisMachineDictationPrepare, getWindow, () => callHost(host, HOST_LOCAL_INVOKE.dictationPrepare, []))
  handleClient(INVOKE.thisMachineDictationTap, getWindow, () => callHost(host, HOST_LOCAL_INVOKE.dictationTap, []))
  handleClient(INVOKE.thisMachineDictationCancel, getWindow, () => callHost(host, HOST_LOCAL_INVOKE.dictationCancel, []))
}

/**
 * «Perfil» de Ajustes de la app (`profile:*`, en `client.json`) y la página del inicio de sesión de GitHub de
 * cualquier máquina (`github:open-device`, la que da su `github:device`) en el navegador de este equipo: solo https
 * de github.com (zod ya lo ha comprobado; aquí se vuelve a normalizar y se abre la normalizada).
 */
export function registerProfileAndGithubIpc(deps: Pick<ClientIpcDeps, 'getWindow' | 'profile'>): void {
  const { getWindow } = deps
  handleClient(INVOKE.profileGet, getWindow, () => deps.profile.getProfile())
  handleClient(INVOKE.profileSet, getWindow, (alias) => deps.profile.setProfileAlias(alias))
  handleClient(INVOKE.githubOpenDevice, getWindow, async (url) => {
    await shell.openExternal(githubDeviceUrlToOpen(url))
  })
  handleClient(INVOKE.accountOpenDevice, getWindow, async (url) => {
    await shell.openExternal(accountDeviceUrlToOpen(url))
  })
}

/**
 * Las otras máquinas (`machines:*`): emparejar, volver a emparejar, renombrar, cambiar su icono, desconectar,
 * reconectar, quitar, plegar y ocultar spaces, y los equipos de Tailscale del asistente. Los tokens no salen de main.
 */
export function registerMachinesIpc(deps: Pick<ClientIpcDeps, 'getWindow' | 'remotes'>): void {
  const { getWindow } = deps
  handleClient(INVOKE.machinesPeers, getWindow, () => remotesOf(deps).peers())
  handleClient(INVOKE.machinesPair, getWindow, (address, code) => remotesOf(deps).pairNew(address, code))
  handleClient(INVOKE.machinesRepair, getWindow, (machineId, code) => remotesOf(deps).repair(machineId, code))
  handleClient(INVOKE.machinesRename, getWindow, (machineId, name) => remotesOf(deps).rename(machineId, name))
  handleClient(INVOKE.machinesSetIcon, getWindow, (machineId, icon) => remotesOf(deps).setIcon(machineId, icon))
  handleClient(INVOKE.machinesDisconnect, getWindow, (machineId) => remotesOf(deps).disconnect(machineId))
  handleClient(INVOKE.machinesReconnect, getWindow, (machineId) => remotesOf(deps).reconnect(machineId))
  handleClient(INVOKE.machinesRemove, getWindow, (machineId) => remotesOf(deps).remove(machineId))
  handleClient(INVOKE.machinesSetCollapsed, getWindow, (machineId, collapsed) =>
    remotesOf(deps).setCollapsed(machineId, collapsed)
  )
  handleClient(INVOKE.machinesSetHiddenSpaces, getWindow, (machineId, spaceIds) =>
    remotesOf(deps).setHiddenSpaces(machineId, spaceIds)
  )
}

/**
 * Docs (`docs:*` del visor): el PDF y las copias se guardan en este equipo; mostrar, la Papelera y Obsidian solo con
 * la máquina de esta ventana (la ruta la da su anfitrión con `docs:resolve-path`, de ámbito `local`).
 */
export function registerDocsIpc(deps: Pick<IpcDeps, 'getWindow' | 'host' | 'router' | 'machines'>): void {
  const { getWindow, host } = deps
  const docs = new ClientDocs({
    getWindow,
    isLocal: (machineId) => deps.machines().some((m) => m.machineId === machineId && m.isLocal),
    resolveLocal: (level, rel) => callHost(host, HOST_LOCAL_INVOKE.docsResolvePath, [level, rel]),
    readDoc: async (machineId, level, rel) => {
      const result = await deps.router.invoke(machineId, HOST_INVOKE.docsRead, [level, rel])
      if (!result.ok) throw new HostCallError(result.error)
      return result.value as DocFile
    },
    setMachineDirPath: (path) => callHost(host, HOST_LOCAL_INVOKE.docsSetMachineDirPath, [path])
  })
  handleClient(INVOKE.docsPickMachineDir, getWindow, async () => (await docs.pickMachineDir()) as DocsLevelSettings | null)
  handleClient(INVOKE.docsShowInFolder, getWindow, (machineId, level, rel) => docs.showInFolder(machineId, level, rel))
  handleClient(INVOKE.docsTrash, getWindow, (machineId, level, rel) => docs.trash(machineId, level, rel))
  handleClient(INVOKE.docsOpenObsidian, getWindow, (machineId, level) => docs.openObsidian(machineId, level))
  handleClient(INVOKE.docsDragPrepare, getWindow, (machineId, level, rel) => docs.dragPrepare(machineId, level, rel))
  handleClient(INVOKE.docsDragStart, getWindow, () => docs.dragStart())
  handleClient(INVOKE.docsExportPdf, getWindow, (request) => docs.exportPdf(request))
  handleClient(INVOKE.docsSaveCopy, getWindow, (name, content) => docs.saveCopy(name, content))
  handleClient(INVOKE.docsShowSaved, getWindow, () => docs.showSaved())
}

/** Los canales de la ventana: los del anfitrión (por la conexión local) y los del visor. */
export function registerIpc(deps: IpcDeps): void {
  registerHostIpc(deps.getWindow, deps.router)
  registerClientIpc(deps, deps.host)
  registerDocsIpc(deps)
  // Servidores de cualquier máquina: el anfitrión da el puerto; la dirección y la comprobación las pone este visor.
  handleClient(INVOKE.serverView, deps.getWindow, (machineId, serverId) =>
    viewServer(
      {
        invoke: (id, channel, args) => deps.router.invoke(id, channel, args),
        isLocal: (id) => deps.machines().some((m) => m.machineId === id && m.isLocal),
        address: (id) => deps.machineAddress?.(id) ?? null,
        probe: (host, port) => probeTcp(host, port),
        open: (url) => shell.openExternal(url)
      },
      machineId,
      serverId
    )
  )
}
