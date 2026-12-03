// Preload con sandbox: solo electron y las constantes de @shared/ipc (nada de zod ni de Node).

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
    setBadge: (count, pngDataUrl) => invoke(INVOKE.setBadge, count, pngDataUrl)
  },
  settings: {
    get: () => invoke(INVOKE.settingsGet),
    set: (patch) => invoke(INVOKE.settingsSet, patch)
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
    inspect: (projectPath) => invoke(INVOKE.projectInspect, projectPath)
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
    onFocusRequest: (listener) => subscribe(EVENT.focusAgent, listener)
  },
  clipboard: {
    readText: () => invoke(INVOKE.clipboardRead),
    writeText: (text) => invoke(INVOKE.clipboardWrite, text)
  },
  shell: {
    openExternal: (url) => invoke(INVOKE.openExternal, url)
  }
}

contextBridge.exposeInMainWorld('orquesta', api)
