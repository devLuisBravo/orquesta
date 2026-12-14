// Estado principal de la interfaz. Todo lo que viene de un anfitrión es de una máquina (hoy, solo la de esta
// ventana): cada agente, space, proyecto, servidor y terminal lleva su `machineId` y se identifica con una clave
// compuesta (`lib/machines.ts`: `agentKey`, `serverKey`, `spaceKey`, `projectKey`, `machineKey`). Los paneles, lo
// visto, los borradores, la memoria de la interfaz y las terminales usan esas claves; las llamadas van a la máquina
// de cada cosa (`machineApi`). Las cuentas y las tareas de bienvenida de esta máquina van en `accounts` y
// `setupTasks`; las de las otras conectadas, en `remoteAccounts` y `remoteSetupTasks` (por `machineId`).
import { create } from 'zustand'
import {
  DEFAULT_CLIENT_PREFS,
  DEFAULT_HOST_SETTINGS,
  isProviderInstallTask,
  type AccountsState,
  type AgentColor,
  type AppInfo,
  type ClientInfo,
  type ClientPrefs,
  type DevServerConfigInput,
  type HostInfo,
  type HostSettings,
  type LaunchRequest,
  type MachineInfo,
  type ProjectAddResult,
  type SetupTask,
  type SetupTaskInfo,
  type SpacesState
} from '@shared/types'
import type { MachineApi } from '@shared/ipc'
import { apiFor, errorMessage, getApi, localMachineId as readLocalMachineId, machineApi } from '@renderer/lib/api'
import { baseName, isAlive } from '@renderer/lib/format'
import { cascadeCloseLabel, liveChildren } from '@renderer/lib/agentLinks'
import { markSeen, seenAfterChange, type SeenDone } from '@renderer/lib/agentState'
import { needsYouCount } from '@renderer/lib/agentsView'
import { nextPendingAgent, pendingQueue } from '@renderer/lib/pending'
import { focusQueue, nextInQueue } from '@renderer/lib/focus'
import { waitForState } from '@renderer/lib/waitFor'
import { drawBadge } from '@renderer/lib/badge'
import { playSound } from '@renderer/lib/sounds'
import { belongsToSpace, detectWindows, samePath, spaceOfProject } from '@renderer/lib/paths'
import { isServerActive, serverUnreachableText } from '@renderer/lib/servers'
import { getLastTerminalSize, terminalSource } from '@renderer/lib/terminalBus'
import * as panes from '@renderer/lib/panes'
import type { AppSettingsSection } from '@renderer/lib/appSettings'
import { agentDefaults, launchRequest, renamedTitle } from '@renderer/lib/newAgent'
import { agentColor } from '@renderer/lib/agentColors'
import { useSettingsStore } from './settingsStore'
import { isRepoTarget, machineLevels, repoTarget } from '@renderer/lib/settings/levels'
import { EMPTY_LAYOUT, focusedPane, samePane, type Pane, type PaneLayout } from '@renderer/lib/panes'
import {
  loadSavedUi,
  mergeMemory,
  restorePosition,
  toSavedLayout,
  UI_STORAGE_KEY,
  visibleLayout,
  type CenterMode,
  type RightTab,
  type SavedLayout,
  type SavedUi
} from '@renderer/lib/uiMemory'
import { dormantIds } from '@renderer/lib/history'
import { projectToOpen, trimUsedAt, type UsedAt } from '@renderer/lib/recent'
import {
  agentKey,
  attentionMachines,
  forAttention,
  MACHINE_CACHE_KEY,
  machineKey,
  markUsedOn,
  onMachine,
  parseMachineCache,
  parseMachineKey,
  projectKey,
  recordKey,
  replaceMachineItems,
  restoreSnapshot,
  sameProject,
  serverKey,
  snapshotOf,
  spaceKey,
  usedAtOf,
  type MachineAgent,
  type MachineProject,
  type MachineRecord,
  type MachineServer,
  type MachineSpace,
  type ProjectRef
} from '@renderer/lib/machines'
import {
  applyDictationStatus,
  DICTATION_SETTLE_MS,
  DICTATION_TRACK_IDLE,
  settleVoice,
  startedNewTurn,
  stopsVoice,
  takeTranscript,
  toggleVoice,
  VOICE_IDLE,
  VOICE_MAX_MS,
  voiceVia,
  type DictationTrack,
  type VoiceState,
  type VoiceStep,
  type VoiceVia
} from '@renderer/lib/voice'
import type { DictationStatus, DictationTranscript } from '@shared/dictation'
import { setAgentInputListener } from '@renderer/lib/terminalBus'
import { dropOrphanLogins, setupTaskKey, upsertTask } from '@renderer/lib/setup'
import { agentBlockedReason, agentFeatures, agentProviderOf } from '@renderer/lib/providers'
import { globalAccount } from '@renderer/lib/account'
import type { ShortcutAction } from '@renderer/lib/shortcuts'
import { REPLY_ENTER_DELAY_MS, REPLY_SUBMIT, replyInput } from '@renderer/lib/reply'
import { useAgentsViewStore } from './agentsViewStore'
import { useFocusStore } from './focusStore'
import type { ResolvedTheme } from '@renderer/lib/theme'

export interface ConfirmOptions {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
  /** Una casilla (desmarcada) bajo el mensaje; su valor vuelve con `askConfirmCheck`. */
  checkbox?: string
}

interface ConfirmRequest extends ConfirmOptions {
  resolve: (ok: boolean, checked: boolean) => void
}

/** Terminal de una tarea de bienvenida que se ve en el centro en lugar de la rejilla. */
export interface CenterProc {
  kind: 'setup'
  machineId: string
  /** Id del proceso en su máquina. */
  id: string
}

/**
 * Explorador de carpetas de otra máquina abierto (su diálogo nativo no ve discos ajenos): para añadir un space o una
 * carpeta al space `spaceKey`. Se navega con handles de su anfitrión, nunca con rutas.
 */
export type FolderPicker = { machineId: string; purpose: 'space' } | { machineId: string; purpose: 'project'; spaceKey: string }

/** Tamaño con el que se arranca un proceso auxiliar; la terminal se ajusta al mostrarse. */
const DEFAULT_PROC_SIZE = { cols: 120, rows: 30 }

function procSize(): { cols: number; rows: number } {
  return getLastTerminalSize() ?? DEFAULT_PROC_SIZE
}

interface OrquestaState {
  /** `machineId` de la máquina de esta ventana (lo da el preload). */
  localMachineId: string
  /** Las máquinas de la ventana (hoy, solo la suya), con su estado de conexión. */
  machines: MachineInfo[]
  /** Lo de la máquina de esta ventana (su `HostInfo`) con la versión de Orquesta del visor. */
  appInfo: AppInfo | null
  initialized: boolean
  /** Aviso global (errores de IPC fuera de un diálogo). */
  notice: string | null
  /**
   * Cuentas de Claude de esta máquina (cada una con su sesión, sus límites y su inicio de sesión), la global y las
   * fijadas por space y por repo. null hasta la primera lectura.
   */
  accounts: AccountsState | null
  /**
   * Última tarea de bienvenida de cada clase en esta máquina: `install-claude` y un inicio de sesión por cuenta
   * (`login:<id>`, ver `setupTaskKey`): cada cuenta tiene su propia terminal.
   */
  setupTasks: Record<string, SetupTaskInfo>
  /** Cuentas de las otras máquinas conectadas (por `machineId`), para Ajustes → Cuentas y el bloque de abajo. */
  remoteAccounts: Record<string, AccountsState>
  /** Tareas de instalar y de inicio de sesión de las otras máquinas (por `machineId` y `setupTaskKey`). */
  remoteSetupTasks: Record<string, Record<string, SetupTaskInfo>>
  /** `claude` en las otras máquinas conectadas (por `machineId`): si está y su versión. */
  remoteHostInfo: Record<string, HostInfo>
  /** Explorador de carpetas de otra máquina abierto; null si no. */
  folderPicker: FolderPicker | null

  /** Spaces de todas las máquinas. */
  spaces: MachineSpace[]
  /** `spaceKey` del space activo (de cualquier máquina). */
  activeSpaceKey: string | null
  /** Repos del space activo. */
  projects: MachineProject[]
  projectsLoading: boolean
  projectsError: string | null
  selectedProject: ProjectRef | null
  /**
   * Último uso de cada proyecto (epoch ms; clave: `projectKey`). Cuenta lanzar o reanudar un agente y que uno se
   * ponga a trabajar; seleccionar el proyecto no. Ordena la barra izquierda.
   */
  projectUsedAt: UsedAt

  /** Agentes de esta sesión de todas las máquinas (vivos y cerrados no descartados), en orden de apertura. */
  agents: MachineAgent[]
  /**
   * Clave del agente del panel con foco del proyecto seleccionado (o ninguno). Derivado de `paneLayouts`:
   * no se escribe a mano, lo recalcula `syncPanes` en cada cambio.
   */
  activeAgentKey: string | null
  /** Terminados que el usuario ya vio (clave del agente; ver `seenAfterChange`). Solo en memoria. */
  seenDone: SeenDone
  /** Último agente visto en cada proyecto (`projectKey` → clave del agente). */
  lastAgentByProject: Record<string, string>
  /** Paneles del centro de cada proyecto (clave: `projectKey`; los paneles llevan la clave del agente o servidor). */
  paneLayouts: Record<string, PaneLayout>
  /**
   * Orden completo de los paneles de cada proyecto: los visibles y los reservados (agentes dormidos que
   * tenían panel). Un agente que se reanuda vuelve a su sitio. Lo mantiene `syncPanes`.
   */
  paneMemory: Record<string, Pane[]>
  /** Sube al reiniciar un agente (clave del agente): su terminal se vuelve a montar (salida nueva). */
  terminalEpoch: Record<string, number>
  /** Pestaña del panel derecho. */
  rightTab: RightTab
  /** Columna izquierda plegada a una franja. */
  leftCollapsed: boolean
  /** Panel derecho plegado a una franja con sus iconos. */
  rightCollapsed: boolean
  /**
   * Qué se ve en el centro: las terminales (rejilla del proyecto) o la vista «Agentes» (tarjetas de todos
   * los agentes vivos). Mostrar algo en un panel (un agente, un servidor, una tarea, los ajustes) vuelve a
   * las terminales.
   */
  centerMode: CenterMode
  /** Registros guardados que no están en esta sesión: dormidos (y archivados antiguos, que no se muestran). */
  history: MachineRecord[]
  /**
   * Máquinas cuyo historial llegó al menos una vez. Hasta entonces (o si falló la carga) no se sabe quién
   * está dormido allí: se conservan todos los paneles reservados de sus agentes que no están en la sesión.
   */
  historyLoaded: Record<string, boolean>
  /** Se cerró el aviso de «agentes de la última vez». */
  lastSessionDismissed: boolean
  /** Agentes (clave) que se están reanudando (evita el doble clic). */
  resuming: string[]
  /** Agente (clave) cuya eliminación de Orquesta se está confirmando (diálogo). */
  deleteFor: string | null
  /** Vista «Ajustes de la app» (engranaje de la cabecera) abierta, a pantalla completa encima de las demás. */
  appSettingsOpen: boolean
  /** Sección de los ajustes de la app (se recuerda al cerrarlos). */
  appSettingsSection: AppSettingsSection
  /** Hay cambios sin guardar en los ajustes de la app («Nuevos agentes» con un anfitrión anterior). */
  appSettingsDirty: boolean
  /** Tema aplicado (con `system` ya resuelto). */
  resolvedTheme: ResolvedTheme
  /** Si no es null, el centro muestra esta terminal (tarea de bienvenida) encima de la rejilla. */
  centerProc: CenterProc | null

  /** Servidores de desarrollo de todos los proyectos de todas las máquinas. */
  servers: MachineServer[]
  /** Servidores (clave) cuya terminal ya se ha montado (siguen montadas para no perder salida). */
  openedServerKeys: string[]

  /** Proyecto para el que está abierto el diálogo de nuevo agente. */
  newAgentFor: ProjectRef | null
  /** Proyecto (`projectKey`) en el que se está lanzando un agente con un clic (evita lanzar dos con un doble clic). */
  quickLaunchingFor: string | null
  confirm: ConfirmRequest | null

  /** Preferencias del visor (sonido, volumen, tema, aviso de versiones). Hasta cargarlas, las de por defecto. */
  clientPrefs: ClientPrefs
  /** Ajustes del anfitrión de esta máquina (cómo nacen los agentes, dictado). Hasta cargarlos, los de por defecto. */
  hostSettings: HostSettings
  /** Agente (clave) que está grabando por voz (solo uno a la vez); null si ninguno. */
  recordingAgentId: string | null
  /** Epoch ms en que empezó a grabar. */
  recordingSince: number | null

  init(): Promise<void>
  /** ¿La máquina de esta ventana es Windows? */
  isWindows(): boolean
  /** ¿Esa máquina es Windows? (decide cómo se comparan sus rutas). */
  windowsOf(machineId: string): boolean
  /** Lista de máquinas nueva (de main): carga, guarda la foto o suelta lo de cada una según su estado. */
  setMachines(machines: MachineInfo[]): void
  /** Cambio inmediato en la interfaz; se guarda en main con un pequeño retardo (el volumen va a saltos). */
  updateClientPrefs(patch: Partial<ClientPrefs>): void
  /** Igual, para los ajustes del anfitrión. */
  updateHostSettings(patch: Partial<HostSettings>): void
  setNotice(notice: string | null): void

  recheckClaude(): Promise<void>
  /**
   * Estado de cuentas nuevo (de main): también recoge sus inicios de sesión. Sin `machineId` (o con el de esta
   * ventana), las de esta máquina; con otro, las de esa.
   */
  setAccounts(accounts: AccountsState, machineId?: string): void
  /** Vuelve a comprobar la sesión de todas las cuentas (`claude auth status` de cada una). */
  refreshAccounts(): Promise<void>
  /**
   * Lanza una tarea de bienvenida; con `showInCenter`, su terminal pasa al centro. `login` es el inicio de
   * sesión de la cuenta global.
   */
  runSetup(task: SetupTask, showInCenter: boolean): Promise<void>
  /**
   * Inicio de sesión de una cuenta (terminal visible; si ya hay uno en marcha, ese). Con `showInCenter`, su
   * terminal pasa al centro. Los errores van a `notice` y devuelve null.
   */
  loginAccount(accountId: string, showInCenter: boolean): Promise<SetupTaskInfo | null>
  /** Sin `machineId` (o con el de esta ventana), una tarea de esta máquina; con otro, de esa. */
  upsertSetupTask(info: SetupTaskInfo, machineId?: string): void
  /**
   * Cambios de cuentas: aplican el estado que devuelve main. Lanzan el error de main (en español). Los que llevan
   * `machineId` valen para cualquier máquina (Ajustes → Cuentas con su selector); sin él, esta.
   */
  setGlobalAccount(accountId: string, machineId?: string): Promise<void>
  /** null: el space hereda la global. Solo afecta a los agentes nuevos. */
  setSpaceAccount(spaceId: string, accountId: string | null): Promise<void>
  /** null: el repo hereda la de su space o la global. Solo afecta a los agentes nuevos. */
  setRepoAccount(projectPath: string, accountId: string | null): Promise<void>
  renameAccount(accountId: string, name: string, machineId?: string): Promise<void>
  /** Cierra su sesión y borra su carpeta (nunca la principal ni una con agentes: main lo impide). */
  removeAccount(accountId: string, machineId?: string): Promise<void>
  logoutAccount(accountId: string, machineId?: string): Promise<void>

  /**
   * Añade un space y lo activa. En esta máquina (sin `machineId` o con el suyo), con su diálogo nativo; en otra, con
   * el explorador de carpetas de su anfitrión (`folderPicker`).
   */
  addSpace(machineId?: string): Promise<void>
  /** Carpeta elegida en el explorador de otra máquina (su handle): añade el space o la carpeta y cierra el explorador. */
  pickRemoteFolder(handle: string): Promise<void>
  closeFolderPicker(): void
  removeSpace(space: MachineSpace): Promise<void>
  setActiveSpace(spaceKey: string): Promise<void>
  loadProjects(): Promise<void>
  /** Crea `<carpeta del space activo>/<nombre>` con `git init` y lo selecciona. Lanza el error para el formulario. */
  createProject(name: string): Promise<void>
  /**
   * Diálogo de carpeta (en main; en otra máquina, el explorador de su anfitrión); si no es repo, confirma `git init`.
   * Los errores van a `notice`.
   */
  addExistingProject(): Promise<void>
  /** Confirma y lo quita de su space (no borra nada del disco). */
  removeExternalProject(project: MachineProject): Promise<void>
  /** Selecciona el proyecto y vuelve a su último agente visto (o al primero vivo). */
  selectProject(project: ProjectRef): void

  upsertAgent(info: MachineAgent): void
  /** Muestra el agente (en su panel o en el que tiene el foco); cambia de proyecto y de space si hace falta. */
  activateAgent(agentKey: string): void
  /** Si ya está en un panel, le da el foco; si no, lo pone en el panel con foco (o crea el primero). */
  showInFocused(item: Pane): void
  /** Abre un panel nuevo al lado del que tiene el foco (con 6 abiertos, sustituye a ese). */
  openBeside(item: Pane): void
  /** Paneles del proyecto seleccionado. Cerrar un panel no cierra lo que muestra. */
  closePane(index: number): void
  focusPane(index: number): void
  toggleMaximize(index: number): void
  launchAgent(machineId: string, request: LaunchRequest): Promise<MachineAgent>
  /** Lanza al momento un agente con los valores por defecto («Agente N»). Los errores van a `notice`. */
  quickLaunchAgent(project: ProjectRef): Promise<void>
  /** Cambia el título en Orquesta. Vacío o igual: no hace nada. Los errores van a `notice`. */
  renameAgent(agentKey: string, title: string): Promise<void>
  /**
   * Confirma y cierra si está vivo; si ya está cerrado, lo descarta. Con hijos vivos (agentes que creó), la
   * confirmación lleva la casilla «Cerrar también los N agentes que creó» (desmarcada).
   */
  closeOrDismissAgent(agentKey: string): Promise<void>
  /** Cierra estos agentes vivos sin preguntar (los hijos, al cerrar o eliminar a su padre). */
  closeAgentsNow(agentKeys: readonly string[]): Promise<void>
  /** Cambia el color propio del agente (lo guarda main). */
  setAgentColor(agentKey: string, color: AgentColor): Promise<void>

  showProc(proc: CenterProc): void
  backToAgent(): void

  upsertServer(info: MachineServer): void
  forgetServer(serverKey: string): void
  /** Levanta; si el puerto está ocupado, pregunta y repite con `force`. */
  startServer(serverKey: string): Promise<void>
  stopServer(serverKey: string): Promise<void>
  restartServer(serverKey: string): Promise<void>
  openServer(serverKey: string): Promise<void>
  deleteServer(serverKey: string): Promise<void>
  /** Lanza el error de main para que lo muestre el formulario. */
  saveServer(machineId: string, input: DevServerConfigInput): Promise<MachineServer>
  showServerLogs(serverKey: string): void

  openNewAgent(project: ProjectRef): void
  closeNewAgent(): void
  setRightTab(tab: RightTab): void
  setLeftCollapsed(collapsed: boolean): void
  setRightCollapsed(collapsed: boolean): void
  setCenterMode(mode: CenterMode): void

  /** Dormidos y archivados de una máquina (sin ella, la de esta ventana). */
  loadHistory(machineId?: string): Promise<void>
  /** `claude --resume` y lo abre en su sitio de antes (o al lado). Los errores van a `notice`. */
  resumeAgent(agentKey: string): Promise<void>
  /** Los reanuda uno a uno. */
  resumeAgents(agentKeys: string[]): Promise<void>
  /** Abre el diálogo de eliminar (con la opción de borrar su worktree, si tiene). */
  requestDelete(agentKey: string): void
  closeDelete(): void
  /** Archiva (si está en la sesión y cerrado, antes lo quita de ella). Devuelve si se pudo. */
  archiveAgent(agentKey: string): Promise<boolean>
  /** Borra el worktree del agente (la rama se conserva). Los errores van a `notice`. Devuelve si se pudo. */
  removeWorktree(agentKey: string, force: boolean): Promise<boolean>
  /**
   * Elimina el agente de Orquesta: si está vivo, lo cierra (sin otra confirmación) y espera a que se cierre;
   * luego archivar → borrar su worktree (si se pide) → olvidar el registro. La conversación sigue en
   * Claude Code. Los errores van a `notice`.
   */
  deleteAgent(agentKey: string, worktree: { remove: boolean; force: boolean }): Promise<void>
  /** Abre los ajustes de la app en `section` (sin ella, en la última que se vio). */
  openAppSettings(section?: AppSettingsSection): void
  closeAppSettings(): void
  /** Cierra los ajustes de la app; con cambios sin guardar, pregunta antes. Devuelve si se cerraron. */
  requestCloseAppSettings(): Promise<boolean>
  setAppSettingsDirty(dirty: boolean): void
  /** Cierra y reanuda cada agente (conserva la conversación). */
  restartAgents(agentKeys: string[]): Promise<void>
  dismissLastSession(): void
  /** Paneles recuperados de la última vez (una vez, al arrancar). */
  applyRestoredPanes(paneLayouts: Record<string, PaneLayout>, paneMemory: Record<string, Pane[]>): void
  runShortcut(action: ShortcutAction): void
  askConfirm(options: ConfirmOptions): Promise<boolean>
  /** Como `askConfirm`, con el valor de su casilla (`checkbox`). */
  askConfirmCheck(options: ConfirmOptions): Promise<{ ok: boolean; checked: boolean }>
  resolveConfirm(ok: boolean, checked?: boolean): void
  /** Micrófono de un agente vivo: empieza, para y envía, o cambia de agente. */
  toggleVoice(agentKey: string): Promise<void>
  /**
   * Vuelve a reposo si pasaron 10 min o el agente que graba ya no está vivo (con el dictado local, además lo para: su
   * texto acaba en un aviso).
   */
  settleVoice(): void
  /** Ratón o foco en el micro de un agente de otra máquina: deja listo el dictado local (si aún no arrancó). */
  prepareDictation(agentKey: string): void
  /** Se escribió en la terminal de un agente: si es el que graba y se paró o canceló a mano, a reposo. */
  noteTerminalInput(agentKey: string, data: string): void
  /** Marca como visto el terminado actual del agente (p. ej. al abrir su minimodal). */
  markAgentSeen(agentKey: string): void
  /**
   * Responde a un agente sin abrir su terminal: teclea el texto en su PTY y pulsa Enter. false si no se
   * envió (texto vacío o el agente no está en marcha).
   */
  sendText(agentKey: string, text: string): Promise<boolean>
}

function windowHasFocus(): boolean {
  return typeof document !== 'undefined' && document.hasFocus()
}

type MachinesView = Pick<OrquestaState, 'appInfo' | 'machines' | 'localMachineId'>

/** ¿Esa máquina es Windows? La de esta ventana, por su `appInfo`; las demás, por la lista de máquinas. */
function windowsOn(state: MachinesView, machineId: string): boolean {
  if (machineId === state.localMachineId && state.appInfo) return detectWindows(state.appInfo.platform)
  const platform = state.machines.find((m) => m.machineId === machineId)?.platform
  return detectWindows(platform ?? state.appInfo?.platform)
}

/** La máquina y el id de una clave; lanza si no es una clave (error de programación). */
function keyParts(key: string): { machineId: string; id: string } {
  const parts = parseMachineKey(key)
  if (!parts) throw new Error(`Falta la máquina en «${key}».`)
  return parts
}

/**
 * Lo que mira `seenAfterChange`: el agente del panel con foco solo cuenta si las terminales están a la vista
 * (en la vista «Agentes» su terminal está oculta y su terminado sigue sin ver).
 */
function visibleFocus(state: Pick<OrquestaState, 'centerMode' | 'activeAgentKey' | 'agents'>): {
  activeAgentId: string | null
  agents: MachineAgent[]
} {
  return { activeAgentId: state.centerMode === 'terminals' ? state.activeAgentKey : null, agents: state.agents }
}

/** Los spaces de una máquina pasan a ser los de `spaces`. Con `activate`, su space activo pasa a ser el de la ventana. */
function spacesPatch(
  state: Pick<OrquestaState, 'spaces' | 'activeSpaceKey'>,
  machineId: string,
  spaces: SpacesState,
  activate: boolean
): Pick<OrquestaState, 'spaces' | 'activeSpaceKey'> {
  const list = replaceMachineItems(
    state.spaces,
    machineId,
    spaces.spaces.map((s) => onMachine(machineId, s))
  )
  if (!activate) return { spaces: list, activeSpaceKey: state.activeSpaceKey }
  return {
    spaces: list,
    activeSpaceKey: spaces.activeSpaceId ? machineKey(machineId, spaces.activeSpaceId) : null
  }
}

/** Agentes de un proyecto (de su máquina), en orden de apertura. */
export function agentsOfProject<T extends { machineId: string; record: { projectPath: string } }>(
  agents: readonly T[],
  project: ProjectRef,
  windows: boolean
): T[] {
  return agents.filter((a) => a.machineId === project.machineId && samePath(a.record.projectPath, project.path, windows))
}

function projectOfAgent(agent: MachineAgent): ProjectRef {
  return { machineId: agent.machineId, path: agent.record.projectPath }
}

/** Agente que se ve al entrar en un proyecto: el último visto, el primero vivo o el primero. */
function pickAgentFor(
  state: Pick<OrquestaState, 'agents' | 'lastAgentByProject'>,
  project: ProjectRef | null,
  key: string,
  windows: boolean
): string | null {
  if (!project) return null
  const inProject = agentsOfProject(state.agents, project, windows)
  const last = state.lastAgentByProject[key]
  if (last && inProject.some((a) => agentKey(a) === last)) return last
  const firstLive = inProject.find((a) => isAlive(a.runtime.status)) ?? inProject[0]
  return firstLive ? agentKey(firstLive) : null
}

/** Mezcla una lista con lo que ya llegó por eventos (gana lo llegado por eventos, que es más reciente). */
function mergeByKey<T>(list: T[], known: T[], keyOf: (item: T) => string): T[] {
  const byKey = new Map(known.map((item) => [keyOf(item), item]))
  const merged = list.map((item) => byKey.get(keyOf(item)) ?? item)
  for (const item of known) {
    if (!merged.some((m) => keyOf(m) === keyOf(item))) merged.push(item)
  }
  return merged
}

function layoutKey(state: MachinesView, project: ProjectRef): string {
  return projectKey(project.machineId, project.path, windowsOn(state, project.machineId))
}

/** Paneles de un proyecto (vacío si aún no tiene). */
export function layoutOf(
  state: MachinesView & Pick<OrquestaState, 'paneLayouts'>,
  project: ProjectRef | null
): PaneLayout {
  if (!project) return EMPTY_LAYOUT
  return state.paneLayouts[layoutKey(state, project)] ?? EMPTY_LAYOUT
}

/** Paneles del proyecto seleccionado. */
export function selectedLayout(state: OrquestaState): PaneLayout {
  return layoutOf(state, state.selectedProject)
}

/** Proyecto al que pertenece lo que muestra un panel; null si ya no existe. */
function projectOfPane(state: Pick<OrquestaState, 'agents' | 'servers'>, item: Pane): ProjectRef | null {
  if (item.kind === 'agent') {
    const agent = state.agents.find((a) => agentKey(a) === item.id)
    return agent ? projectOfAgent(agent) : null
  }
  const server = state.servers.find((s) => serverKey(s) === item.id)
  return server ? { machineId: server.machineId, path: server.config.projectPath } : null
}

/** El space de un proyecto, entre los de su máquina. */
function spaceOfProjectRef(
  state: MachinesView & Pick<OrquestaState, 'spaces'>,
  project: ProjectRef
): MachineSpace | null {
  const spaces = state.spaces.filter((s) => s.machineId === project.machineId)
  return spaceOfProject(spaces, project.path, windowsOn(state, project.machineId))
}

type Patch = Partial<OrquestaState>

/**
 * Mantiene los paneles coherentes tras cualquier cambio: quita los de agentes o servidores que ya no
 * existen, muestra uno si el proyecto seleccionado tiene agentes y ningún panel, y deriva
 * `activeAgentKey` y `lastAgentByProject`. Devuelve solo lo que cambia.
 */
function syncPanes(state: OrquestaState): Patch {
  const patch: Patch = {}
  const agentKeys = new Set(state.agents.map(agentKey))
  const serverKeys = new Set(state.servers.map(serverKey))
  const exists = (pane: Pane): boolean => (pane.kind === 'agent' ? agentKeys : serverKeys).has(pane.id)

  let layouts = state.paneLayouts
  for (const [key, layout] of Object.entries(layouts)) {
    const pruned = panes.prunePanes(layout, exists)
    if (pruned !== layout) layouts = { ...layouts, [key]: pruned }
  }

  const selected = state.selectedProject
  let layout = EMPTY_LAYOUT
  if (selected) {
    const windows = windowsOn(state, selected.machineId)
    const key = projectKey(selected.machineId, selected.path, windows)
    layout = layouts[key] ?? EMPTY_LAYOUT
    if (layout.panes.length === 0) {
      const pick = pickAgentFor(state, selected, key, windows)
      if (pick) {
        layout = panes.showInFocused(EMPTY_LAYOUT, { kind: 'agent', id: pick })
        layouts = { ...layouts, [key]: layout }
      }
    }
  }
  if (layouts !== state.paneLayouts) patch.paneLayouts = layouts

  // Paneles reservados: agentes dormidos que no están en la sesión. El resto se olvida.
  const dormant = new Set(
    [...new Set(state.history.map((r) => r.machineId))].flatMap((machineId) =>
      [...dormantIds(state.history.filter((r) => r.machineId === machineId))].map((id) => machineKey(machineId, id))
    )
  )
  const reservable = (pane: Pane): boolean => {
    if (pane.kind !== 'agent' || agentKeys.has(pane.id)) return false
    const machineId = parseMachineKey(pane.id)?.machineId
    return !machineId || !state.historyLoaded[machineId] || dormant.has(pane.id)
  }
  let memory = state.paneMemory
  for (const key of new Set([...Object.keys(layouts), ...Object.keys(memory)])) {
    const visible = layouts[key]?.panes ?? []
    const prev = memory[key] ?? []
    const merged = mergeMemory(visible, prev, reservable)
    if (merged === prev) continue
    memory = { ...memory }
    if (merged.length === 0) delete memory[key]
    else memory[key] = merged
  }
  if (memory !== state.paneMemory) patch.paneMemory = memory

  const focused = focusedPane(layout)
  const active = focused?.kind === 'agent' ? focused.id : null
  if (active !== state.activeAgentKey) patch.activeAgentKey = active
  if (active) {
    const agent = state.agents.find((a) => agentKey(a) === active)
    if (agent) {
      const key = layoutKey(state, projectOfAgent(agent))
      if (state.lastAgentByProject[key] !== active) {
        patch.lastAgentByProject = { ...state.lastAgentByProject, [key]: active }
      }
    }
  }
  return patch
}

/** Si los ajustes de ese proyecto (o abiertos desde él) están en el centro, vuelve a las terminales. */
function closeSettingsOf(project: ProjectRef): void {
  const settings = useSettingsStore.getState()
  const target = settings.openFor
  if (!target) return
  const windows = useStore.getState().windowsOf(project.machineId)
  const context = target.context && sameProject(target.context, project, windows)
  if (context || isRepoTarget(target, project, windows)) settings.close()
}

/**
 * Al eliminar un agente vivo, cuánto se espera a que se cierre. Main tarda como mucho ~5 s (salida limpia,
 * kill y gracia); con margen.
 */
const DELETE_CLOSE_TIMEOUT_MS = 10_000

/** ¿Existe ese agente, en la sesión o en el historial? */
function knownAgent(state: Pick<OrquestaState, 'agents' | 'history'>, key: string): boolean {
  return state.agents.some((a) => agentKey(a) === key) || state.history.some((r) => recordKey(r) === key)
}

/** Agente de la tarjeta (o panel) que tiene el foco del teclado (`data-agent-id`, su clave), si lo hay. */
function keyboardFocusedAgentId(): string | null {
  if (typeof document === 'undefined') return null
  const el = document.activeElement?.closest<HTMLElement>('[data-agent-id]')
  return el?.dataset.agentId ?? null
}

/** Interfaz guardada de la última vez (migrada a máquinas si era de antes); null si no hay o no es válida. */
function readSavedUi(): SavedUi | null {
  try {
    const storage = globalThis.localStorage
    return storage ? loadSavedUi(storage, readLocalMachineId()) : null
  } catch {
    return null
  }
}

const savedUi = readSavedUi()

/**
 * Lo que sigue a elegir una carpeta para el space `key` (diálogo nativo o explorador de otra máquina): si no es repo,
 * confirma `git init`; después recarga los spaces de su máquina (los externos van en `extraProjects`) y la
 * selecciona. Los errores van a `notice`.
 */
async function completeProjectAdd(key: string, result: ProjectAddResult): Promise<void> {
  const store = (): OrquestaState => useStore.getState()
  const { machineId } = keyParts(key)
  const api = machineApi(machineId)
  try {
    if (result.kind === 'canceled') return
    let project = result.kind === 'added' ? result.project : null
    if (result.kind === 'needs-init') {
      const nested = result.parentRepo ? ` Está dentro del repo ${result.parentRepo}: quedará como un repo aparte.` : ''
      const ok = await store().askConfirm({
        title: 'Inicializar git',
        message: `«${result.name}» (${result.path}) no es un repo git. ¿Ejecutar git init en ella y añadirla al space?${nested}`,
        confirmLabel: 'Inicializar y añadir'
      })
      if (!ok) return
      project = await api.projects.initPending(result.token)
    }
    if (!project) return
    const spaces = await api.spaces.list()
    useStore.setState((s) => spacesPatch(s, machineId, spaces, false))
    if (store().activeSpaceKey === key) {
      await store().loadProjects()
      store().selectProject({ machineId, path: project.path })
    }
  } catch (err) {
    store().setNotice(errorMessage(err))
  }
}

export const useStore = create<OrquestaState>()((rawSet, get) => {
  /** `set` con los paneles sincronizados (ver `syncPanes`) y los terminados vistos al día. */
  const set = (update: Patch | ((state: OrquestaState) => Patch)): void => {
    rawSet((state) => {
      const patch = typeof update === 'function' ? update(state) : update
      const merged = { ...state, ...patch }
      const synced = { ...patch, ...syncPanes(merged) }
      const next = { ...merged, ...synced }
      const seenDone = seenAfterChange(next.seenDone, visibleFocus(state), visibleFocus(next), windowHasFocus())
      return seenDone === next.seenDone ? synced : { ...synced, seenDone }
    })
  }

  /** El anfitrión de esta máquina. */
  const localApi = (): MachineApi => machineApi(get().localMachineId)

  /** Aplica una operación de paneles al proyecto de `item` y lo selecciona. */
  const updateItemLayout = (item: Pane, op: (layout: PaneLayout, item: Pane) => PaneLayout): void => {
    set((state) => {
      const project = projectOfPane(state, item)
      if (!project) return {}
      const windows = windowsOn(state, project.machineId)
      const selectedProject = sameProject(state.selectedProject, project, windows) ? state.selectedProject : project
      return {
        selectedProject,
        centerProc: null,
        centerMode: 'terminals',
        paneLayouts: {
          ...state.paneLayouts,
          [layoutKey(state, project)]: op(layoutOf(state, project), item)
        }
      }
    })
  }

  /** Aplica una operación de paneles al proyecto seleccionado. */
  const updateSelectedLayout = (op: (layout: PaneLayout) => PaneLayout): void => {
    set((state) => {
      const project = state.selectedProject
      if (!project) return {}
      const layout = layoutOf(state, project)
      const next = op(layout)
      return next === layout ? {} : { paneLayouts: { ...state.paneLayouts, [layoutKey(state, project)]: next } }
    })
  }

  /** El historial de una máquina pasa a ser `history`. */
  const historyPatch = (state: OrquestaState, machineId: string, history: MachineRecord[]): Patch => ({
    history: replaceMachineItems(state.history, machineId, history),
    historyLoaded: { ...state.historyLoaded, [machineId]: true }
  })

  const tagRecords = (machineId: string, records: Parameters<typeof onMachine>[1][]): MachineRecord[] =>
    records.map((r) => onMachine(machineId, r) as MachineRecord)

  /**
   * Quita de la sesión un agente cerrado y recarga el historial de su máquina en el mismo cambio: pasa a dormido y
   * su panel queda reservado.
   */
  const dismissFromSession = async (key: string): Promise<void> => {
    const { api, id, machineId } = apiFor(key)
    await api.agents.dismiss(id)
    const history = await api.agents.history().catch(() => null)
    set((state) => ({
      ...(history ? historyPatch(state, machineId, tagRecords(machineId, history)) : {}),
      agents: state.agents.filter((a) => agentKey(a) !== key),
      lastAgentByProject: Object.fromEntries(Object.entries(state.lastAgentByProject).filter(([, k]) => k !== key))
    }))
  }

  /**
   * Un agente reanudado entra en la sesión y vuelve a su sitio de antes en los paneles de su proyecto
   * (o al lado). Todo en un mismo cambio: si no, `syncPanes` olvidaría su sitio reservado.
   */
  const placeResumed = (info: MachineAgent): void => {
    const project = projectOfAgent(info)
    const key = agentKey(info)
    closeSettingsOf(project)
    set((state) => {
      const layout = layoutKey(state, project)
      const windows = windowsOn(state, project.machineId)
      const selectedProject = sameProject(state.selectedProject, project, windows) ? state.selectedProject : project
      const item: Pane = { kind: 'agent', id: key }
      return {
        projectUsedAt: markUsedOn(state.projectUsedAt, project.machineId, project.path, windows, Date.now()),
        history: state.history.filter((r) => recordKey(r) !== key),
        agents: [...state.agents.filter((a) => agentKey(a) !== key), info],
        selectedProject,
        centerProc: null,
        centerMode: 'terminals',
        paneLayouts: {
          ...state.paneLayouts,
          [layout]: restorePosition(layoutOf(state, project), state.paneMemory[layout] ?? [], item)
        }
      }
    })
    activateSpaceOf(project)
  }

  /** Activa el space del proyecto si no es el activo. */
  const activateSpaceOf = (project: ProjectRef): void => {
    const state = get()
    const space = spaceOfProjectRef(state, project)
    if (space && spaceKey(space) !== state.activeSpaceKey) void state.setActiveSpace(spaceKey(space))
  }

  /** Monta la terminal del servidor (sigue montada aunque se cierre su panel, para no perder salida). */
  const markServerOpened = (key: string): void => {
    set((state) => (state.openedServerKeys.includes(key) ? {} : { openedServerKeys: [...state.openedServerKeys, key] }))
  }

  return {
    localMachineId: readLocalMachineId(),
    machines: [],
    appInfo: null,
    initialized: false,
    notice: null,
    accounts: null,
    setupTasks: {},
    remoteAccounts: {},
    remoteSetupTasks: {},
    remoteHostInfo: {},
    folderPicker: null,
    spaces: [],
    activeSpaceKey: null,
    projects: [],
    projectsLoading: false,
    projectsError: null,
    selectedProject: null,
    projectUsedAt: savedUi?.projectUsedAt ?? {},
    agents: [],
    activeAgentKey: null,
    seenDone: {},
    lastAgentByProject: {},
    paneLayouts: {},
    paneMemory: {},
    terminalEpoch: {},
    rightTab: savedUi?.rightTab ?? 'agents',
    leftCollapsed: savedUi?.leftCollapsed ?? false,
    rightCollapsed: savedUi?.rightCollapsed ?? false,
    // La app arranca siempre en Foco (la pantalla de inicio); dentro de la sesión se queda en la vista que elijas.
    centerMode: 'focus',
    history: [],
    historyLoaded: {},
    lastSessionDismissed: false,
    resuming: [],
    deleteFor: null,
    appSettingsOpen: false,
    appSettingsSection: 'general',
    appSettingsDirty: false,
    resolvedTheme: 'dark',
    centerProc: null,
    servers: [],
    openedServerKeys: [],
    newAgentFor: null,
    quickLaunchingFor: null,
    confirm: null,
    clientPrefs: DEFAULT_CLIENT_PREFS,
    hostSettings: DEFAULT_HOST_SETTINGS,
    recordingAgentId: null,
    recordingSince: null,

    async init() {
      const local = get().localMachineId
      try {
        const api = localApi()
        const [clientInfo, hostInfo, spaces, agents] = await Promise.all([
          getApi().app.info(),
          api.host.info(),
          api.spaces.list(),
          api.agents.list()
        ])
        const appInfo = appInfoOf(clientInfo, hostInfo)
        const merged = mergeByKey(
          agents.map((a) => onMachine(local, a)),
          get().agents,
          agentKey
        )
        const windows = detectWindows(appInfo.platform)
        const activeSpace = spaces.spaces.find((s) => s.id === spaces.activeSpaceId)
        // Se empieza en un agente vivo del space activo, si lo hay.
        const candidate = activeSpace
          ? merged.find(
              (a) =>
                a.machineId === local &&
                isAlive(a.runtime.status) &&
                belongsToSpace(a.record.projectPath, activeSpace, windows)
            )
          : undefined
        set((state) => ({
          appInfo,
          ...spacesPatch(state, local, spaces, true),
          agents: merged,
          selectedProject:
            state.selectedProject ?? savedUi?.selectedProject ?? (candidate ? projectOfAgent(candidate) : null),
          initialized: true
        }))
        await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err), initialized: true })
      }
      // Aparte: un fallo aquí no impide abrir los agentes. Los paneles guardados se recuperan cuando ya
      // se conocen los agentes, los servidores y los dormidos.
      await Promise.all([
        loadPreferences(),
        loadAccounts(),
        loadMachines(),
        Promise.all([loadServers(local), get().loadHistory(local)]).then(restoreUi)
      ])
    },

    isWindows() {
      return detectWindows(get().appInfo?.platform)
    },

    windowsOf(machineId) {
      return windowsOn(get(), machineId)
    },

    setMachines(machines) {
      const prev = get().machines
      set({ machines })
      for (const machine of machines) {
        // La de esta ventana va aparte: si se cae, la franja y main recarga al volver.
        if (machine.isLocal || machine.machineId === get().localMachineId) continue
        const before = prev.find((m) => m.machineId === machine.machineId)
        const online = machine.status === 'online'
        if (online && before?.status !== 'online') void loadMachineData(machine.machineId)
        else if (!online && before?.status === 'online') saveMachineSnapshot(machine.machineId)
        else if (!online && !before) restoreMachineSnapshot(machine.machineId)
      }
      for (const machine of prev) {
        if (!machines.some((m) => m.machineId === machine.machineId)) dropMachineData(machine.machineId)
      }
    },

    updateClientPrefs(patch) {
      set((state) => ({ clientPrefs: { ...state.clientPrefs, ...patch } }))
      clientPrefsSync.queue(patch)
    },

    updateHostSettings(patch) {
      set((state) => ({ hostSettings: { ...state.hostSettings, ...patch } }))
      hostSettingsSync.queue(patch)
    },

    setNotice(notice) {
      set({ notice })
    },

    async recheckClaude() {
      try {
        const hostInfo = await localApi().claude.recheck()
        set((state) => ({ appInfo: { ...hostInfo, appVersion: state.appInfo?.appVersion ?? hostInfo.appVersion } }))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
      await get().refreshAccounts()
    },

    setAccounts(accounts, machineId) {
      set((state) => {
        const remote = machineId !== undefined && machineId !== state.localMachineId
        const current = remote ? (state.remoteSetupTasks[machineId] ?? {}) : state.setupTasks
        let tasks = dropOrphanLogins(current, new Set(accounts.accounts.map((a) => a.id)))
        for (const account of accounts.accounts) if (account.login) tasks = upsertTask(tasks, account.login)
        if (!remote) return { accounts, setupTasks: tasks }
        return {
          remoteAccounts: { ...state.remoteAccounts, [machineId]: accounts },
          remoteSetupTasks: { ...state.remoteSetupTasks, [machineId]: { ...tasks } }
        }
      })
    },

    async refreshAccounts() {
      try {
        get().setAccounts(await localApi().accounts.refresh())
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async runSetup(task, showInCenter) {
      if (task === 'login') {
        const global = globalAccount(get().accounts)
        if (global) await get().loginAccount(global.id, showInCenter)
        else set({ notice: 'Aún no se han cargado las cuentas. Inténtalo de nuevo en un momento.' })
        return
      }
      try {
        const { cols, rows } = procSize()
        const info = await localApi().setup.run(task, cols, rows)
        get().upsertSetupTask(info)
        if (showInCenter) {
          set({ centerProc: { kind: 'setup', machineId: get().localMachineId, id: info.id }, centerMode: 'terminals' })
        }
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async loginAccount(accountId, showInCenter) {
      try {
        const { cols, rows } = procSize()
        const info = await localApi().accounts.login(accountId, cols, rows)
        get().upsertSetupTask(info)
        if (showInCenter) {
          set({ centerProc: { kind: 'setup', machineId: get().localMachineId, id: info.id }, centerMode: 'terminals' })
        }
        return info
      } catch (err) {
        set({ notice: errorMessage(err) })
        return null
      }
    },

    upsertSetupTask(info, machineId) {
      set((state) => {
        if (machineId !== undefined && machineId !== state.localMachineId) {
          const current = state.remoteSetupTasks[machineId] ?? {}
          const next = upsertTask(current, info)
          return next === current ? {} : { remoteSetupTasks: { ...state.remoteSetupTasks, [machineId]: { ...next } } }
        }
        const tasks = upsertTask(state.setupTasks, info)
        return tasks === state.setupTasks ? {} : { setupTasks: tasks }
      })
    },

    async setGlobalAccount(accountId, machineId) {
      const id = machineId ?? get().localMachineId
      get().setAccounts(await machineApi(id).accounts.setDefault(accountId), id)
    },

    async setSpaceAccount(spaceId, accountId) {
      get().setAccounts(await localApi().accounts.setSpace(spaceId, accountId))
    },

    async setRepoAccount(projectPath, accountId) {
      get().setAccounts(await localApi().accounts.setRepo(projectPath, accountId))
    },

    async renameAccount(accountId, name, machineId) {
      const id = machineId ?? get().localMachineId
      get().setAccounts(await machineApi(id).accounts.rename(accountId, name.trim()), id)
    },

    async removeAccount(accountId, machineId) {
      const id = machineId ?? get().localMachineId
      get().setAccounts(await machineApi(id).accounts.remove(accountId), id)
    },

    async logoutAccount(accountId, machineId) {
      const id = machineId ?? get().localMachineId
      get().setAccounts(await machineApi(id).accounts.logout(accountId), id)
    },

    async addSpace(machineId) {
      // Otra máquina: su diálogo nativo no ve sus discos; se elige con el explorador de su anfitrión.
      if (machineId !== undefined && machineId !== get().localMachineId) {
        set({ folderPicker: { machineId, purpose: 'space' } })
        return
      }
      try {
        const local = get().localMachineId
        // El diálogo de carpeta es de esta máquina: el space se añade en su anfitrión.
        const space = await getApi().spaces.add()
        if (!space) return
        const state = await localApi().spaces.setActive(space.id)
        set((s) => spacesPatch(s, local, state, true))
        await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async pickRemoteFolder(handle) {
      const picker = get().folderPicker
      if (!picker) return
      const api = machineApi(picker.machineId)
      // Un fallo al añadir lo enseña el explorador (sigue abierto); lo de después, como siempre, en `notice`.
      if (picker.purpose === 'space') {
        const space = await api.spaces.addFromHandle(handle)
        set({ folderPicker: null })
        try {
          const state = await api.spaces.setActive(space.id)
          set((s) => spacesPatch(s, picker.machineId, state, true))
          await get().loadProjects()
        } catch (err) {
          set({ notice: errorMessage(err) })
        }
        return
      }
      const { id: spaceId } = keyParts(picker.spaceKey)
      const result = await api.projects.addFromHandle(spaceId, handle)
      set({ folderPicker: null })
      await completeProjectAdd(picker.spaceKey, result)
    },

    closeFolderPicker() {
      set({ folderPicker: null })
    },

    async removeSpace(space) {
      const ok = await get().askConfirm({
        title: 'Quitar space',
        message: `Se quitará "${space.name}" de Orquesta. La carpeta y sus repos no se tocan, y los agentes abiertos siguen vivos.`,
        confirmLabel: 'Quitar',
        danger: true
      })
      if (!ok) return
      try {
        const prevActive = get().activeSpaceKey
        const state = await machineApi(space.machineId).spaces.remove(space.id)
        // El space activo solo cambia si era de esa máquina.
        const activeHere = prevActive !== null && parseMachineKey(prevActive)?.machineId === space.machineId
        set((s) => spacesPatch(s, space.machineId, state, activeHere))
        if (get().activeSpaceKey !== prevActive) await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async setActiveSpace(key) {
      if (key === get().activeSpaceKey) return
      try {
        const { api, machineId } = apiFor(key)
        const state = await api.spaces.setActive(keyParts(key).id)
        set((s) => spacesPatch(s, machineId, state, true))
        await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async loadProjects() {
      const key = get().activeSpaceKey
      if (!key) {
        set({ projects: [], projectsLoading: false, projectsError: null })
        return
      }
      set({ projectsLoading: true, projectsError: null })
      try {
        const { api, id, machineId } = apiFor(key)
        const projects = (await api.spaces.scan(id)).map((p) => onMachine(machineId, p))
        // Si mientras tanto cambió el space activo, esta respuesta ya no vale.
        if (get().activeSpaceKey !== key) return
        const windows = get().windowsOf(machineId)
        const space = get().spaces.find((s) => spaceKey(s) === key)
        const selected = get().selectedProject
        // La selección se conserva si es de este space (p. ej. al activar un agente de otro space).
        const keep =
          selected !== null &&
          selected.machineId === machineId &&
          space !== undefined &&
          belongsToSpace(selected.path, space, windows)
        set({ projects, projectsLoading: false })
        // Si se conserva, sus paneles siguen como estaban (`syncPanes` muestra un agente si no hay ninguno).
        if (keep) return
        // Si no, el proyecto en el que estabas trabajando (no el primero de la lista).
        const state = get()
        const target = projectToOpen(
          projects,
          usedAtOf(state.projectUsedAt, machineId),
          state.agents.filter((a) => a.machineId === machineId),
          windows,
          state.seenDone
        )
        if (target) {
          get().selectProject({ machineId, path: target.path })
        } else {
          set({ selectedProject: null })
        }
      } catch (err) {
        if (get().activeSpaceKey !== key) return
        set({ projects: [], projectsLoading: false, projectsError: errorMessage(err) })
      }
    },

    async createProject(name) {
      const key = get().activeSpaceKey
      if (!key) throw new Error('No hay ningún space activo.')
      const { api, id, machineId } = apiFor(key)
      const project = await api.projects.create(id, name)
      await get().loadProjects()
      get().selectProject({ machineId, path: project.path })
    },

    async addExistingProject() {
      const key = get().activeSpaceKey
      if (!key) return
      const { id: spaceId, machineId } = keyParts(key)
      // El diálogo nativo es de esta máquina; en otra, el explorador de carpetas de su anfitrión.
      if (machineId !== get().localMachineId) {
        set({ folderPicker: { machineId, purpose: 'project', spaceKey: key } })
        return
      }
      try {
        const result = await getApi().projects.addExisting(spaceId)
        await completeProjectAdd(key, result)
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async removeExternalProject(project) {
      const ok = await get().askConfirm({
        title: 'Quitar del space',
        message: `Se quitará "${project.name}" de este space. La carpeta no se toca y los agentes abiertos siguen vivos.`,
        confirmLabel: 'Quitar',
        danger: true
      })
      if (!ok) return
      try {
        const api = machineApi(project.machineId)
        await api.projects.removeExternal(project.spaceId, project.path)
        const spaces = await api.spaces.list()
        set((s) => spacesPatch(s, project.machineId, spaces, false))
        const selected = get().selectedProject
        if (selected?.machineId === project.machineId && selected.path === project.path) set({ selectedProject: null })
        await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    selectProject(project) {
      // Los paneles del proyecto se conservan; si no tiene ninguno, `syncPanes` muestra un agente.
      set({ selectedProject: project, centerProc: null })
    },

    upsertAgent(info) {
      set((state) => {
        const key = agentKey(info)
        const index = state.agents.findIndex((a) => agentKey(a) === key)
        if (index !== -1) {
          const agents = state.agents.slice()
          const before = agents[index].runtime.activity
          agents[index] = info
          // Se puso a trabajar (le escribiste, dictaste o aprobaste un permiso): cuenta como uso.
          if (before !== 'working' && info.runtime.activity === 'working') {
            const windows = windowsOn(state, info.machineId)
            const projectUsedAt = markUsedOn(
              state.projectUsedAt,
              info.machineId,
              info.record.projectPath,
              windows,
              Date.now()
            )
            return { agents, projectUsedAt }
          }
          return { agents }
        }
        // Si es del proyecto que se ve y este no tiene paneles, `syncPanes` lo muestra.
        return { agents: [...state.agents, info] }
      })
    },

    activateAgent(key) {
      const state = get()
      const agent = state.agents.find((a) => agentKey(a) === key)
      if (!agent) return
      const project = projectOfAgent(agent)
      closeSettingsOf(project)
      updateItemLayout({ kind: 'agent', id: key }, panes.showInFocused)
      activateSpaceOf(project)
    },

    showInFocused(item) {
      if (item.kind === 'server') get().showServerLogs(item.id)
      else get().activateAgent(item.id)
    },

    openBeside(item) {
      if (item.kind === 'server') markServerOpened(item.id)
      const selected = get().selectedProject
      if (selected) closeSettingsOf(selected)
      updateItemLayout(item, panes.openBeside)
    },

    closePane(index) {
      updateSelectedLayout((layout) => panes.closePane(layout, index))
    },

    focusPane(index) {
      updateSelectedLayout((layout) => panes.focusPane(layout, index))
    },

    toggleMaximize(index) {
      updateSelectedLayout((layout) => panes.toggleMaximize(layout, index))
    },

    async launchAgent(machineId, request) {
      const info = onMachine(machineId, await machineApi(machineId).agents.launch(request))
      get().upsertAgent(info)
      set((state) => ({
        projectUsedAt: markUsedOn(
          state.projectUsedAt,
          machineId,
          info.record.projectPath,
          windowsOn(state, machineId),
          Date.now()
        )
      }))
      // Para trabajar con varios a la vez: el agente nuevo se abre al lado (con 6 paneles, en el del foco).
      closeSettingsOf(projectOfAgent(info))
      updateItemLayout({ kind: 'agent', id: agentKey(info) }, panes.openBeside)
      return info
    },

    async quickLaunchAgent(project) {
      if (get().quickLaunchingFor !== null) return
      const windows = get().windowsOf(project.machineId)
      set({ quickLaunchingFor: projectKey(project.machineId, project.path, windows) })
      if (!sameProject(project, get().selectedProject, windows)) get().selectProject(project)
      try {
        const inspection = await machineApi(project.machineId).projects.inspect(project.path)
        const state = get()
        const records = agentsOfProject(state.agents, project, windows).map((a) => a.record)
        // Colores de todos los agentes vivos (de este proyecto y de los demás): el nuevo no repite ninguno si puede.
        const liveColors = state.agents.filter((a) => isAlive(a.runtime.status)).map((a) => agentColor(a.record))
        // Con la cascada, lo que vale en este repo lo resuelve main: aquí solo hace falta para el aislamiento.
        const cascade = machineLevels(state.machines, project.machineId)
        const view = cascade
          ? await machineApi(project.machineId)
              .agentDefaults.get({ kind: 'repo', projectPath: project.path })
              .catch(() => null)
          : null
        const prefs = view?.resolved ?? state.hostSettings.agentDefaults
        const defaults = agentDefaults(inspection, records, prefs, liveColors)
        const size = getLastTerminalSize()
        await get().launchAgent(project.machineId, {
          ...launchRequest(project.path, defaults, cascade),
          ...(size ? { cols: size.cols, rows: size.rows } : {})
        })
      } catch (err) {
        set({ notice: errorMessage(err) })
      } finally {
        set({ quickLaunchingFor: null })
      }
    },

    async renameAgent(key, title) {
      const agent = get().agents.find((a) => agentKey(a) === key)
      if (!agent) return
      const next = renamedTitle(title, agent.record.title)
      if (next === null) return
      try {
        const { api, id, machineId } = apiFor(key)
        get().upsertAgent(onMachine(machineId, await api.agents.rename(id, next)))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async setAgentColor(key, color) {
      try {
        const { api, id, machineId } = apiFor(key)
        get().upsertAgent(onMachine(machineId, await api.agents.setColor(id, color)))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async closeOrDismissAgent(key) {
      const agent = get().agents.find((a) => agentKey(a) === key)
      if (!agent) return

      if (agent.runtime.status === 'closing') return

      if (agent.runtime.status === 'running') {
        const children = liveChildren(get().agents, key).map(agentKey)
        const { ok, checked } = await get().askConfirmCheck({
          title: 'Cerrar agente',
          message: `Se cerrará "${agent.record.title}" (${baseName(agent.record.projectPath)}). Primero se intenta una salida limpia; si no responde, se termina el proceso. Si usa worktree, se conserva.`,
          confirmLabel: 'Cerrar agente',
          danger: true,
          ...(children.length > 0 ? { checkbox: cascadeCloseLabel(children.length) } : {})
        })
        if (!ok) return
        try {
          const { api, id, machineId } = apiFor(key)
          get().upsertAgent(onMachine(machineId, await api.agents.close(id)))
        } catch (err) {
          set({ notice: errorMessage(err) })
        }
        if (checked) await get().closeAgentsNow(children)
        return
      }

      try {
        await dismissFromSession(key)
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async closeAgentsNow(keys) {
      await Promise.all(
        keys.map(async (key) => {
          const agent = get().agents.find((a) => agentKey(a) === key)
          if (agent?.runtime.status !== 'running') return
          try {
            const { api, id, machineId } = apiFor(key)
            get().upsertAgent(onMachine(machineId, await api.agents.close(id)))
          } catch (err) {
            set({ notice: `No se pudo cerrar "${agent.record.title}": ${errorMessage(err)}` })
          }
        })
      )
    },

    showProc(proc) {
      set({ centerProc: proc, centerMode: 'terminals' })
    },

    backToAgent() {
      set({ centerProc: null })
    },

    upsertServer(info) {
      set((state) => {
        const key = serverKey(info)
        const index = state.servers.findIndex((s) => serverKey(s) === key)
        const servers = index === -1 ? [...state.servers, info] : state.servers.slice()
        if (index !== -1) servers[index] = info
        const opened =
          isServerActive(info.runtime.status) && !state.openedServerKeys.includes(key)
            ? [...state.openedServerKeys, key]
            : state.openedServerKeys
        return { servers, openedServerKeys: opened }
      })
    },

    forgetServer(key) {
      // Sus paneles desaparecen con él (`syncPanes`).
      set((state) => ({
        servers: state.servers.filter((s) => serverKey(s) !== key),
        openedServerKeys: state.openedServerKeys.filter((k) => k !== key)
      }))
    },

    async startServer(key) {
      try {
        const { api, id, machineId } = apiFor(key)
        const { cols, rows } = procSize()
        let result = await api.servers.start(id, false, cols, rows)
        if (!result.started) {
          const ok = await get().askConfirm({
            title: 'Puerto en uso',
            message: `El puerto ${result.port} ya está en uso. ¿Levantar igualmente?`,
            confirmLabel: 'Levantar igualmente'
          })
          if (!ok) return
          result = await api.servers.start(id, true, cols, rows)
        }
        if (result.started) get().upsertServer(onMachine(machineId, result.info))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async stopServer(key) {
      try {
        const { api, id, machineId } = apiFor(key)
        get().upsertServer(onMachine(machineId, await api.servers.stop(id)))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async restartServer(key) {
      try {
        const { api, id, machineId } = apiFor(key)
        const { cols, rows } = procSize()
        get().upsertServer(onMachine(machineId, await api.servers.restart(id, cols, rows)))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async openServer(key) {
      try {
        // El anfitrión dice qué puerto abrir y el visor lo abre: en otra máquina, con su dirección de Tailscale,
        // si responde desde aquí.
        const { id, machineId } = apiFor(key)
        const result = await getApi().shell.openServer(machineId, id)
        if (result.kind === 'unreachable') {
          const name = get().machines.find((m) => m.machineId === machineId)?.name ?? 'esa máquina'
          set({ notice: serverUnreachableText(name, result.url) })
        }
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async deleteServer(key) {
      const server = get().servers.find((s) => serverKey(s) === key)
      if (!server) return
      const running = isServerActive(server.runtime.status)
      const ok = await get().askConfirm({
        title: 'Borrar servidor',
        message: `Se borrará "${server.config.name}" de la configuración de Orquesta.${
          running ? ' Antes se parará.' : ''
        } El repo no se toca.`,
        confirmLabel: 'Borrar',
        danger: true
      })
      if (!ok) return
      try {
        const { api, id } = apiFor(key)
        await api.servers.remove(id)
        get().forgetServer(key)
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async saveServer(machineId, input) {
      const info = onMachine(machineId, await machineApi(machineId).servers.save(input))
      get().upsertServer(info)
      return info
    },

    showServerLogs(key) {
      markServerOpened(key)
      const selected = get().selectedProject
      if (selected) closeSettingsOf(selected)
      updateItemLayout({ kind: 'server', id: key }, panes.showInFocused)
    },

    openNewAgent(project) {
      set({ newAgentFor: project })
      if (!sameProject(project, get().selectedProject, get().windowsOf(project.machineId))) get().selectProject(project)
    },

    closeNewAgent() {
      set({ newAgentFor: null })
    },

    setRightTab(tab) {
      set({ rightTab: tab })
    },

    setLeftCollapsed(collapsed) {
      if (get().leftCollapsed !== collapsed) set({ leftCollapsed: collapsed })
    },

    setRightCollapsed(collapsed) {
      if (get().rightCollapsed !== collapsed) set({ rightCollapsed: collapsed })
    },

    setCenterMode(mode) {
      // Una vista de la barra también cierra los ajustes de la app (que van encima de todas).
      if (get().appSettingsOpen) {
        void get()
          .requestCloseAppSettings()
          .then((closed) => {
            if (closed && get().centerMode !== mode) set({ centerMode: mode })
          })
        return
      }
      if (get().centerMode !== mode) set({ centerMode: mode })
    },

    async loadHistory(machineId = get().localMachineId) {
      try {
        const history = await machineApi(machineId).agents.history()
        set((state) => historyPatch(state, machineId, tagRecords(machineId, history)))
      } catch (err) {
        set({ notice: `No se pudo cargar el historial de agentes: ${errorMessage(err)}` })
      }
    },

    async resumeAgent(key) {
      if (get().resuming.includes(key)) return
      // Uno de un proveedor que esta versión no conoce no se reanuda: el motivo, como aviso.
      const stored = get().history.find((r) => recordKey(r) === key)
      const blocked = stored ? agentBlockedReason(stored) : null
      if (blocked) {
        set({ notice: blocked })
        return
      }
      set((state) => ({ resuming: [...state.resuming, key] }))
      try {
        const { api, id, machineId } = apiFor(key)
        const { cols, rows } = procSize()
        const info = onMachine(machineId, await api.agents.resume(id, cols, rows))
        placeResumed(info)
        await get().loadHistory(machineId)
      } catch (err) {
        set({ notice: errorMessage(err) })
      } finally {
        set((state) => ({ resuming: state.resuming.filter((k) => k !== key) }))
      }
    },

    async resumeAgents(keys) {
      for (const key of keys) await get().resumeAgent(key)
    },

    requestDelete(key) {
      if (knownAgent(get(), key)) set({ deleteFor: key })
    },

    closeDelete() {
      set({ deleteFor: null })
    },

    async archiveAgent(key) {
      try {
        const { api, id, machineId } = apiFor(key)
        const inSession = get().agents.find((a) => agentKey(a) === key)
        if (inSession) {
          if (isAlive(inSession.runtime.status)) return false
          await dismissFromSession(key)
        }
        const history = tagRecords(machineId, await api.agents.archive(id))
        set((state) => historyPatch(state, machineId, history))
        return true
      } catch (err) {
        set({ notice: errorMessage(err) })
        return false
      }
    },

    async removeWorktree(key, force) {
      try {
        const { api, id } = apiFor(key)
        await api.agents.removeWorktree(id, force)
        return true
      } catch (err) {
        set({ notice: `El agente se eliminó, pero no se pudo borrar su worktree: ${errorMessage(err)}` })
        return false
      }
    },

    async deleteAgent(key, worktree) {
      // Vivo: se cierra primero (el diálogo ya fue la confirmación) y se espera a que deje de estarlo.
      const live = get().agents.find((a) => agentKey(a) === key)
      if (live && isAlive(live.runtime.status)) {
        const { title } = live.record
        try {
          if (live.runtime.status === 'running') {
            const { api, id, machineId } = apiFor(key)
            get().upsertAgent(onMachine(machineId, await api.agents.close(id)))
          }
        } catch (err) {
          set({ notice: `No se pudo cerrar "${title}": ${errorMessage(err)}` })
          return
        }
        const stillAlive = (state: OrquestaState): boolean => {
          const agent = state.agents.find((a) => agentKey(a) === key)
          return agent !== undefined && isAlive(agent.runtime.status)
        }
        if (!(await waitForState(useStore, (state) => !stillAlive(state), DELETE_CLOSE_TIMEOUT_MS))) {
          set({ notice: `"${title}" no se cerró a tiempo y no se ha eliminado. Ciérralo y vuelve a intentarlo.` })
          return
        }
      }
      if (!(await get().archiveAgent(key))) return
      // El worktree antes de olvidar: main lo busca por el registro del agente.
      if (worktree.remove) await get().removeWorktree(key, worktree.force)
      try {
        const { api, id, machineId } = apiFor(key)
        const history = tagRecords(machineId, await api.agents.forget(id))
        set((state) => historyPatch(state, machineId, history))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    openAppSettings(section) {
      set((state) => ({ appSettingsOpen: true, appSettingsSection: section ?? state.appSettingsSection }))
    },

    closeAppSettings() {
      set({ appSettingsOpen: false, appSettingsDirty: false })
    },

    async requestCloseAppSettings() {
      if (!get().appSettingsOpen) return true
      if (get().appSettingsDirty) {
        const discard = await get().askConfirm({
          title: 'Cambios sin guardar',
          message: 'Los cambios de «Nuevos agentes» no se han guardado. ¿Descartarlos y cerrar los ajustes?',
          confirmLabel: 'Descartar y cerrar',
          danger: true
        })
        if (!discard) return false
      }
      get().closeAppSettings()
      return true
    },

    setAppSettingsDirty(dirty) {
      if (get().appSettingsDirty !== dirty) set({ appSettingsDirty: dirty })
    },

    async restartAgents(keys) {
      for (const key of keys) {
        try {
          const { api, id, machineId } = apiFor(key)
          const { cols, rows } = procSize()
          const info = onMachine(machineId, await api.agents.restart(id, cols, rows))
          // Terminal nueva para la salida nueva (la anterior pudo quedar congelada al cerrarse).
          set((state) => ({ terminalEpoch: { ...state.terminalEpoch, [key]: (state.terminalEpoch[key] ?? 0) + 1 } }))
          get().upsertAgent(info)
        } catch (err) {
          set({ notice: errorMessage(err) })
        }
      }
    },

    dismissLastSession() {
      set({ lastSessionDismissed: true })
    },

    applyRestoredPanes(paneLayouts, paneMemory) {
      set({ paneLayouts, paneMemory })
    },

    runShortcut(action) {
      const state = get()
      const project = state.selectedProject
      switch (action.type) {
        case 'new-agent':
          if (project) void state.quickLaunchAgent(project)
          return
        case 'agent-n': {
          if (!project) return
          const live = agentsOfProject(state.agents, project, state.windowsOf(project.machineId)).filter((a) =>
            isAlive(a.runtime.status)
          )
          const agent = live[action.index]
          if (agent) state.showInFocused({ kind: 'agent', id: agentKey(agent) })
          return
        }
        case 'project-settings':
          if (project) useSettingsStore.getState().open(repoTarget(project, machineLevels(state.machines, project.machineId)))
          return
        case 'close-agent': {
          // En la vista «Agentes», el de la tarjeta (o el minimodal) con el foco; pide confirmación con su nombre.
          const id = state.centerMode === 'agents' ? keyboardFocusedAgentId() : state.activeAgentKey
          if (id) void state.closeOrDismissAgent(id)
          return
        }
        case 'open-beside': {
          const id = keyboardFocusedAgentId() ?? state.activeAgentKey
          if (!id) return
          const shown = selectedLayout(state).panes.some((p) => samePane(p, { kind: 'agent', id }))
          if (!shown) state.openBeside({ kind: 'agent', id })
          return
        }
        case 'next-pending': {
          // Las máquinas sin conexión no cuentan.
          const pending = forAttention(state.agents, state.machines, state.localMachineId)
          if (state.centerMode === 'focus') {
            // En Foco: la ficha pasa al siguiente de la cola (con un borrador, pide confirmar antes).
            const focus = useFocusStore.getState()
            const queue = focusQueue(pendingQueue(pending, state.seenDone).map(agentKey), focus.later)
            const next = nextInQueue(queue, focus.currentKey)
            if (!next) return
            const title = (key: string | null): string =>
              state.agents.find((a) => agentKey(a) === key)?.record.title ?? 'el agente'
            focus.guard(() => useFocusStore.getState().pin(next, 'queue'), title(next), title(focus.currentKey))
            return
          }
          if (state.centerMode === 'agents') {
            // Sin salir de la vista: abre el minimodal del siguiente pendiente (tras el abierto, si lo hay).
            const view = useAgentsViewStore.getState()
            const id = nextPendingAgent(pending, state.seenDone, view.openId)
            if (id) view.open(id)
            return
          }
          const id = nextPendingAgent(pending, state.seenDone, state.activeAgentKey)
          if (id) state.activateAgent(id)
          return
        }
        case 'toggle-center':
          state.setCenterMode(state.centerMode === 'agents' ? 'terminals' : 'agents')
          return
        case 'view':
          state.setCenterMode(action.mode)
          return
      }
    },

    askConfirm(options) {
      return get()
        .askConfirmCheck(options)
        .then((result) => result.ok)
    },

    askConfirmCheck(options) {
      // Si había otra confirmación pendiente, se da por cancelada.
      get().confirm?.resolve(false, false)
      return new Promise<{ ok: boolean; checked: boolean }>((resolve) => {
        set({ confirm: { ...options, resolve: (ok, checked) => resolve({ ok, checked }) } })
      })
    },

    resolveConfirm(ok, checked = false) {
      const pending = get().confirm
      if (!pending) return
      set({ confirm: null })
      pending.resolve(ok, ok && checked)
    },

    async toggleVoice(key) {
      const state = get()
      const agent = state.agents.find((a) => agentKey(a) === key)
      if (agent?.runtime.status !== 'running') return
      // Sin dictado en su proveedor (Grok): ni con el atajo.
      if (!agentFeatures(agentProviderOf(agent.record)).voice) return
      const { next, steps } = toggleVoice(voiceOf(state), key, Date.now(), viaOf)
      set(next)
      scheduleVoiceReset(next)
      try {
        for (const step of steps) await runVoiceStep(step)
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    settleVoice() {
      const state = get()
      const current = voiceOf(state)
      const alive = new Set(state.agents.filter((a) => a.runtime.status === 'running').map(agentKey))
      const next = settleVoice(current, alive, Date.now())
      if (next === current) return
      set(next)
      // Grababa con el micro de este equipo para un agente que ya no vive: se para (el texto va a un aviso).
      const gone = current.recordingAgentId
      if (gone !== null && !alive.has(gone) && viaOf(gone) === 'dictation') {
        runVoiceStep({ kind: 'dictate', action: 'stop', agentId: gone }).catch((err: unknown) => {
          set({ notice: errorMessage(err) })
        })
      }
    },

    prepareDictation(key) {
      if (viaOf(key) !== 'dictation' || preparingDictation) return
      if (dictationStatus !== null && dictationStatus.phase !== 'idle') return
      preparingDictation = true
      void (async () => {
        try {
          const dictation = getApi().dictation
          const status = dictationStatus ?? (await dictation.status())
          onDictationStatus(status)
          if (status.phase === 'idle') onDictationStatus(await dictation.prepare())
        } catch {
          // Solo era adelantarse: el clic lo vuelve a intentar y enseña el error.
        } finally {
          preparingDictation = false
        }
      })()
    },

    noteTerminalInput(key, data) {
      // Escribir en su terminal es mirarlo: su terminado cuenta como visto.
      const state = get()
      const seenDone = markSeen(state.seenDone, state.agents.find((a) => agentKey(a) === key))
      if (seenDone !== state.seenDone) set({ seenDone })
      // Con el dictado local, el botón sigue a su estado, no a las teclas de la terminal.
      if (state.recordingAgentId !== key || viaOf(key) === 'dictation' || !stopsVoice(data)) return
      set(VOICE_IDLE)
      scheduleVoiceReset(VOICE_IDLE)
    },

    markAgentSeen(key) {
      const state = get()
      const seenDone = markSeen(state.seenDone, state.agents.find((a) => agentKey(a) === key))
      if (seenDone !== state.seenDone) set({ seenDone })
    },

    async sendText(key, text) {
      const running = (): boolean => get().agents.find((a) => agentKey(a) === key)?.runtime.status === 'running'
      const input = replyInput(text)
      if (input === null || !running()) return false
      // El mismo camino que la terminal: cuenta como escribirle (visto, y para el dictado si graba).
      const source = terminalSource('agent', key)
      source.write(input)
      await new Promise((resolve) => setTimeout(resolve, REPLY_ENTER_DELAY_MS))
      if (!running()) return false
      source.write(REPLY_SUBMIT)
      return true
    }
  }
})

function voiceOf(state: Pick<OrquestaState, 'recordingAgentId' | 'recordingSince'>): VoiceState {
  return { recordingAgentId: state.recordingAgentId, recordingSince: state.recordingSince }
}

let voiceTimer: ReturnType<typeof setTimeout> | null = null

/** Claude para solo a los 10 min: el botón vuelve a reposo a la vez. */
function scheduleVoiceReset(state: VoiceState): void {
  if (voiceTimer !== null) clearTimeout(voiceTimer)
  voiceTimer = null
  if (state.recordingAgentId === null) return
  voiceTimer = setTimeout(() => {
    voiceTimer = null
    useStore.getState().settleVoice()
  }, VOICE_MAX_MS + 50)
}

/** Cómo graba el micro de ese agente: en su terminal o, si es de otra máquina, con el dictado local. */
function viaOf(key: string): VoiceVia {
  return voiceVia(key, useStore.getState().localMachineId)
}

// ── Dictado local (agentes de otra máquina) ──

/** A quién va lo que graba el dictado local (ver `applyDictationStatus`). */
let dictationTrack: DictationTrack = DICTATION_TRACK_IDLE
/** Último estado conocido del dictado local (null hasta preguntarlo o recibirlo). */
let dictationStatus: DictationStatus | null = null
let preparingDictation = false

/** Un paso de `toggleVoice`: Space en la terminal, el dictado local o una espera. */
async function runVoiceStep(step: VoiceStep): Promise<void> {
  if (step.kind === 'wait') {
    await new Promise((resolve) => setTimeout(resolve, step.ms))
    return
  }
  if (step.kind === 'tap') {
    // Un toque de Space con el cuadro vacío empieza o para el dictado (modo `tap`).
    const { api, id } = apiFor(step.agentId)
    api.agents.write(id, ' ')
    return
  }
  const dictation = getApi().dictation
  if (step.action === 'stop') {
    if (dictationTrack.recording === step.agentId) onDictationStatus(await dictation.tap())
    else if (dictationTrack.armed === step.agentId) {
      // Aún arrancaba: otro toque hace que no grabe al estar lista.
      dictationTrack = { ...dictationTrack, armed: null }
      onDictationStatus(await dictation.tap())
    }
    return
  }
  // Mientras transcribe lo anterior no se puede grabar: se espera (un rato como mucho).
  const until = Date.now() + DICTATION_SETTLE_MS
  while (dictationStatus?.phase === 'transcribing' && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  // Pidió parar (u otro agente) mientras se esperaba.
  if (useStore.getState().recordingAgentId !== step.agentId) return
  dictationTrack = { ...dictationTrack, armed: step.agentId }
  const status = await dictation.tap()
  if (status.phase === 'transcribing' && dictationTrack.armed === step.agentId) {
    dictationTrack = { ...dictationTrack, armed: null }
    stopVoiceButton(step.agentId)
    useStore.getState().setNotice('El dictado anterior aún se está transcribiendo. Vuelve a intentarlo en un momento.')
    return
  }
  onDictationStatus(status)
}

function stopVoiceButton(agentId: string): void {
  if (useStore.getState().recordingAgentId !== agentId) return
  useStore.setState(VOICE_IDLE)
  scheduleVoiceReset(VOICE_IDLE)
}

/** Nuevo estado del dictado local: el botón del agente para el que graba lo sigue; los fallos, en `notice`. */
function onDictationStatus(status: DictationStatus): void {
  dictationStatus = status
  const update = applyDictationStatus(dictationTrack, status)
  dictationTrack = update.track
  if (update.stopped !== null) stopVoiceButton(update.stopped)
  if (update.notice !== null) useStore.getState().setNotice(update.notice)
}

/** Texto dictado: al agente para el que se grabó, como «Responder con texto». Nunca se pierde en silencio. */
async function onDictationTranscript(transcript: DictationTranscript): Promise<void> {
  const { track, agentId } = takeTranscript(dictationTrack)
  dictationTrack = track
  const state = useStore.getState()
  if (agentId === null) {
    state.setNotice(`Llegó un texto dictado sin agente al que enviarlo: «${transcript.text}»`)
    return
  }
  const title = state.agents.find((a) => agentKey(a) === agentId)?.record.title ?? 'El agente'
  const sent = await state.sendText(agentId, transcript.text).catch(() => false)
  if (!sent) {
    useStore.getState().setNotice(`«${title}» ya no está en marcha y no se le envió lo dictado: «${transcript.text}»`)
  }
}

/**
 * El dictado se da por terminado si el agente que graba deja de estar vivo o desaparece, si se para o
 * cancela a mano desde su terminal o si empieza un turno nuevo (el prompt ya se envió). Con el dictado local
 * (agentes de otra máquina), el botón sigue a su estado.
 */
export function connectVoice(): () => void {
  setAgentInputListener((key, data) => useStore.getState().noteTerminalInput(key, data))
  const unsubscribe = useStore.subscribe((state, prev) => {
    const id = state.recordingAgentId
    if (state.agents === prev.agents || id === null) return
    const before = prev.agents.find((a) => agentKey(a) === id)?.runtime.activity
    const now = state.agents.find((a) => agentKey(a) === id)?.runtime.activity
    if (viaOf(id) === 'pty' && startedNewTurn(before, now)) {
      useStore.setState(VOICE_IDLE)
      scheduleVoiceReset(VOICE_IDLE)
      return
    }
    state.settleVoice()
  })
  const dictation = getApi().dictation
  const offState = dictation.onState(onDictationStatus)
  const offTranscript = dictation.onTranscript((transcript) => void onDictationTranscript(transcript))
  return () => {
    setAgentInputListener(null)
    unsubscribe()
    offState()
    offTranscript()
  }
}

// ── Máquinas ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Avisos de una máquina: suenan si el sonido está activado y la máquina cuenta para los avisos (la de esta ventana
 * o una conectada; una desconectada nunca, como en la insignia y las notificaciones).
 */
function playAlert(machineId: string, kind: Parameters<typeof playSound>[0]): void {
  const { clientPrefs, machines, localMachineId } = useStore.getState()
  if (!attentionMachines(machines, localMachineId).has(machineId)) return
  if (clientPrefs.soundEnabled) playSound(kind, clientPrefs.volume)
}

/** Vuelve a buscar `claude` en otra máquina (tras instalarlo allí) y relee sus cuentas. */
async function recheckRemoteClaude(machineId: string): Promise<void> {
  const api = machineApi(machineId)
  try {
    const info = await api.claude.recheck()
    useStore.setState((s) => ({ remoteHostInfo: { ...s.remoteHostInfo, [machineId]: info } }))
    useStore.getState().setAccounts(await api.accounts.refresh(), machineId)
  } catch (err) {
    useStore.getState().setNotice(errorMessage(err))
  }
}

/**
 * Eventos del anfitrión de una máquina: agentes, avisos, servidores, tareas de bienvenida y cuentas. Devuelve la
 * baja.
 */
function connectMachineEvents(machineId: string, isLocal: boolean): () => void {
  const api = machineApi(machineId)
  const store = (): OrquestaState => useStore.getState()
  const tasksOf = (): Record<string, SetupTaskInfo> =>
    isLocal ? store().setupTasks : (store().remoteSetupTasks[machineId] ?? {})
  const offs = [
    api.agents.onUpdate((info) => store().upsertAgent(onMachine(machineId, info))),
    api.agents.onAlert((alert) => playAlert(machineId, alert.kind)),
    api.servers.onUpdate((info) => store().upsertServer(onMachine(machineId, info))),
    api.servers.onRemoved((id) => store().forgetServer(machineKey(machineId, id))),
    // Al terminar una instalación (`claude` o `grok`), se vuelven a buscar las CLIs. Al terminar un inicio de sesión
    // no hace falta nada: el anfitrión vuelve a comprobar esa cuenta y manda las cuentas.
    api.setup.onUpdate((info) => {
      const prev = tasksOf()[setupTaskKey(info)]
      store().upsertSetupTask(info, machineId)
      const justExited = info.status === 'exited' && !(prev?.id === info.id && prev.status === 'exited')
      if (!justExited || !isProviderInstallTask(info.task)) return
      if (isLocal) void store().recheckClaude()
      else void recheckRemoteClaude(machineId)
    }),
    api.accounts.onChanged((accounts) => store().setAccounts(accounts, machineId))
  ]
  return () => {
    for (const off of offs) off()
  }
}

/**
 * Las máquinas de la ventana y sus eventos: la de esta ventana desde ya (antes de la carga inicial, para no perder
 * nada) y cada una que aparezca en la lista, mientras esté en ella. Devuelve la baja.
 */
export function connectMachines(): () => void {
  const local = useStore.getState().localMachineId
  const connected = new Map<string, () => void>([[local, connectMachineEvents(local, true)]])
  const sync = (machines: MachineInfo[]): void => {
    for (const machine of machines) {
      if (!connected.has(machine.machineId)) {
        connected.set(machine.machineId, connectMachineEvents(machine.machineId, machine.isLocal))
      }
    }
    for (const [machineId, off] of connected) {
      if (machineId !== local && !machines.some((m) => m.machineId === machineId)) {
        off()
        connected.delete(machineId)
      }
    }
  }
  let changed = false
  const offList = getApi().machines.onChanged((machines) => {
    changed = true
    sync(machines)
    useStore.getState().setMachines(machines)
  })
  // Las que ya estaban conectadas al cargar (o recargar) la ventana no vuelven a avisar: sus eventos, desde ya.
  getApi()
    .machines.list()
    .then((machines) => {
      if (!changed) sync(machines)
    })
    .catch(() => undefined)
  return () => {
    offList()
    for (const off of connected.values()) off()
    connected.clear()
  }
}

/** La lista de máquinas al arrancar (después llega por `machinesChanged`). */
async function loadMachines(): Promise<void> {
  try {
    useStore.getState().setMachines(await getApi().machines.list())
  } catch {
    // Sin lista: se sigue con la de esta ventana (la interfaz no agrupa).
  }
}

/** Todo lo de una máquina (otra que la de esta ventana) recién conectada: sustituye su foto. */
async function loadMachineData(machineId: string): Promise<void> {
  const api = machineApi(machineId)
  try {
    const [spaces, agents, servers, history] = await Promise.all([
      api.spaces.list(),
      api.agents.list(),
      api.servers.list(),
      api.agents.history()
    ])
    const state = useStore.getState()
    // Se desconectó (o se quitó) mientras tanto: se queda la foto.
    if (state.machines.find((m) => m.machineId === machineId)?.status !== 'online') return
    useStore.setState({
      spaces: replaceMachineItems(
        state.spaces,
        machineId,
        spaces.spaces.map((s) => onMachine(machineId, s))
      ),
      agents: replaceMachineItems(
        state.agents,
        machineId,
        agents.map((a) => onMachine(machineId, a))
      ),
      servers: replaceMachineItems(
        state.servers,
        machineId,
        servers.map((s) => onMachine(machineId, s))
      ),
      history: replaceMachineItems(
        state.history,
        machineId,
        history.map((r) => onMachine(machineId, r))
      ),
      historyLoaded: { ...state.historyLoaded, [machineId]: true }
    })
  } catch (err) {
    useStore.getState().setNotice(`No se pudo cargar una máquina: ${errorMessage(err)}`)
  }
  await loadMachineAccounts(machineId)
}

/**
 * Cuentas, tareas de bienvenida y `claude` de otra máquina recién conectada (Ajustes → Cuentas y el bloque de
 * abajo). Aparte de lo demás: un anfitrión sin cuentas legibles no deja la máquina sin spaces ni agentes.
 */
async function loadMachineAccounts(machineId: string): Promise<void> {
  const api = machineApi(machineId)
  try {
    const [accounts, hostInfo] = await Promise.all([api.accounts.list(), api.host.info()])
    if (useStore.getState().machines.find((m) => m.machineId === machineId)?.status !== 'online') return
    useStore.setState((s) => ({ remoteHostInfo: { ...s.remoteHostInfo, [machineId]: hostInfo } }))
    // Los inicios de sesión en curso vienen con sus cuentas (`login`).
    useStore.getState().setAccounts(accounts, machineId)
  } catch {
    // Sin cuentas de esa máquina: Ajustes → Cuentas lo dice al elegirla.
  }
}

/** `record` sin la clave `key` (el mismo objeto si no la tenía). */
function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!Object.hasOwn(record, key)) return record
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key))
}

/** Una máquina que ya no está en la lista: fuera todo lo suyo (sus paneles los quita `syncPanes`). */
function dropMachineData(machineId: string): void {
  const state = useStore.getState()
  const activeGone = state.activeSpaceKey !== null && parseMachineKey(state.activeSpaceKey)?.machineId === machineId
  useStore.setState({
    spaces: state.spaces.filter((s) => s.machineId !== machineId),
    agents: state.agents.filter((a) => a.machineId !== machineId),
    servers: state.servers.filter((s) => s.machineId !== machineId),
    history: state.history.filter((r) => r.machineId !== machineId),
    remoteAccounts: withoutKey(state.remoteAccounts, machineId),
    remoteSetupTasks: withoutKey(state.remoteSetupTasks, machineId),
    remoteHostInfo: withoutKey(state.remoteHostInfo, machineId),
    ...(activeGone ? { activeSpaceKey: null, projects: [] } : {}),
    ...(state.selectedProject?.machineId === machineId ? { selectedProject: null } : {})
  })
}

export function readMachineCache(): ReturnType<typeof parseMachineCache> {
  try {
    return parseMachineCache(globalThis.localStorage?.getItem(MACHINE_CACHE_KEY) ?? null)
  } catch {
    return {}
  }
}

/**
 * Se desconectó: lo que se ve de ella se queda como última foto (y se guarda para la próxima vez). También mientras
 * está conectada (`state/remoteMachines.ts`), para tenerla al abrir otra vez la app.
 */
export function saveMachineSnapshot(machineId: string): void {
  const cache = readMachineCache()
  cache[machineId] = snapshotOf(useStore.getState(), machineId, Date.now())
  try {
    localStorage.setItem(MACHINE_CACHE_KEY, JSON.stringify(cache))
  } catch {
    // Sin espacio o sin acceso: la foto sigue en memoria mientras la ventana esté abierta.
  }
}

/** Una máquina que aparece sin conexión: su última foto guardada, si la hay. */
function restoreMachineSnapshot(machineId: string): void {
  const snapshot = readMachineCache()[machineId]
  if (!snapshot) return
  const restored = restoreSnapshot(snapshot)
  const state = useStore.getState()
  useStore.setState({
    spaces: replaceMachineItems(state.spaces, machineId, restored.spaces),
    agents: replaceMachineItems(state.agents, machineId, restored.agents),
    servers: replaceMachineItems(state.servers, machineId, restored.servers)
  })
}

/** Mientras haya una sola máquina: los datos de su anfitrión con la versión de Orquesta del visor. */
function appInfoOf(client: ClientInfo, host: HostInfo): AppInfo {
  return { ...host, appVersion: client.appVersion }
}

/** Un lado de los ajustes (visor o anfitrión): se carga una vez y se guarda con un pequeño retardo. */
function settingsSync<T extends object>(side: {
  load(): Promise<T>
  save(patch: Partial<T>): Promise<T>
  apply(value: T): void
}): { queue(patch: Partial<T>): void; load(): Promise<void> } {
  let pending: Partial<T> = {}
  let timer: ReturnType<typeof setTimeout> | null = null

  async function flush(): Promise<void> {
    timer = null
    const patch = pending
    pending = {}
    try {
      const saved = await side.save(patch)
      // Si mientras tanto hubo otro cambio, ese manda sobre lo guardado.
      side.apply({ ...saved, ...pending })
    } catch (err) {
      useStore.getState().setNotice(`No se pudieron guardar los ajustes: ${errorMessage(err)}`)
    }
  }

  return {
    queue(patch) {
      pending = { ...pending, ...patch }
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => void flush(), 300)
    },
    async load() {
      try {
        side.apply({ ...(await side.load()), ...pending })
      } catch {
        // Se quedan los valores por defecto.
      }
    }
  }
}

const clientPrefsSync = settingsSync<ClientPrefs>({
  load: () => getApi().clientPrefs.get(),
  save: (patch) => getApi().clientPrefs.set(patch),
  apply: (clientPrefs) => useStore.setState({ clientPrefs })
})

const hostSettingsSync = settingsSync<HostSettings>({
  load: () => machineApi(useStore.getState().localMachineId).hostSettings.get(),
  save: (patch) => machineApi(useStore.getState().localMachineId).hostSettings.set(patch),
  apply: (hostSettings) => useStore.setState({ hostSettings })
})

/** Ajustes: van aparte para que un fallo aquí no impida abrir los agentes. */
async function loadPreferences(): Promise<void> {
  await Promise.all([clientPrefsSync.load(), hostSettingsSync.load()])
}

/** Cuentas (con sus límites). Si ya llegó un cambio por `onChanged`, ese es más reciente. */
async function loadAccounts(): Promise<void> {
  try {
    const accounts = await machineApi(useStore.getState().localMachineId).accounts.list()
    if (useStore.getState().accounts === null) useStore.getState().setAccounts(accounts)
  } catch (err) {
    useStore.getState().setNotice(`No se pudieron cargar las cuentas: ${errorMessage(err)}`)
  }
}

async function loadServers(machineId: string): Promise<void> {
  try {
    const list = (await machineApi(machineId).servers.list()).map((s) => onMachine(machineId, s))
    const { servers, openedServerKeys } = useStore.getState()
    const merged = mergeByKey(list, servers, serverKey)
    const active = merged.filter((s) => isServerActive(s.runtime.status)).map(serverKey)
    useStore.setState({
      servers: merged,
      openedServerKeys: [...new Set([...openedServerKeys, ...active])]
    })
  } catch (err) {
    useStore.getState().setNotice(`No se pudieron cargar los servidores: ${errorMessage(err)}`)
  }
}

/** Clic en una notificación del sistema: muestra ese agente (cambia de proyecto y de space si hace falta). */
export function connectFocusRequests(): () => void {
  return getApi().agents.onFocusRequest(({ machineId, agentId }) =>
    useStore.getState().activateAgent(machineKey(machineId, agentId))
  )
}

/** Insignia: agentes vivos que te necesitan en las máquinas conectadas. Solo se envía cuando cambia. */
export function connectBadge(): () => void {
  let last: number | null = null
  const update = (state: OrquestaState): void => {
    if (!state.initialized) return
    const count = needsYouCount(forAttention(state.agents, state.machines, state.localMachineId))
    if (count === last) return
    last = count
    const image = count > 0 ? drawBadge(count) : null
    getApi()
      .app.setBadge(count, image)
      .catch(() => {
        // Si falla, se reintenta en el próximo cambio.
        last = null
      })
  }
  update(useStore.getState())
  return useStore.subscribe(update)
}

/** Hasta recuperar los paneles guardados no se guarda nada (se perderían los de la última vez). */
let uiRestored = false

/**
 * Recupera los paneles guardados: se pintan los que existen y el resto queda reservado (los agentes
 * dormidos que vuelvan irán a su sitio; lo que ya no existe lo olvida `syncPanes`).
 */
function restoreUi(): void {
  if (uiRestored) return
  uiRestored = true
  const saved = savedUi?.layouts ?? {}
  const state = useStore.getState()
  const agentKeys = new Set(state.agents.map(agentKey))
  const serverKeys = new Set(state.servers.map(serverKey))
  const exists = (pane: Pane): boolean => (pane.kind === 'agent' ? agentKeys : serverKeys).has(pane.id)
  const paneLayouts = { ...state.paneLayouts }
  const paneMemory = { ...state.paneMemory }
  for (const [key, layout] of Object.entries(saved)) {
    const visible = visibleLayout(layout, exists)
    const current = paneLayouts[key]
    // Lo guardado manda sobre el panel que se abrió solo al arrancar.
    if (visible.panes.length > 0 && (!current || current.panes.length <= 1)) paneLayouts[key] = visible
    paneMemory[key] = mergeMemory(paneLayouts[key]?.panes ?? [], layout.panes, () => true)
  }
  state.applyRestoredPanes(paneLayouts, paneMemory)
}

function savedLayouts(state: OrquestaState): Record<string, SavedLayout> {
  const layouts: Record<string, SavedLayout> = {}
  for (const key of new Set([...Object.keys(state.paneLayouts), ...Object.keys(state.paneMemory)])) {
    const saved = toSavedLayout(state.paneLayouts[key] ?? EMPTY_LAYOUT, state.paneMemory[key] ?? [])
    if (saved) layouts[key] = saved
  }
  return layouts
}

/** Guarda en `localStorage` el proyecto, la pestaña, los paneles y el último uso (con un pequeño retardo). */
export function connectUiMemory(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const save = (): void => {
    timer = null
    const state = useStore.getState()
    const ui: SavedUi = {
      selectedProject: state.selectedProject,
      rightTab: state.rightTab,
      centerMode: state.centerMode,
      layouts: savedLayouts(state),
      projectUsedAt: trimUsedAt(state.projectUsedAt),
      ...(state.leftCollapsed ? { leftCollapsed: true } : {}),
      ...(state.rightCollapsed ? { rightCollapsed: true } : {})
    }
    try {
      localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(ui))
    } catch {
      // Sin espacio o sin acceso: no es grave, solo no se recordará.
    }
  }
  const unsubscribe = useStore.subscribe((state, prev) => {
    if (!uiRestored) return
    if (
      state.selectedProject === prev.selectedProject &&
      state.rightTab === prev.rightTab &&
      state.leftCollapsed === prev.leftCollapsed &&
      state.rightCollapsed === prev.rightCollapsed &&
      state.centerMode === prev.centerMode &&
      state.paneLayouts === prev.paneLayouts &&
      state.paneMemory === prev.paneMemory &&
      state.projectUsedAt === prev.projectUsedAt
    ) {
      return
    }
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(save, 400)
  })
  return () => {
    unsubscribe()
    if (timer !== null) {
      clearTimeout(timer)
      save()
    }
  }
}

// Solo en desarrollo: si una actualización en caliente toca este store (o algo que importa), se recarga la página
// entera antes de aplicarla. El estado y las conexiones con el proceso principal viven aquí, y un reemplazo a medias
// deja dos copias del store: unos componentes con datos y otros vacíos.
if (import.meta.hot) {
  import.meta.hot.on('vite:beforeUpdate', (payload) => {
    if (payload.updates.some((u) => u.path.includes('/state/store') || u.acceptedPath.includes('/state/store'))) {
      window.location.reload()
    }
  })
  import.meta.hot.accept(() => window.location.reload())
}
