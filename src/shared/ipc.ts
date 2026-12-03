// Contrato IPC. Este archivo no importa nada en tiempo de ejecución salvo sus propias constantes,
// para que el preload (con sandbox) no arrastre dependencias. Los esquemas zod están en schemas.ts.

import type {
  AgentBufferSnapshot,
  AgentDataEvent,
  AgentInfo,
  AppInfo,
  LaunchRequest,
  Project,
  ProjectInspection,
  Space,
  SpacesState
} from './types'

/** Canales renderer → main con respuesta (`ipcRenderer.invoke` / `ipcMain.handle`). */
export const INVOKE = {
  appInfo: 'app:info',
  spacesList: 'spaces:list',
  /** Abre `dialog.showOpenDialog` en main. Devuelve null si se cancela. */
  spacesAdd: 'spaces:add',
  /** La confirmación la pide el renderer antes de llamar. */
  spacesRemove: 'spaces:remove',
  spacesSetActive: 'spaces:set-active',
  spacesScan: 'spaces:scan',
  projectInspect: 'project:inspect',
  agentsList: 'agents:list',
  agentLaunch: 'agent:launch',
  /** Salida limpia con tiempo límite y luego kill. Resuelve cuando el proceso ha terminado. */
  agentClose: 'agent:close',
  /** Quita de la sesión la pestaña de un agente ya cerrado (el registro persistido se conserva). */
  agentDismiss: 'agent:dismiss',
  agentBuffer: 'agent:buffer',
  clipboardRead: 'clipboard:read',
  clipboardWrite: 'clipboard:write',
  /** Solo http y https; main lo valida. */
  openExternal: 'shell:open-external'
} as const

/** Canales renderer → main sin respuesta (`ipcRenderer.send` / `ipcMain.on`). */
export const SEND = {
  agentWrite: 'agent:write',
  agentResize: 'agent:resize'
} as const

/** Canales main → renderer (`webContents.send` / `ipcRenderer.on`). */
export const EVENT = {
  agentData: 'agent:data',
  /** Cualquier cambio de estado, pid, rama o registro de un agente. */
  agentUpdate: 'agent:update'
} as const

type Values<T> = T[keyof T]
export type InvokeChannel = Values<typeof INVOKE>
export type SendChannel = Values<typeof SEND>
export type EventChannel = Values<typeof EVENT>

/** Argumentos y resultado de cada canal invoke. */
export interface InvokeContract {
  [INVOKE.appInfo]: { args: []; result: AppInfo }
  [INVOKE.spacesList]: { args: []; result: SpacesState }
  [INVOKE.spacesAdd]: { args: []; result: Space | null }
  [INVOKE.spacesRemove]: { args: [spaceId: string]; result: SpacesState }
  [INVOKE.spacesSetActive]: { args: [spaceId: string]; result: SpacesState }
  [INVOKE.spacesScan]: { args: [spaceId: string]; result: Project[] }
  [INVOKE.projectInspect]: { args: [projectPath: string]; result: ProjectInspection }
  [INVOKE.agentsList]: { args: []; result: AgentInfo[] }
  [INVOKE.agentLaunch]: { args: [request: LaunchRequest]; result: AgentInfo }
  [INVOKE.agentClose]: { args: [agentId: string]; result: AgentInfo }
  [INVOKE.agentDismiss]: { args: [agentId: string]; result: void }
  [INVOKE.agentBuffer]: { args: [agentId: string]; result: AgentBufferSnapshot }
  [INVOKE.clipboardRead]: { args: []; result: string }
  [INVOKE.clipboardWrite]: { args: [text: string]; result: void }
  [INVOKE.openExternal]: { args: [url: string]; result: void }
}

export interface SendContract {
  [SEND.agentWrite]: [agentId: string, data: string]
  [SEND.agentResize]: [agentId: string, cols: number, rows: number]
}

export interface EventContract {
  [EVENT.agentData]: AgentDataEvent
  [EVENT.agentUpdate]: AgentInfo
}

/**
 * Respuesta de todos los handlers invoke en main. El preload la desenvuelve:
 * devuelve `value` o lanza `new Error(error)` con el mensaje en español, sin el prefijo de Electron.
 */
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** Lo que el preload expone en `window.orquesta`. */
export interface OrquestaApi {
  app: {
    info(): Promise<AppInfo>
  }
  spaces: {
    list(): Promise<SpacesState>
    add(): Promise<Space | null>
    remove(spaceId: string): Promise<SpacesState>
    setActive(spaceId: string): Promise<SpacesState>
    scan(spaceId: string): Promise<Project[]>
  }
  projects: {
    inspect(projectPath: string): Promise<ProjectInspection>
  }
  agents: {
    list(): Promise<AgentInfo[]>
    launch(request: LaunchRequest): Promise<AgentInfo>
    close(agentId: string): Promise<AgentInfo>
    dismiss(agentId: string): Promise<void>
    getBuffer(agentId: string): Promise<AgentBufferSnapshot>
    write(agentId: string, data: string): void
    resize(agentId: string, cols: number, rows: number): void
    /** Devuelve la función para darse de baja. */
    onData(listener: (event: AgentDataEvent) => void): () => void
    onUpdate(listener: (info: AgentInfo) => void): () => void
  }
  clipboard: {
    readText(): Promise<string>
    writeText(text: string): Promise<void>
  }
  shell: {
    openExternal(url: string): Promise<void>
  }
}
