// Preload con sandbox: solo electron y las constantes de @shared/ipc (nada de zod ni de Node).
// Los canales del anfitrión y los del visor van por el mismo IPC al main de la ventana, que pasa los del
// anfitrión al de esta máquina por su conexión local. Con varias máquinas irán envueltos (`host:invoke`,
// `host:send`, `host:event`) y este objeto se armará igual.

import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { EVENT, INVOKE, SEND } from '@shared/ipc'
import type { EventContract, InvokeContract, IpcResult, OrquestaApi, SendContract } from '@shared/ipc'

async function invoke<C extends keyof InvokeContract>(
  channel: C,
  ...args: InvokeContract[C]['args']
): Promise<InvokeContract[C]['result']> {
  const result = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<InvokeContract[C]['result']>
  if (result.ok) return result.value
  throw new Error(result.error)
}

function send<C extends keyof SendContract>(channel: C, ...args: SendContract[C]): void {
  ipcRenderer.send(channel, ...args)
}

function subscribe<C extends keyof EventContract>(
  channel: C,
  listener: (payload: EventContract[C]) => void
): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: EventContract[C]): void => listener(payload)
  ipcRenderer.on(channel, wrapped)
  return () => {
    ipcRenderer.removeListener(channel, wrapped)
  }
}

const api: OrquestaApi = {
  app: {
    info: () => invoke(INVOKE.appInfo),
    setBadge: (count, pngDataUrl) => invoke(INVOKE.setBadge, count, pngDataUrl),
    stopMachine: () => invoke(INVOKE.machineStop),
    onMachineStatus: (listener) => subscribe(EVENT.machineStatus, listener)
  },
  host: {
    info: () => invoke(INVOKE.hostInfo)
  },
  claude: {
    recheck: () => invoke(INVOKE.claudeRecheck),
    authStatus: () => invoke(INVOKE.claudeAuthStatus)
  },
  accounts: {
    list: () => invoke(INVOKE.accountsList),
    refresh: () => invoke(INVOKE.accountsRefresh),
    create: (name, cols, rows) => invoke(INVOKE.accountCreate, name, cols, rows),
    rename: (accountId, name) => invoke(INVOKE.accountRename, accountId, name),
    remove: (accountId) => invoke(INVOKE.accountRemove, accountId),
    login: (accountId, cols, rows) => invoke(INVOKE.accountLogin, accountId, cols, rows),
    logout: (accountId) => invoke(INVOKE.accountLogout, accountId),
    setDefault: (accountId) => invoke(INVOKE.accountSetDefault, accountId),
    setSpace: (spaceId, accountId) => invoke(INVOKE.accountSetSpace, spaceId, accountId),
    setRepo: (projectPath, accountId) => invoke(INVOKE.accountSetRepo, projectPath, accountId),
    onChanged: (listener) => subscribe(EVENT.accountsChanged, listener)
  },
  setup: {
    run: (task, cols, rows) => invoke(INVOKE.setupRun, task, cols, rows),
    onUpdate: (listener) => subscribe(EVENT.setupUpdate, listener)
  },
  clientPrefs: {
    get: () => invoke(INVOKE.clientPrefsGet),
    set: (patch) => invoke(INVOKE.clientPrefsSet, patch)
  },
  hostSettings: {
    get: () => invoke(INVOKE.hostSettingsGet),
    set: (patch) => invoke(INVOKE.hostSettingsSet, patch)
  },
  limits: {
    get: () => invoke(INVOKE.rateLimitsGet),
    onUpdate: (listener) => subscribe(EVENT.rateLimits, listener)
  },
  spaces: {
    list: () => invoke(INVOKE.spacesList),
    add: () => invoke(INVOKE.spacesAdd),
    remove: (spaceId) => invoke(INVOKE.spacesRemove, spaceId),
    setActive: (spaceId) => invoke(INVOKE.spacesSetActive, spaceId),
    scan: (spaceId) => invoke(INVOKE.spacesScan, spaceId)
  },
  projects: {
    inspect: (projectPath) => invoke(INVOKE.projectInspect, projectPath),
    create: (spaceId, name) => invoke(INVOKE.projectCreate, spaceId, name),
    addExisting: (spaceId) => invoke(INVOKE.projectAddExisting, spaceId),
    initPending: (token) => invoke(INVOKE.projectInitPending, token),
    removeExternal: (spaceId, projectPath) => invoke(INVOKE.projectRemoveExternal, spaceId, projectPath)
  },
  agents: {
    list: () => invoke(INVOKE.agentsList),
    launch: (request) => invoke(INVOKE.agentLaunch, request),
    close: (agentId) => invoke(INVOKE.agentClose, agentId),
    dismiss: (agentId) => invoke(INVOKE.agentDismiss, agentId),
    getBuffer: (agentId) => invoke(INVOKE.agentBuffer, agentId),
    write: (agentId, data) => send(SEND.agentWrite, agentId, data),
    resize: (agentId, cols, rows) => send(SEND.agentResize, agentId, cols, rows),
    onData: (listener) => subscribe(EVENT.agentData, listener),
    onUpdate: (listener) => subscribe(EVENT.agentUpdate, listener),
    onAlert: (listener) => subscribe(EVENT.agentAlert, listener),
    onFocusRequest: (listener) => subscribe(EVENT.focusAgent, listener),
    peekSubagent: (agentId, subagentId) => invoke(INVOKE.agentSubagentPeek, agentId, subagentId),
    setColor: (agentId, color) => invoke(INVOKE.agentSetColor, agentId, color),
    rename: (agentId, title) => invoke(INVOKE.agentRename, agentId, title),
    respondRequest: (agentId, requestId, response) => invoke(INVOKE.agentRespondRequest, agentId, requestId, response),
    history: () => invoke(INVOKE.agentsHistory),
    resume: (agentId, cols, rows) => invoke(INVOKE.agentResume, agentId, cols, rows),
    restart: (agentId, cols, rows) => invoke(INVOKE.agentRestart, agentId, cols, rows),
    archive: (agentId) => invoke(INVOKE.agentArchive, agentId),
    restore: (agentId) => invoke(INVOKE.agentRestore, agentId),
    forget: (agentId) => invoke(INVOKE.agentForget, agentId),
    worktreeStatus: (agentId) => invoke(INVOKE.worktreeStatus, agentId),
    removeWorktree: (agentId, force) => invoke(INVOKE.worktreeRemove, agentId, force)
  },
  config: {
    overview: (projectPath) => invoke(INVOKE.configOverview, projectPath),
    read: (projectPath, ref) => invoke(INVOKE.configRead, projectPath, ref),
    preview: (projectPath, edit) => invoke(INVOKE.configPreview, projectPath, edit),
    apply: (projectPath, edit, baseHashes) => invoke(INVOKE.configApply, projectPath, edit, baseHashes),
    watch: (projectPath) => invoke(INVOKE.configWatch, projectPath),
    onChanged: (listener) => subscribe(EVENT.configChanged, listener)
  },
  servers: {
    list: () => invoke(INVOKE.serversList),
    save: (input) => invoke(INVOKE.serverSave, input),
    remove: (serverId) => invoke(INVOKE.serverDelete, serverId),
    detect: (projectPath) => invoke(INVOKE.serverDetect, projectPath),
    start: (serverId, force, cols, rows) => invoke(INVOKE.serverStart, serverId, force, cols, rows),
    stop: (serverId) => invoke(INVOKE.serverStop, serverId),
    restart: (serverId, cols, rows) => invoke(INVOKE.serverRestart, serverId, cols, rows),
    openTarget: (serverId) => invoke(INVOKE.serverOpen, serverId),
    onUpdate: (listener) => subscribe(EVENT.serverUpdate, listener),
    onRemoved: (listener) => subscribe(EVENT.serverRemoved, listener)
  },
  procs: {
    getBuffer: (procId) => invoke(INVOKE.procBuffer, procId),
    write: (procId, data) => send(SEND.procWrite, procId, data),
    resize: (procId, cols, rows) => send(SEND.procResize, procId, cols, rows),
    onData: (listener) => subscribe(EVENT.procData, listener)
  },
  clipboard: {
    readText: () => invoke(INVOKE.clipboardRead),
    writeText: (text) => invoke(INVOKE.clipboardWrite, text)
  },
  shell: {
    openExternal: (url) => invoke(INVOKE.openExternal, url)
  },
  updates: {
    check: () => invoke(INVOKE.updatesCheck),
    open: (kind) => invoke(INVOKE.updatesOpen, kind),
    onAvailable: (listener) => subscribe(EVENT.updateAvailable, listener),
    install: () => invoke(INVOKE.updatesInstall),
    onProgress: (listener) => subscribe(EVENT.updateProgress, listener)
  }
}

contextBridge.exposeInMainWorld('orquesta', api)
