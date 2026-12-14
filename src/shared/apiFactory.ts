// La API del anfitrión de una máquina sobre un transporte cualquiera. La usa el preload (con sandbox) para armar
// `window.orquesta.machine(machineId)` sobre los canales envueltos (`MACHINE_IPC`): el mismo código para la máquina
// de la ventana y para las demás. Sin dependencias en ejecución salvo las constantes de `ipc.ts`.

import { HOST_EVENT, HOST_INVOKE, HOST_SEND } from './ipc'
import type {
  HostEventChannel,
  HostEventContract,
  HostInvokeChannel,
  HostInvokeContract,
  HostSendChannel,
  HostSendContract,
  MachineApi
} from './ipc'

/** Cómo llega una llamada al anfitrión de una máquina (en el preload, por IPC al main de la ventana). */
export interface MachineTransport {
  /** Devuelve el valor o lanza un `Error` con el mensaje (en español) del anfitrión. */
  invoke(machineId: string, channel: HostInvokeChannel, args: unknown[]): Promise<unknown>
  send(machineId: string, channel: HostSendChannel, args: unknown[]): void
  /** Eventos de ese canal de esa máquina. Devuelve la baja. */
  on(machineId: string, channel: HostEventChannel, listener: (payload: unknown) => void): () => void
}

export function createMachineApi(machineId: string, transport: MachineTransport): MachineApi {
  const invoke = <C extends HostInvokeChannel>(
    channel: C,
    ...args: HostInvokeContract[C]['args']
  ): Promise<HostInvokeContract[C]['result']> =>
    transport.invoke(machineId, channel, args) as Promise<HostInvokeContract[C]['result']>

  const send = <C extends HostSendChannel>(channel: C, ...args: HostSendContract[C]): void => {
    transport.send(machineId, channel, args)
  }

  const on = <C extends HostEventChannel>(
    channel: C,
    listener: (payload: HostEventContract[C]) => void
  ): (() => void) => transport.on(machineId, channel, (payload) => listener(payload as HostEventContract[C]))

  return {
    machineId,
    host: {
      info: () => invoke(HOST_INVOKE.hostInfo)
    },
    claude: {
      recheck: () => invoke(HOST_INVOKE.claudeRecheck),
      authStatus: () => invoke(HOST_INVOKE.claudeAuthStatus)
    },
    accounts: {
      list: () => invoke(HOST_INVOKE.accountsList),
      refresh: () => invoke(HOST_INVOKE.accountsRefresh),
      create: (name, cols, rows) => invoke(HOST_INVOKE.accountCreate, name, cols, rows),
      createFor: (provider, name, cols, rows) => invoke(HOST_INVOKE.accountCreateFor, provider, name, cols, rows),
      rename: (accountId, name) => invoke(HOST_INVOKE.accountRename, accountId, name),
      remove: (accountId) => invoke(HOST_INVOKE.accountRemove, accountId),
      login: (accountId, cols, rows) => invoke(HOST_INVOKE.accountLogin, accountId, cols, rows),
      logout: (accountId) => invoke(HOST_INVOKE.accountLogout, accountId),
      setDefault: (accountId) => invoke(HOST_INVOKE.accountSetDefault, accountId),
      setSpace: (spaceId, accountId) => invoke(HOST_INVOKE.accountSetSpace, spaceId, accountId),
      setRepo: (projectPath, accountId) => invoke(HOST_INVOKE.accountSetRepo, projectPath, accountId),
      onChanged: (listener) => on(HOST_EVENT.accountsChanged, listener),
      onDevice: (listener) => on(HOST_EVENT.accountDevice, listener)
    },
    providers: {
      models: (provider, accountId) => invoke(HOST_INVOKE.providerModels, provider, accountId)
    },
    setup: {
      run: (task, cols, rows) => invoke(HOST_INVOKE.setupRun, task, cols, rows),
      onUpdate: (listener) => on(HOST_EVENT.setupUpdate, listener)
    },
    github: {
      // Sin opciones no se manda nada: por el protocolo, `[undefined]` llegaría como `[null]` y no vale.
      status: (options) =>
        options === undefined ? invoke(HOST_INVOKE.githubStatus) : invoke(HOST_INVOKE.githubStatus, options),
      tasks: () => invoke(HOST_INVOKE.githubTasks),
      onChanged: (listener) => on(HOST_EVENT.githubChanged, listener),
      onDevice: (listener) => on(HOST_EVENT.githubDevice, listener)
    },
    hostSettings: {
      get: () => invoke(HOST_INVOKE.hostSettingsGet),
      set: (patch) => invoke(HOST_INVOKE.hostSettingsSet, patch)
    },
    limits: {
      get: () => invoke(HOST_INVOKE.rateLimitsGet),
      onUpdate: (listener) => on(HOST_EVENT.rateLimits, listener)
    },
    spaces: {
      list: () => invoke(HOST_INVOKE.spacesList),
      remove: (spaceId) => invoke(HOST_INVOKE.spacesRemove, spaceId),
      setActive: (spaceId) => invoke(HOST_INVOKE.spacesSetActive, spaceId),
      scan: (spaceId) => invoke(HOST_INVOKE.spacesScan, spaceId),
      addFromHandle: (handle) => invoke(HOST_INVOKE.spacesAddFromHandle, handle)
    },
    projects: {
      inspect: (projectPath) => invoke(HOST_INVOKE.projectInspect, projectPath),
      create: (spaceId, name) => invoke(HOST_INVOKE.projectCreate, spaceId, name),
      addFromHandle: (spaceId, handle) => invoke(HOST_INVOKE.projectAddFromHandle, spaceId, handle),
      initPending: (token) => invoke(HOST_INVOKE.projectInitPending, token),
      removeExternal: (spaceId, projectPath) => invoke(HOST_INVOKE.projectRemoveExternal, spaceId, projectPath)
    },
    folders: {
      browse: (handle) => invoke(HOST_INVOKE.fsBrowse, handle)
    },
    agents: {
      list: () => invoke(HOST_INVOKE.agentsList),
      launch: (request) => invoke(HOST_INVOKE.agentLaunch, request),
      close: (agentId) => invoke(HOST_INVOKE.agentClose, agentId),
      dismiss: (agentId) => invoke(HOST_INVOKE.agentDismiss, agentId),
      getBuffer: (agentId, since) =>
        since ? invoke(HOST_INVOKE.agentBuffer, agentId, since) : invoke(HOST_INVOKE.agentBuffer, agentId),
      release: (agentId) => send(HOST_SEND.agentRelease, agentId),
      write: (agentId, data) => send(HOST_SEND.agentWrite, agentId, data),
      resize: (agentId, cols, rows) => send(HOST_SEND.agentResize, agentId, cols, rows),
      onData: (listener) => on(HOST_EVENT.agentData, listener),
      onSize: (listener) => on(HOST_EVENT.agentSize, listener),
      onUpdate: (listener) => on(HOST_EVENT.agentUpdate, listener),
      onAlert: (listener) => on(HOST_EVENT.agentAlert, listener),
      peekSubagent: (agentId, subagentId) => invoke(HOST_INVOKE.agentSubagentPeek, agentId, subagentId),
      watchTurn: (agentIds) => invoke(HOST_INVOKE.agentTurnWatch, agentIds),
      onTurn: (listener) => on(HOST_EVENT.agentTurn, listener),
      turnTimeline: (agentId, request) => invoke(HOST_INVOKE.agentTurnTimeline, agentId, request),
      setColor: (agentId, color) => invoke(HOST_INVOKE.agentSetColor, agentId, color),
      rename: (agentId, title) => invoke(HOST_INVOKE.agentRename, agentId, title),
      respondRequest: (agentId, requestId, response) =>
        invoke(HOST_INVOKE.agentRespondRequest, agentId, requestId, response),
      history: () => invoke(HOST_INVOKE.agentsHistory),
      resume: (agentId, cols, rows) => invoke(HOST_INVOKE.agentResume, agentId, cols, rows),
      restart: (agentId, cols, rows) => invoke(HOST_INVOKE.agentRestart, agentId, cols, rows),
      archive: (agentId) => invoke(HOST_INVOKE.agentArchive, agentId),
      restore: (agentId) => invoke(HOST_INVOKE.agentRestore, agentId),
      forget: (agentId) => invoke(HOST_INVOKE.agentForget, agentId),
      worktreeStatus: (agentId) => invoke(HOST_INVOKE.worktreeStatus, agentId),
      removeWorktree: (agentId, force) => invoke(HOST_INVOKE.worktreeRemove, agentId, force)
    },
    config: {
      overview: (projectPath) => invoke(HOST_INVOKE.configOverview, projectPath),
      read: (projectPath, ref) => invoke(HOST_INVOKE.configRead, projectPath, ref),
      preview: (projectPath, edit) => invoke(HOST_INVOKE.configPreview, projectPath, edit),
      apply: (projectPath, edit, baseHashes) => invoke(HOST_INVOKE.configApply, projectPath, edit, baseHashes),
      watch: (projectPath) => invoke(HOST_INVOKE.configWatch, projectPath),
      onChanged: (listener) => on(HOST_EVENT.configChanged, listener)
    },
    configLevels: {
      overview: (level) => invoke(HOST_INVOKE.configLevelOverview, level),
      read: (level, ref) => invoke(HOST_INVOKE.configLevelRead, level, ref),
      preview: (level, edit) => invoke(HOST_INVOKE.configLevelPreview, level, edit),
      apply: (level, edit, baseHashes) => invoke(HOST_INVOKE.configLevelApply, level, edit, baseHashes),
      watch: (level) => invoke(HOST_INVOKE.configLevelWatch, level)
    },
    cascade: {
      view: (level) => invoke(HOST_INVOKE.cascadeView, level),
      setOptOut: (level, section, name, off) => invoke(HOST_INVOKE.cascadeSetOptOut, level, section, name, off),
      approveMcp: (level, name, fingerprint) => invoke(HOST_INVOKE.cascadeApproveMcp, level, name, fingerprint)
    },
    agentDefaults: {
      get: (level) => invoke(HOST_INVOKE.agentDefaultsGetLevel, level),
      set: (level, change) => invoke(HOST_INVOKE.agentDefaultsSetLevel, level, change)
    },
    providerDefaults: {
      get: (provider, level) => invoke(HOST_INVOKE.providerDefaultsGetLevel, provider, level),
      set: (provider, level, change) => invoke(HOST_INVOKE.providerDefaultsSetLevel, provider, level, change)
    },
    servers: {
      list: () => invoke(HOST_INVOKE.serversList),
      save: (input) => invoke(HOST_INVOKE.serverSave, input),
      remove: (serverId) => invoke(HOST_INVOKE.serverDelete, serverId),
      detect: (projectPath) => invoke(HOST_INVOKE.serverDetect, projectPath),
      start: (serverId, force, cols, rows) => invoke(HOST_INVOKE.serverStart, serverId, force, cols, rows),
      stop: (serverId) => invoke(HOST_INVOKE.serverStop, serverId),
      restart: (serverId, cols, rows) => invoke(HOST_INVOKE.serverRestart, serverId, cols, rows),
      openTarget: (serverId) => invoke(HOST_INVOKE.serverOpen, serverId),
      onUpdate: (listener) => on(HOST_EVENT.serverUpdate, listener),
      onRemoved: (listener) => on(HOST_EVENT.serverRemoved, listener)
    },
    procs: {
      getBuffer: (procId, since) =>
        since ? invoke(HOST_INVOKE.procBuffer, procId, since) : invoke(HOST_INVOKE.procBuffer, procId),
      release: (procId) => send(HOST_SEND.procRelease, procId),
      write: (procId, data) => send(HOST_SEND.procWrite, procId, data),
      resize: (procId, cols, rows) => send(HOST_SEND.procResize, procId, cols, rows),
      onData: (listener) => on(HOST_EVENT.procData, listener),
      onSize: (listener) => on(HOST_EVENT.procSize, listener)
    },
    devices: {
      list: () => invoke(HOST_INVOKE.devicesList),
      revoke: (deviceId) => invoke(HOST_INVOKE.devicesRevoke, deviceId),
      onChanged: (listener) => on(HOST_EVENT.devicesChanged, listener)
    },
    health: {
      get: () => invoke(HOST_INVOKE.healthGet),
      watch: () => invoke(HOST_INVOKE.healthWatch),
      onSample: (listener) => on(HOST_EVENT.machineHealth, listener)
    },
    availability: {
      get: () => invoke(HOST_INVOKE.availabilityGet),
      applyOffice: (plan) => invoke(HOST_INVOKE.powerApply, plan),
      restore: (plan) => invoke(HOST_INVOKE.powerRestore, plan),
      onChange: (listener) => on(HOST_EVENT.machineAvailability, listener)
    },
    backup: {
      status: (projectPath) => invoke(HOST_INVOKE.backupStatus, projectPath),
      set: (projectPath, patch) => invoke(HOST_INVOKE.backupSet, projectPath, patch),
      runNow: (projectPath) => invoke(HOST_INVOKE.backupRunNow, projectPath),
      list: (projectPath) => invoke(HOST_INVOKE.backupList, projectPath),
      restore: (projectPath, ref) => invoke(HOST_INVOKE.backupRestore, projectPath, ref),
      delete: (projectPath, scope) => invoke(HOST_INVOKE.backupDelete, projectPath, scope),
      createRepo: (projectPath) => invoke(HOST_INVOKE.backupCreateRepo, projectPath),
      onChanged: (listener) => on(HOST_EVENT.backupChanged, listener)
    },
    docs: {
      roots: () => invoke(HOST_INVOKE.docsRoots),
      tree: (level) => invoke(HOST_INVOKE.docsTree, level),
      read: (level, rel) => invoke(HOST_INVOKE.docsRead, level, rel),
      write: (level, rel, content, baseHash) => invoke(HOST_INVOKE.docsWrite, level, rel, content, baseHash),
      create: (level, dirRel, name, kind) => invoke(HOST_INVOKE.docsCreate, level, dirRel, name, kind),
      createRoot: (level) => invoke(HOST_INVOKE.docsCreateRoot, level),
      toggleTask: (level, rel, line, expected) => invoke(HOST_INVOKE.docsToggleTask, level, rel, line, expected),
      readAsset: (level, rel) => invoke(HOST_INVOKE.docsReadAsset, level, rel),
      watch: (levels) => invoke(HOST_INVOKE.docsWatch, levels),
      setLevel: (level, patch) => invoke(HOST_INVOKE.docsSetLevel, level, patch),
      setMachineDir: (handle) => invoke(HOST_INVOKE.docsSetMachineDir, handle),
      onChanged: (listener) => on(HOST_EVENT.docsChanged, listener)
    },
    assist: {
      get: () => invoke(HOST_INVOKE.assistGet),
      configure: (patch) => invoke(HOST_INVOKE.assistConfigure, patch),
      send: (text) => invoke(HOST_INVOKE.assistSend, text),
      newConversation: () => invoke(HOST_INVOKE.assistNewConversation),
      pause: (paused) => invoke(HOST_INVOKE.assistPause, paused),
      addGrant: (grant) => invoke(HOST_INVOKE.assistGrantAdd, grant),
      revokeGrant: (grantId) => invoke(HOST_INVOKE.assistGrantRevoke, grantId),
      respond: (proposalId, decision, edit) =>
        edit ? invoke(HOST_INVOKE.assistRespond, proposalId, decision, edit) : invoke(HOST_INVOKE.assistRespond, proposalId, decision),
      undo: (activityId) => invoke(HOST_INVOKE.assistUndo, activityId),
      onChanged: (listener) => on(HOST_EVENT.assistChanged, listener),
      onSeen: (listener) => on(HOST_EVENT.assistSeen, listener)
    }
  }
}
