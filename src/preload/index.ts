// Preload con sandbox: solo electron, las constantes de @shared/ipc y la fábrica sin dependencias de
// @shared/apiFactory (nada de zod ni de Node).
//
// - Canales del visor (`CLIENT_*`): por IPC al main de la ventana, tal cual.
// - Canales del anfitrión: envueltos con la máquina (`MACHINE_IPC`: `host:invoke`, `host:send`, `host:event`). El main
//   de la ventana los encamina a esa máquina. `machine(machineId)` arma la API de cualquier máquina con la misma
//   fábrica (`createMachineApi`); los grupos sueltos (`agents`, `spaces`…) son los de la máquina de esta ventana
//   (`localMachineId`, que llega en `process.argv`).

import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { createMachineApi } from '@shared/apiFactory'
import type { MachineTransport } from '@shared/apiFactory'
import { CLIENT_EVENT, CLIENT_INVOKE, HOST_EVENT, HOST_INVOKE, LOCAL_MACHINE_ARG, MACHINE_IPC } from '@shared/ipc'
import type {
  EventContract,
  HostEventChannel,
  HostInvokeChannel,
  InvokeContract,
  IpcResult,
  MachineApi,
  OrquestaApi
} from '@shared/ipc'

function unwrap<T>(result: IpcResult<T>): T {
  if (result.ok) return result.value
  throw new Error(result.error)
}

// ── Máquinas: canales envueltos ────────────────────────────────────────────────────────────────────────────

/** Oyentes de eventos de los anfitriones, por máquina y canal. Una sola suscripción a `host:event`. */
const machineListeners = new Map<string, Set<(payload: unknown) => void>>()
const listenerKey = (machineId: string, channel: string): string => `${machineId}\n${channel}`

ipcRenderer.on(MACHINE_IPC.event, (_event: IpcRendererEvent, machineId: unknown, channel: unknown, payload: unknown) => {
  if (typeof machineId !== 'string' || typeof channel !== 'string') return
  const set = machineListeners.get(listenerKey(machineId, channel))
  if (!set) return
  for (const listener of [...set]) listener(payload)
})

const transport: MachineTransport = {
  invoke: async (machineId, channel, args) =>
    unwrap((await ipcRenderer.invoke(MACHINE_IPC.invoke, machineId, channel, ...args)) as IpcResult<unknown>),
  send: (machineId, channel, args) => {
    ipcRenderer.send(MACHINE_IPC.send, machineId, channel, ...args)
  },
  on: (machineId, channel, listener) => {
    const key = listenerKey(machineId, channel)
    let set = machineListeners.get(key)
    if (!set) {
      set = new Set()
      machineListeners.set(key, set)
    }
    set.add(listener)
    return () => {
      const current = machineListeners.get(key)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) machineListeners.delete(key)
    }
  }
}

/** La máquina de esta ventana (`--orquesta-local-machine=<id>`, ver `index.ts` de main). */
function readLocalMachineId(): string {
  const prefix = `${LOCAL_MACHINE_ARG}=`
  const arg = process.argv.find((a) => a.startsWith(prefix))
  return arg ? arg.slice(prefix.length) : ''
}

const localMachineId = readLocalMachineId()
const machines = new Map<string, MachineApi>()

function machine(machineId: string): MachineApi {
  let api = machines.get(machineId)
  if (!api) {
    api = createMachineApi(machineId, transport)
    machines.set(machineId, api)
  }
  return api
}

const local = machine(localMachineId)

// ── Canales sueltos ────────────────────────────────────────────────────────────────────────────────────────

const HOST_INVOKE_CHANNELS = new Set<string>(Object.values(HOST_INVOKE))
const HOST_EVENT_CHANNELS = new Set<string>(Object.values(HOST_EVENT))

/** Un canal invoke: los del anfitrión van a la máquina de esta ventana por el canal envuelto. */
async function invoke<C extends keyof InvokeContract>(
  channel: C,
  ...args: InvokeContract[C]['args']
): Promise<InvokeContract[C]['result']> {
  if (HOST_INVOKE_CHANNELS.has(channel)) {
    return transport.invoke(localMachineId, channel as HostInvokeChannel, args) as Promise<InvokeContract[C]['result']>
  }
  return unwrap((await ipcRenderer.invoke(channel, ...args)) as IpcResult<InvokeContract[C]['result']>)
}

/** Un evento: los del anfitrión son los de la máquina de esta ventana. */
function subscribe<C extends keyof EventContract>(
  channel: C,
  listener: (payload: EventContract[C]) => void
): () => void {
  if (HOST_EVENT_CHANNELS.has(channel)) {
    return transport.on(localMachineId, channel as HostEventChannel, (payload) => listener(payload as EventContract[C]))
  }
  const wrapped = (_event: IpcRendererEvent, payload: EventContract[C]): void => listener(payload)
  ipcRenderer.on(channel, wrapped)
  return () => {
    ipcRenderer.removeListener(channel, wrapped)
  }
}

const api: OrquestaApi = {
  app: {
    info: () => invoke(CLIENT_INVOKE.appInfo),
    setBadge: (count, pngDataUrl) => invoke(CLIENT_INVOKE.setBadge, count, pngDataUrl),
    stopMachine: () => invoke(CLIENT_INVOKE.machineStop),
    onMachineStatus: (listener) => subscribe(CLIENT_EVENT.machineStatus, listener)
  },
  host: local.host,
  claude: local.claude,
  accounts: {
    ...local.accounts,
    // Del visor: la página de cualquier máquina se abre en este navegador (main solo abre las de inicio de sesión).
    openDevice: (url) => invoke(CLIENT_INVOKE.accountOpenDevice, url)
  },
  providers: local.providers,
  setup: local.setup,
  github: {
    ...local.github,
    // Del visor: la página de cualquier máquina se abre en este navegador (main solo abre https de github.com).
    openDevice: (url) => invoke(CLIENT_INVOKE.githubOpenDevice, url)
  },
  clientPrefs: {
    get: () => invoke(CLIENT_INVOKE.clientPrefsGet),
    set: (patch) => invoke(CLIENT_INVOKE.clientPrefsSet, patch)
  },
  profile: {
    get: () => invoke(CLIENT_INVOKE.profileGet),
    set: (alias) => invoke(CLIENT_INVOKE.profileSet, alias)
  },
  hostSettings: local.hostSettings,
  limits: local.limits,
  spaces: {
    ...local.spaces,
    add: () => invoke(CLIENT_INVOKE.spacesAdd)
  },
  projects: {
    ...local.projects,
    addExisting: (spaceId) => invoke(CLIENT_INVOKE.projectAddExisting, spaceId)
  },
  folders: local.folders,
  agents: {
    ...local.agents,
    onFocusRequest: (listener) => subscribe(CLIENT_EVENT.focusAgent, listener)
  },
  config: local.config,
  servers: local.servers,
  procs: local.procs,
  clipboard: {
    readText: () => invoke(CLIENT_INVOKE.clipboardRead),
    writeText: (text) => invoke(CLIENT_INVOKE.clipboardWrite, text)
  },
  shell: {
    openExternal: (url) => invoke(CLIENT_INVOKE.openExternal, url),
    openServer: (machineId, serverId) => invoke(CLIENT_INVOKE.serverView, machineId, serverId)
  },
  updates: {
    check: () => invoke(CLIENT_INVOKE.updatesCheck),
    open: (kind) => invoke(CLIENT_INVOKE.updatesOpen, kind),
    onAvailable: (listener) => subscribe(CLIENT_EVENT.updateAvailable, listener),
    install: () => invoke(CLIENT_INVOKE.updatesInstall),
    onProgress: (listener) => subscribe(CLIENT_EVENT.updateProgress, listener)
  },
  // «Este equipo»: los canales de ámbito `local` pasan por el main de la ventana (`CLIENT_INVOKE.thisMachine*`); los
  // del anfitrión, a la máquina de esta ventana.
  thisMachine: {
    tailscale: () => invoke(HOST_INVOKE.tailscaleStatus),
    tailscaleLogin: () => invoke(CLIENT_INVOKE.thisMachineTailscaleLogin),
    listen: () => invoke(CLIENT_INVOKE.thisMachineListenGet),
    setListen: (patch) => invoke(CLIENT_INVOKE.thisMachineListenSet, patch),
    createPairCode: () => invoke(CLIENT_INVOKE.thisMachinePairCreate),
    cancelPairCode: () => invoke(CLIENT_INVOKE.thisMachinePairCancel),
    devices: () => invoke(HOST_INVOKE.devicesList),
    revokeDevice: (deviceId) => invoke(HOST_INVOKE.devicesRevoke, deviceId),
    autostart: () => invoke(CLIENT_INVOKE.thisMachineAutostartGet),
    setAutostart: (enabled) => invoke(CLIENT_INVOKE.thisMachineAutostartSet, enabled),
    rename: (name) => invoke(CLIENT_INVOKE.thisMachineRename, name),
    setIcon: (icon) => invoke(CLIENT_INVOKE.thisMachineSetIcon, icon),
    stop: () => invoke(CLIENT_INVOKE.machineStop),
    onListenChanged: (listener) => subscribe(HOST_EVENT.listenChanged, listener),
    onPairChanged: (listener) => subscribe(HOST_EVENT.pairChanged, listener),
    onDevicesChanged: (listener) => subscribe(HOST_EVENT.devicesChanged, listener)
  },
  // Dictado con el micro de este equipo: por el main de la ventana a los `dictation:*` de ámbito `local`.
  dictation: {
    status: () => invoke(CLIENT_INVOKE.thisMachineDictationStatus),
    prepare: () => invoke(CLIENT_INVOKE.thisMachineDictationPrepare),
    tap: () => invoke(CLIENT_INVOKE.thisMachineDictationTap),
    cancel: () => invoke(CLIENT_INVOKE.thisMachineDictationCancel),
    onState: (listener) => subscribe(HOST_EVENT.dictationState, listener),
    onTranscript: (listener) => subscribe(HOST_EVENT.dictationTranscript, listener)
  },
  docs: {
    pickMachineDir: () => invoke(CLIENT_INVOKE.docsPickMachineDir),
    showInFolder: (machineId, level, rel) => invoke(CLIENT_INVOKE.docsShowInFolder, machineId, level, rel),
    trash: (machineId, level, rel) => invoke(CLIENT_INVOKE.docsTrash, machineId, level, rel),
    openObsidian: (machineId, level) => invoke(CLIENT_INVOKE.docsOpenObsidian, machineId, level),
    dragPrepare: (machineId, level, rel) => invoke(CLIENT_INVOKE.docsDragPrepare, machineId, level, rel),
    dragStart: () => invoke(CLIENT_INVOKE.docsDragStart),
    exportPdf: (request) => invoke(CLIENT_INVOKE.docsExportPdf, request),
    saveCopy: (name, content) => invoke(CLIENT_INVOKE.docsSaveCopy, name, content),
    showSaved: () => invoke(CLIENT_INVOKE.docsShowSaved)
  },
  localMachineId,
  machines: {
    list: () => invoke(CLIENT_INVOKE.machinesList),
    onChanged: (listener) => subscribe(CLIENT_EVENT.machinesChanged, listener),
    peers: () => invoke(CLIENT_INVOKE.machinesPeers),
    pair: (address, code) => invoke(CLIENT_INVOKE.machinesPair, address, code),
    repair: (machineId, code) => invoke(CLIENT_INVOKE.machinesRepair, machineId, code),
    rename: (machineId, name) => invoke(CLIENT_INVOKE.machinesRename, machineId, name),
    setIcon: (machineId, icon) => invoke(CLIENT_INVOKE.machinesSetIcon, machineId, icon),
    disconnect: (machineId) => invoke(CLIENT_INVOKE.machinesDisconnect, machineId),
    reconnect: (machineId) => invoke(CLIENT_INVOKE.machinesReconnect, machineId),
    remove: (machineId) => invoke(CLIENT_INVOKE.machinesRemove, machineId),
    setCollapsed: (machineId, collapsed) => invoke(CLIENT_INVOKE.machinesSetCollapsed, machineId, collapsed),
    setHiddenSpaces: (machineId, spaceIds) => invoke(CLIENT_INVOKE.machinesSetHiddenSpaces, machineId, spaceIds)
  },
  machine
}

contextBridge.exposeInMainWorld('orquesta', api)
