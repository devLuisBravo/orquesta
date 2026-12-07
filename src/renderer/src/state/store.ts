import { create } from 'zustand'
import {
  DEFAULT_CLIENT_PREFS,
  DEFAULT_HOST_SETTINGS,
  type AccountsState,
  type AgentColor,
  type AgentInfo,
  type AgentRecord,
  type AppInfo,
  type ClientInfo,
  type ClientPrefs,
  type DevServerConfigInput,
  type DevServerInfo,
  type HostInfo,
  type HostSettings,
  type LaunchRequest,
  type Project,
  type SetupTask,
  type SetupTaskInfo,
  type Space,
  type SpacesState
} from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { baseName, isAlive } from '@renderer/lib/format'
import { markSeen, seenAfterChange, type SeenDone } from '@renderer/lib/agentState'
import { needsYouCount } from '@renderer/lib/agentsView'
import { nextPendingAgent } from '@renderer/lib/pending'
import { waitForState } from '@renderer/lib/waitFor'
import { drawBadge } from '@renderer/lib/badge'
import { playSound } from '@renderer/lib/sounds'
import { belongsToSpace, detectWindows, normalizePath, samePath, spaceOfProject } from '@renderer/lib/paths'
import { isServerActive } from '@renderer/lib/servers'
import { getLastTerminalSize, terminalSource } from '@renderer/lib/terminalBus'
import * as panes from '@renderer/lib/panes'
import type { AppSettingsSection } from '@renderer/lib/appSettings'
import { agentDefaults, launchRequest, renamedTitle } from '@renderer/lib/newAgent'
import { agentColor } from '@renderer/lib/agentColors'
import { useSettingsStore } from './settingsStore'
import { EMPTY_LAYOUT, focusedPane, samePane, type Pane, type PaneLayout } from '@renderer/lib/panes'
import {
  mergeMemory,
  parseSavedUi,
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
import { markUsed, projectToOpen, trimUsedAt, type UsedAt } from '@renderer/lib/recent'
import {
  settleVoice,
  startedNewTurn,
  stopsVoice,
  toggleVoice,
  VOICE_IDLE,
  VOICE_MAX_MS,
  type VoiceState
} from '@renderer/lib/voice'
import { setAgentInputListener } from '@renderer/lib/terminalBus'
import { dropOrphanLogins, setupTaskKey, upsertTask } from '@renderer/lib/setup'
import { globalAccount } from '@renderer/lib/account'
import type { ShortcutAction } from '@renderer/lib/shortcuts'
import { REPLY_ENTER_DELAY_MS, REPLY_SUBMIT, replyInput } from '@renderer/lib/reply'
import { useAgentsViewStore } from './agentsViewStore'
import type { ResolvedTheme } from '@renderer/lib/theme'

export interface ConfirmOptions {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
}

interface ConfirmRequest extends ConfirmOptions {
  resolve: (ok: boolean) => void
}

/** Terminal de una tarea de bienvenida que se ve en el centro en lugar de la rejilla. */
export interface CenterProc {
  kind: 'setup'
  id: string
}

/** Tamaño con el que se arranca un proceso auxiliar; la terminal se ajusta al mostrarse. */
const DEFAULT_PROC_SIZE = { cols: 120, rows: 30 }

function procSize(): { cols: number; rows: number } {
  return getLastTerminalSize() ?? DEFAULT_PROC_SIZE
}

interface OrquestaState {
  appInfo: AppInfo | null
  initialized: boolean
  /** Aviso global (errores de IPC fuera de un diálogo). */
  notice: string | null
  /**
   * Cuentas de Claude (cada una con su sesión, sus límites y su inicio de sesión), la global y las fijadas
   * por space y por repo. null hasta la primera lectura.
   */
  accounts: AccountsState | null
  /**
   * Última tarea de bienvenida de cada clase: `install-claude` y un inicio de sesión por cuenta
   * (`login:<id>`, ver `setupTaskKey`): cada cuenta tiene su propia terminal.
   */
  setupTasks: Record<string, SetupTaskInfo>

  spaces: Space[]
  activeSpaceId: string | null
  projects: Project[]
  projectsLoading: boolean
  projectsError: string | null
  selectedProjectPath: string | null
  /**
   * Último uso de cada proyecto (epoch ms; clave: `normalizePath` de la ruta). Cuenta lanzar o reanudar
   * un agente y que uno se ponga a trabajar; seleccionar el proyecto no. Ordena la barra izquierda.
   */
  projectUsedAt: UsedAt

  /** Agentes de esta sesión (vivos y cerrados no descartados), en orden de apertura. */
  agents: AgentInfo[]
  /**
   * Agente del panel con foco del proyecto seleccionado (o ninguno). Derivado de `paneLayouts`:
   * no se escribe a mano, lo recalcula `syncPanes` en cada cambio.
   */
  activeAgentId: string | null
  /** Terminados que el usuario ya vio (ver `seenAfterChange`). Solo en memoria. */
  seenDone: SeenDone
  /** Último agente visto en cada proyecto (clave: ruta del proyecto). */
  lastAgentByProject: Record<string, string>
  /** Paneles del centro de cada proyecto (clave: `normalizePath` de la ruta). */
  paneLayouts: Record<string, PaneLayout>
  /**
   * Orden completo de los paneles de cada proyecto: los visibles y los reservados (agentes dormidos que
   * tenían panel). Un agente que se reanuda vuelve a su sitio. Lo mantiene `syncPanes`.
   */
  paneMemory: Record<string, Pane[]>
  /** Sube al reiniciar un agente: su terminal se vuelve a montar (salida nueva). */
  terminalEpoch: Record<string, number>
  /** Pestaña del panel derecho. */
  rightTab: RightTab
  /**
   * Qué se ve en el centro: las terminales (rejilla del proyecto) o la vista «Agentes» (tarjetas de todos
   * los agentes vivos). Mostrar algo en un panel (un agente, un servidor, una tarea, los ajustes) vuelve a
   * las terminales.
   */
  centerMode: CenterMode
  /** Registros guardados que no están en esta sesión: dormidos (y archivados antiguos, que no se muestran). */
  history: AgentRecord[]
  /**
   * El historial llegó de main al menos una vez. Hasta entonces (o si falló la carga) no se sabe quién
   * está dormido: se conservan todos los paneles reservados de agentes que no están en la sesión.
   */
  historyLoaded: boolean
  /** Se cerró el aviso de «agentes de la última vez». */
  lastSessionDismissed: boolean
  /** Agentes que se están reanudando (evita el doble clic). */
  resuming: string[]
  /** Agente cuya eliminación de Orquesta se está confirmando (diálogo). */
  deleteFor: string | null
  /** Modal «Ajustes de la app» (engranaje de la cabecera) abierto. */
  appSettingsOpen: boolean
  /** Sección del modal de ajustes de la app (se recuerda al cerrarlo). */
  appSettingsSection: AppSettingsSection
  /** Tema aplicado (con `system` ya resuelto). */
  resolvedTheme: ResolvedTheme
  /** Si no es null, el centro muestra esta terminal (tarea de bienvenida) encima de la rejilla. */
  centerProc: CenterProc | null

  /** Servidores de desarrollo de todos los proyectos. */
  servers: DevServerInfo[]
  /** Servidores cuya terminal ya se ha montado (siguen montadas para no perder salida). */
  openedServerIds: string[]

  /** Ruta del proyecto para el que está abierto el diálogo de nuevo agente. */
  newAgentFor: string | null
  /** Proyecto en el que se está lanzando un agente con un clic (evita lanzar dos con un doble clic). */
  quickLaunchingFor: string | null
  confirm: ConfirmRequest | null

  /** Preferencias del visor (sonido, volumen, tema, aviso de versiones). Hasta cargarlas, las de por defecto. */
  clientPrefs: ClientPrefs
  /** Ajustes del anfitrión (cómo nacen los agentes, idioma del dictado). Hasta cargarlos, los de por defecto. */
  hostSettings: HostSettings
  /** Agente que está grabando por voz (solo uno a la vez); null si ninguno. */
  recordingAgentId: string | null
  /** Epoch ms en que empezó a grabar. */
  recordingSince: number | null

  init(): Promise<void>
  isWindows(): boolean
  /** Cambio inmediato en la interfaz; se guarda en main con un pequeño retardo (el volumen va a saltos). */
  updateClientPrefs(patch: Partial<ClientPrefs>): void
  /** Igual, para los ajustes del anfitrión. */
  updateHostSettings(patch: Partial<HostSettings>): void
  setNotice(notice: string | null): void

  recheckClaude(): Promise<void>
  /** Estado de cuentas nuevo (de main): también recoge sus inicios de sesión. */
  setAccounts(accounts: AccountsState): void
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
  upsertSetupTask(info: SetupTaskInfo): void
  /** Cambios de cuentas: aplican el estado que devuelve main. Lanzan el error de main (en español). */
  setGlobalAccount(accountId: string): Promise<void>
  /** null: el space hereda la global. Solo afecta a los agentes nuevos. */
  setSpaceAccount(spaceId: string, accountId: string | null): Promise<void>
  /** null: el repo hereda la de su space o la global. Solo afecta a los agentes nuevos. */
  setRepoAccount(projectPath: string, accountId: string | null): Promise<void>
  renameAccount(accountId: string, name: string): Promise<void>
  /** Cierra su sesión y borra su carpeta (nunca la principal ni una con agentes: main lo impide). */
  removeAccount(accountId: string): Promise<void>
  logoutAccount(accountId: string): Promise<void>

  addSpace(): Promise<void>
  removeSpace(space: Space): Promise<void>
  setActiveSpace(spaceId: string): Promise<void>
  loadProjects(): Promise<void>
  /** Crea `<carpeta del space activo>/<nombre>` con `git init` y lo selecciona. Lanza el error para el formulario. */
  createProject(name: string): Promise<void>
  /** Diálogo de carpeta (en main); si no es repo, confirma `git init`. Los errores van a `notice`. */
  addExistingProject(): Promise<void>
  /** Confirma y lo quita del space activo (no borra nada del disco). */
  removeExternalProject(project: Project): Promise<void>
  /** Selecciona el proyecto y vuelve a su último agente visto (o al primero vivo). */
  selectProject(path: string): void

  upsertAgent(info: AgentInfo): void
  /** Muestra el agente (en su panel o en el que tiene el foco); cambia de proyecto y de space si hace falta. */
  activateAgent(agentId: string): void
  /** Si ya está en un panel, le da el foco; si no, lo pone en el panel con foco (o crea el primero). */
  showInFocused(item: Pane): void
  /** Abre un panel nuevo al lado del que tiene el foco (con 6 abiertos, sustituye a ese). */
  openBeside(item: Pane): void
  /** Paneles del proyecto seleccionado. Cerrar un panel no cierra lo que muestra. */
  closePane(index: number): void
  focusPane(index: number): void
  toggleMaximize(index: number): void
  launchAgent(request: LaunchRequest): Promise<AgentInfo>
  /** Lanza al momento un agente con los valores por defecto («Agente N»). Los errores van a `notice`. */
  quickLaunchAgent(projectPath: string): Promise<void>
  /** Cambia el título en Orquesta. Vacío o igual: no hace nada. Los errores van a `notice`. */
  renameAgent(agentId: string, title: string): Promise<void>
  /** Confirma y cierra si está vivo; si ya está cerrado, lo descarta. */
  closeOrDismissAgent(agentId: string): Promise<void>
  /** Cambia el color propio del agente (lo guarda main). */
  setAgentColor(agentId: string, color: AgentColor): Promise<void>

  showProc(proc: CenterProc): void
  backToAgent(): void

  upsertServer(info: DevServerInfo): void
  forgetServer(serverId: string): void
  /** Levanta; si el puerto está ocupado, pregunta y repite con `force`. */
  startServer(serverId: string): Promise<void>
  stopServer(serverId: string): Promise<void>
  restartServer(serverId: string): Promise<void>
  openServer(serverId: string): Promise<void>
  deleteServer(serverId: string): Promise<void>
  /** Lanza el error de main para que lo muestre el formulario. */
  saveServer(input: DevServerConfigInput): Promise<DevServerInfo>
  showServerLogs(serverId: string): void

  openNewAgent(projectPath: string): void
  closeNewAgent(): void
  setRightTab(tab: RightTab): void
  setCenterMode(mode: CenterMode): void

  loadHistory(): Promise<void>
  /** `claude --resume` y lo abre en su sitio de antes (o al lado). Los errores van a `notice`. */
  resumeAgent(agentId: string): Promise<void>
  /** Los reanuda uno a uno. */
  resumeAgents(agentIds: string[]): Promise<void>
  /** Abre el diálogo de eliminar (con la opción de borrar su worktree, si tiene). */
  requestDelete(agentId: string): void
  closeDelete(): void
  /** Archiva (si está en la sesión y cerrado, antes lo quita de ella). Devuelve si se pudo. */
  archiveAgent(agentId: string): Promise<boolean>
  /** Borra el worktree del agente (la rama se conserva). Los errores van a `notice`. Devuelve si se pudo. */
  removeWorktree(agentId: string, force: boolean): Promise<boolean>
  /**
   * Elimina el agente de Orquesta: si está vivo, lo cierra (sin otra confirmación) y espera a que se cierre;
   * luego archivar → borrar su worktree (si se pide) → olvidar el registro. La conversación sigue en
   * Claude Code. Los errores van a `notice`.
   */
  deleteAgent(agentId: string, worktree: { remove: boolean; force: boolean }): Promise<void>
  /** Abre los ajustes de la app en `section` (sin ella, en la última que se vio). */
  openAppSettings(section?: AppSettingsSection): void
  closeAppSettings(): void
  /** Cierra y reanuda cada agente (conserva la conversación). */
  restartAgents(agentIds: string[]): Promise<void>
  dismissLastSession(): void
  /** Paneles recuperados de la última vez (una vez, al arrancar). */
  applyRestoredPanes(paneLayouts: Record<string, PaneLayout>, paneMemory: Record<string, Pane[]>): void
  runShortcut(action: ShortcutAction): void
  askConfirm(options: ConfirmOptions): Promise<boolean>
  resolveConfirm(ok: boolean): void
  /** Micrófono de un agente vivo: empieza, para y envía, o cambia de agente. */
  toggleVoice(agentId: string): Promise<void>
  /** Vuelve a reposo sin tocar nada si pasaron 10 min o el agente que graba ya no está vivo. */
  settleVoice(): void
  /** Se escribió en la terminal de un agente: si es el que graba y se paró o canceló a mano, a reposo. */
  noteTerminalInput(agentId: string, data: string): void
  /** Marca como visto el terminado actual del agente (p. ej. al abrir su minimodal). */
  markAgentSeen(agentId: string): void
  /**
   * Responde a un agente sin abrir su terminal: teclea el texto en su PTY y pulsa Enter. false si no se
   * envió (texto vacío o el agente no está en marcha).
   */
  sendText(agentId: string, text: string): Promise<boolean>
}

function windowHasFocus(): boolean {
  return typeof document !== 'undefined' && document.hasFocus()
}

/**
 * Lo que mira `seenAfterChange`: el agente del panel con foco solo cuenta si las terminales están a la vista
 * (en la vista «Agentes» su terminal está oculta y su terminado sigue sin ver).
 */
function visibleFocus(state: Pick<OrquestaState, 'centerMode' | 'activeAgentId' | 'agents'>): {
  activeAgentId: string | null
  agents: AgentInfo[]
} {
  return { activeAgentId: state.centerMode === 'terminals' ? state.activeAgentId : null, agents: state.agents }
}

function applySpaces(state: SpacesState): Pick<OrquestaState, 'spaces' | 'activeSpaceId'> {
  return { spaces: state.spaces, activeSpaceId: state.activeSpaceId }
}

/** Agentes de un proyecto, en orden de apertura. */
export function agentsOfProject(agents: AgentInfo[], projectPath: string, windows: boolean): AgentInfo[] {
  return agents.filter((a) => samePath(a.record.projectPath, projectPath, windows))
}

/** Agente que se ve al entrar en un proyecto: el último visto, el primero vivo o el primero. */
function pickAgentFor(
  state: Pick<OrquestaState, 'agents' | 'lastAgentByProject'>,
  projectPath: string | null,
  windows: boolean
): string | null {
  if (!projectPath) return null
  const inProject = agentsOfProject(state.agents, projectPath, windows)
  const last = state.lastAgentByProject[projectPath]
  if (last && inProject.some((a) => a.record.id === last)) return last
  const firstLive = inProject.find((a) => isAlive(a.runtime.status)) ?? inProject[0]
  return firstLive?.record.id ?? null
}

/** Mezcla una lista con lo que ya llegó por eventos (gana lo llegado por eventos, que es más reciente). */
function mergeById<T>(list: T[], known: T[], idOf: (item: T) => string): T[] {
  const byId = new Map(known.map((item) => [idOf(item), item]))
  const merged = list.map((item) => byId.get(idOf(item)) ?? item)
  for (const item of known) {
    if (!merged.some((m) => idOf(m) === idOf(item))) merged.push(item)
  }
  return merged
}

function layoutKey(state: Pick<OrquestaState, 'appInfo'>, projectPath: string): string {
  return normalizePath(projectPath, detectWindows(state.appInfo?.platform))
}

/** Paneles de un proyecto (vacío si aún no tiene). */
export function layoutOf(
  state: Pick<OrquestaState, 'appInfo' | 'paneLayouts'>,
  projectPath: string | null
): PaneLayout {
  if (!projectPath) return EMPTY_LAYOUT
  return state.paneLayouts[layoutKey(state, projectPath)] ?? EMPTY_LAYOUT
}

/** Paneles del proyecto seleccionado. */
export function selectedLayout(state: OrquestaState): PaneLayout {
  return layoutOf(state, state.selectedProjectPath)
}

/** Proyecto al que pertenece lo que muestra un panel; null si ya no existe. */
function projectOfPane(state: Pick<OrquestaState, 'agents' | 'servers'>, item: Pane): string | null {
  if (item.kind === 'agent') return state.agents.find((a) => a.record.id === item.id)?.record.projectPath ?? null
  return state.servers.find((s) => s.config.id === item.id)?.config.projectPath ?? null
}

type Patch = Partial<OrquestaState>

/**
 * Mantiene los paneles coherentes tras cualquier cambio: quita los de agentes o servidores que ya no
 * existen, muestra uno si el proyecto seleccionado tiene agentes y ningún panel, y deriva
 * `activeAgentId` y `lastAgentByProject`. Devuelve solo lo que cambia.
 */
function syncPanes(state: OrquestaState): Patch {
  const windows = detectWindows(state.appInfo?.platform)
  const patch: Patch = {}
  const agentIds = new Set(state.agents.map((a) => a.record.id))
  const serverIds = new Set(state.servers.map((s) => s.config.id))
  const exists = (pane: Pane): boolean => (pane.kind === 'agent' ? agentIds : serverIds).has(pane.id)

  let layouts = state.paneLayouts
  for (const [key, layout] of Object.entries(layouts)) {
    const pruned = panes.prunePanes(layout, exists)
    if (pruned !== layout) layouts = { ...layouts, [key]: pruned }
  }

  const selected = state.selectedProjectPath
  let layout = EMPTY_LAYOUT
  if (selected) {
    const key = normalizePath(selected, windows)
    layout = layouts[key] ?? EMPTY_LAYOUT
    if (layout.panes.length === 0) {
      const pick = pickAgentFor(state, selected, windows)
      if (pick) {
        layout = panes.showInFocused(EMPTY_LAYOUT, { kind: 'agent', id: pick })
        layouts = { ...layouts, [key]: layout }
      }
    }
  }
  if (layouts !== state.paneLayouts) patch.paneLayouts = layouts

  // Paneles reservados: agentes dormidos que no están en la sesión. El resto se olvida.
  const dormant = dormantIds(state.history)
  const reservable = (pane: Pane): boolean =>
    pane.kind === 'agent' && !agentIds.has(pane.id) && (!state.historyLoaded || dormant.has(pane.id))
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
  if (active !== state.activeAgentId) patch.activeAgentId = active
  if (active) {
    const agent = state.agents.find((a) => a.record.id === active)
    if (agent && state.lastAgentByProject[agent.record.projectPath] !== active) {
      patch.lastAgentByProject = { ...state.lastAgentByProject, [agent.record.projectPath]: active }
    }
  }
  return patch
}

/** Si los ajustes de ese proyecto están abiertos en el centro, vuelve a las terminales. */
function closeSettingsOf(projectPath: string): void {
  const settings = useSettingsStore.getState()
  if (settings.openFor !== null && samePath(settings.openFor, projectPath, useStore.getState().isWindows())) settings.close()
}

/**
 * Al eliminar un agente vivo, cuánto se espera a que se cierre. Main tarda como mucho ~5 s (salida limpia,
 * kill y gracia); con margen.
 */
const DELETE_CLOSE_TIMEOUT_MS = 10_000

/** Registro de un agente, en la sesión o en el historial. */
function findRecord(state: Pick<OrquestaState, 'agents' | 'history'>, agentId: string): AgentRecord | null {
  return (
    state.agents.find((a) => a.record.id === agentId)?.record ?? state.history.find((r) => r.id === agentId) ?? null
  )
}

/** Agente de la tarjeta (o panel) que tiene el foco del teclado (`data-agent-id`), si lo hay. */
function keyboardFocusedAgentId(): string | null {
  if (typeof document === 'undefined') return null
  const el = document.activeElement?.closest<HTMLElement>('[data-agent-id]')
  return el?.dataset.agentId ?? null
}

/** Interfaz guardada de la última vez; null si no hay o no es válida. */
function readSavedUi(): SavedUi | null {
  try {
    return parseSavedUi(globalThis.localStorage?.getItem(UI_STORAGE_KEY) ?? null)
  } catch {
    return null
  }
}

const savedUi = readSavedUi()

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

  /** Aplica una operación de paneles al proyecto de `item` y lo selecciona. */
  const updateItemLayout = (item: Pane, op: (layout: PaneLayout, item: Pane) => PaneLayout): void => {
    set((state) => {
      const projectPath = projectOfPane(state, item)
      if (!projectPath) return {}
      const windows = detectWindows(state.appInfo?.platform)
      const selectedProjectPath =
        state.selectedProjectPath && samePath(state.selectedProjectPath, projectPath, windows)
          ? state.selectedProjectPath
          : projectPath
      return {
        selectedProjectPath,
        centerProc: null,
        centerMode: 'terminals',
        paneLayouts: {
          ...state.paneLayouts,
          [layoutKey(state, projectPath)]: op(layoutOf(state, projectPath), item)
        }
      }
    })
  }

  /** Aplica una operación de paneles al proyecto seleccionado. */
  const updateSelectedLayout = (op: (layout: PaneLayout) => PaneLayout): void => {
    set((state) => {
      const path = state.selectedProjectPath
      if (!path) return {}
      const layout = layoutOf(state, path)
      const next = op(layout)
      return next === layout ? {} : { paneLayouts: { ...state.paneLayouts, [layoutKey(state, path)]: next } }
    })
  }

  /**
   * Quita de la sesión un agente cerrado y recarga el historial en el mismo cambio: pasa a dormido y su
   * panel queda reservado.
   */
  const dismissFromSession = async (agentId: string): Promise<void> => {
    const api = getApi()
    await api.agents.dismiss(agentId)
    const history = await api.agents.history().catch(() => null)
    set((state) => ({
      ...(history ? { history, historyLoaded: true } : {}),
      agents: state.agents.filter((a) => a.record.id !== agentId),
      lastAgentByProject: Object.fromEntries(
        Object.entries(state.lastAgentByProject).filter(([, id]) => id !== agentId)
      )
    }))
  }

  /**
   * Un agente reanudado entra en la sesión y vuelve a su sitio de antes en los paneles de su proyecto
   * (o al lado). Todo en un mismo cambio: si no, `syncPanes` olvidaría su sitio reservado.
   */
  const placeResumed = (info: AgentInfo): void => {
    const { projectPath } = info.record
    closeSettingsOf(projectPath)
    set((state) => {
      const key = layoutKey(state, projectPath)
      const windows = detectWindows(state.appInfo?.platform)
      const selectedProjectPath =
        state.selectedProjectPath && samePath(state.selectedProjectPath, projectPath, windows)
          ? state.selectedProjectPath
          : projectPath
      const item: Pane = { kind: 'agent', id: info.record.id }
      return {
        projectUsedAt: markUsed(state.projectUsedAt, projectPath, windows, Date.now()),
        history: state.history.filter((r) => r.id !== info.record.id),
        agents: [...state.agents.filter((a) => a.record.id !== info.record.id), info],
        selectedProjectPath,
        centerProc: null,
        centerMode: 'terminals',
        paneLayouts: {
          ...state.paneLayouts,
          [key]: restorePosition(layoutOf(state, projectPath), state.paneMemory[key] ?? [], item)
        }
      }
    })
    const state = get()
    const space = spaceOfProject(state.spaces, projectPath, state.isWindows())
    if (space && space.id !== state.activeSpaceId) void state.setActiveSpace(space.id)
  }

  /** Monta la terminal del servidor (sigue montada aunque se cierre su panel, para no perder salida). */
  const markServerOpened = (serverId: string): void => {
    set((state) =>
      state.openedServerIds.includes(serverId) ? {} : { openedServerIds: [...state.openedServerIds, serverId] }
    )
  }

  return {
    appInfo: null,
    initialized: false,
    notice: null,
    accounts: null,
    setupTasks: {},
    spaces: [],
    activeSpaceId: null,
    projects: [],
    projectsLoading: false,
    projectsError: null,
    selectedProjectPath: null,
    projectUsedAt: savedUi?.projectUsedAt ?? {},
    agents: [],
    activeAgentId: null,
    seenDone: {},
    lastAgentByProject: {},
    paneLayouts: {},
    paneMemory: {},
    terminalEpoch: {},
    rightTab: savedUi?.rightTab ?? 'agents',
    centerMode: savedUi?.centerMode ?? 'terminals',
    history: [],
    historyLoaded: false,
    lastSessionDismissed: false,
    resuming: [],
    deleteFor: null,
    appSettingsOpen: false,
    appSettingsSection: 'general',
    resolvedTheme: 'dark',
    centerProc: null,
    servers: [],
    openedServerIds: [],
    newAgentFor: null,
    quickLaunchingFor: null,
    confirm: null,
    clientPrefs: DEFAULT_CLIENT_PREFS,
    hostSettings: DEFAULT_HOST_SETTINGS,
    recordingAgentId: null,
    recordingSince: null,

    async init() {
      try {
        const api = getApi()
        const [clientInfo, hostInfo, spaces, agents] = await Promise.all([
          api.app.info(),
          api.host.info(),
          api.spaces.list(),
          api.agents.list()
        ])
        const appInfo = appInfoOf(clientInfo, hostInfo)
        const merged = mergeById(agents, get().agents, (a) => a.record.id)
        const windows = detectWindows(appInfo.platform)
        const activeSpace = spaces.spaces.find((s) => s.id === spaces.activeSpaceId)
        // Se empieza en un agente vivo del space activo, si lo hay.
        const candidate = activeSpace
          ? merged.find(
              (a) => isAlive(a.runtime.status) && belongsToSpace(a.record.projectPath, activeSpace, windows)
            )
          : undefined
        set({
          appInfo,
          ...applySpaces(spaces),
          agents: merged,
          selectedProjectPath:
            get().selectedProjectPath ?? savedUi?.selectedProjectPath ?? candidate?.record.projectPath ?? null,
          initialized: true
        })
        await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err), initialized: true })
      }
      // Aparte: un fallo aquí no impide abrir los agentes. Los paneles guardados se recuperan cuando ya
      // se conocen los agentes, los servidores y los dormidos.
      await Promise.all([
        loadPreferences(),
        loadAccounts(),
        Promise.all([loadServers(), get().loadHistory()]).then(restoreUi)
      ])
    },

    isWindows() {
      return detectWindows(get().appInfo?.platform)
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
        const hostInfo = await getApi().claude.recheck()
        set((state) => ({ appInfo: { ...hostInfo, appVersion: state.appInfo?.appVersion ?? hostInfo.appVersion } }))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
      await get().refreshAccounts()
    },

    setAccounts(accounts) {
      set((state) => {
        let tasks = dropOrphanLogins(state.setupTasks, new Set(accounts.accounts.map((a) => a.id)))
        for (const account of accounts.accounts) if (account.login) tasks = upsertTask(tasks, account.login)
        return { accounts, setupTasks: tasks }
      })
    },

    async refreshAccounts() {
      try {
        get().setAccounts(await getApi().accounts.refresh())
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
        const info = await getApi().setup.run(task, cols, rows)
        get().upsertSetupTask(info)
        if (showInCenter) set({ centerProc: { kind: 'setup', id: info.id }, centerMode: 'terminals' })
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async loginAccount(accountId, showInCenter) {
      try {
        const { cols, rows } = procSize()
        const info = await getApi().accounts.login(accountId, cols, rows)
        get().upsertSetupTask(info)
        if (showInCenter) set({ centerProc: { kind: 'setup', id: info.id }, centerMode: 'terminals' })
        return info
      } catch (err) {
        set({ notice: errorMessage(err) })
        return null
      }
    },

    upsertSetupTask(info) {
      set((state) => {
        const tasks = upsertTask(state.setupTasks, info)
        return tasks === state.setupTasks ? {} : { setupTasks: tasks }
      })
    },

    async setGlobalAccount(accountId) {
      get().setAccounts(await getApi().accounts.setDefault(accountId))
    },

    async setSpaceAccount(spaceId, accountId) {
      get().setAccounts(await getApi().accounts.setSpace(spaceId, accountId))
    },

    async setRepoAccount(projectPath, accountId) {
      get().setAccounts(await getApi().accounts.setRepo(projectPath, accountId))
    },

    async renameAccount(accountId, name) {
      get().setAccounts(await getApi().accounts.rename(accountId, name.trim()))
    },

    async removeAccount(accountId) {
      get().setAccounts(await getApi().accounts.remove(accountId))
    },

    async logoutAccount(accountId) {
      get().setAccounts(await getApi().accounts.logout(accountId))
    },

    async addSpace() {
      try {
        const api = getApi()
        const space = await api.spaces.add()
        if (!space) return
        const state = await api.spaces.setActive(space.id)
        set(applySpaces(state))
        await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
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
        const prevActive = get().activeSpaceId
        const state = await getApi().spaces.remove(space.id)
        set(applySpaces(state))
        if (state.activeSpaceId !== prevActive) await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async setActiveSpace(spaceId) {
      if (spaceId === get().activeSpaceId) return
      try {
        const state = await getApi().spaces.setActive(spaceId)
        set(applySpaces(state))
        await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async loadProjects() {
      const spaceId = get().activeSpaceId
      if (!spaceId) {
        set({ projects: [], projectsLoading: false, projectsError: null })
        return
      }
      set({ projectsLoading: true, projectsError: null })
      try {
        const projects = await getApi().spaces.scan(spaceId)
        // Si mientras tanto cambió el space activo, esta respuesta ya no vale.
        if (get().activeSpaceId !== spaceId) return
        const windows = get().isWindows()
        const space = get().spaces.find((s) => s.id === spaceId)
        const selected = get().selectedProjectPath
        // La selección se conserva si es de este space (p. ej. al activar un agente de otro space).
        const keep = selected !== null && space !== undefined && belongsToSpace(selected, space, windows)
        set({ projects, projectsLoading: false })
        // Si se conserva, sus paneles siguen como estaban (`syncPanes` muestra un agente si no hay ninguno).
        if (keep) return
        // Si no, el proyecto en el que estabas trabajando (no el primero de la lista).
        const state = get()
        const target = projectToOpen(projects, state.projectUsedAt, state.agents, windows, state.seenDone)
        if (target) {
          get().selectProject(target.path)
        } else {
          set({ selectedProjectPath: null })
        }
      } catch (err) {
        if (get().activeSpaceId !== spaceId) return
        set({ projects: [], projectsLoading: false, projectsError: errorMessage(err) })
      }
    },

    async createProject(name) {
      const spaceId = get().activeSpaceId
      if (!spaceId) throw new Error('No hay ningún space activo.')
      const project = await getApi().projects.create(spaceId, name)
      await get().loadProjects()
      get().selectProject(project.path)
    },

    async addExistingProject() {
      const spaceId = get().activeSpaceId
      if (!spaceId) return
      try {
        const api = getApi()
        const result = await api.projects.addExisting(spaceId)
        if (result.kind === 'canceled') return
        let project = result.kind === 'added' ? result.project : null
        if (result.kind === 'needs-init') {
          const nested = result.parentRepo ? ` Está dentro del repo ${result.parentRepo}: quedará como un repo aparte.` : ''
          const ok = await get().askConfirm({
            title: 'Inicializar git',
            message: `«${result.name}» (${result.path}) no es un repo git. ¿Ejecutar git init en ella y añadirla al space?${nested}`,
            confirmLabel: 'Inicializar y añadir'
          })
          if (!ok) return
          project = await api.projects.initPending(result.token)
        }
        if (!project) return
        // Los externos van en `extraProjects` del space: se recargan los spaces y luego los proyectos.
        set(applySpaces(await api.spaces.list()))
        if (get().activeSpaceId === spaceId) {
          await get().loadProjects()
          get().selectProject(project.path)
        }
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
        const api = getApi()
        await api.projects.removeExternal(project.spaceId, project.path)
        set(applySpaces(await api.spaces.list()))
        if (get().selectedProjectPath === project.path) set({ selectedProjectPath: null })
        await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    selectProject(path) {
      // Los paneles del proyecto se conservan; si no tiene ninguno, `syncPanes` muestra un agente.
      set({ selectedProjectPath: path, centerProc: null })
    },

    upsertAgent(info) {
      set((state) => {
        const index = state.agents.findIndex((a) => a.record.id === info.record.id)
        if (index !== -1) {
          const agents = state.agents.slice()
          const before = agents[index].runtime.activity
          agents[index] = info
          // Se puso a trabajar (le escribiste, dictaste o aprobaste un permiso): cuenta como uso.
          if (before !== 'working' && info.runtime.activity === 'working') {
            const windows = detectWindows(state.appInfo?.platform)
            const projectUsedAt = markUsed(state.projectUsedAt, info.record.projectPath, windows, Date.now())
            return { agents, projectUsedAt }
          }
          return { agents }
        }
        // Si es del proyecto que se ve y este no tiene paneles, `syncPanes` lo muestra.
        return { agents: [...state.agents, info] }
      })
    },

    activateAgent(agentId) {
      const state = get()
      const agent = state.agents.find((a) => a.record.id === agentId)
      if (!agent) return
      const { projectPath } = agent.record
      closeSettingsOf(projectPath)
      updateItemLayout({ kind: 'agent', id: agentId }, panes.showInFocused)
      const space = spaceOfProject(state.spaces, projectPath, state.isWindows())
      if (space && space.id !== state.activeSpaceId) void get().setActiveSpace(space.id)
    },

    showInFocused(item) {
      if (item.kind === 'server') get().showServerLogs(item.id)
      else get().activateAgent(item.id)
    },

    openBeside(item) {
      if (item.kind === 'server') markServerOpened(item.id)
      const selected = get().selectedProjectPath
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

    async launchAgent(request) {
      const info = await getApi().agents.launch(request)
      get().upsertAgent(info)
      set((state) => ({
        projectUsedAt: markUsed(
          state.projectUsedAt,
          info.record.projectPath,
          detectWindows(state.appInfo?.platform),
          Date.now()
        )
      }))
      // Para trabajar con varios a la vez: el agente nuevo se abre al lado (con 6 paneles, en el del foco).
      closeSettingsOf(info.record.projectPath)
      updateItemLayout({ kind: 'agent', id: info.record.id }, panes.openBeside)
      return info
    },

    async quickLaunchAgent(projectPath) {
      if (get().quickLaunchingFor !== null) return
      set({ quickLaunchingFor: projectPath })
      if (projectPath !== get().selectedProjectPath) get().selectProject(projectPath)
      try {
        const inspection = await getApi().projects.inspect(projectPath)
        const state = get()
        const records = agentsOfProject(state.agents, projectPath, state.isWindows()).map((a) => a.record)
        // Colores de los agentes vivos de otros proyectos: el nuevo evita también esos.
        const usedElsewhere = state.agents
          .filter((a) => isAlive(a.runtime.status) && !records.some((r) => r.id === a.record.id))
          .map((a) => agentColor(a.record))
        const defaults = agentDefaults(inspection, records, state.hostSettings.agentDefaults, usedElsewhere)
        const size = getLastTerminalSize()
        await get().launchAgent({
          ...launchRequest(projectPath, defaults),
          ...(size ? { cols: size.cols, rows: size.rows } : {})
        })
      } catch (err) {
        set({ notice: errorMessage(err) })
      } finally {
        set({ quickLaunchingFor: null })
      }
    },

    async renameAgent(agentId, title) {
      const agent = get().agents.find((a) => a.record.id === agentId)
      if (!agent) return
      const next = renamedTitle(title, agent.record.title)
      if (next === null) return
      try {
        get().upsertAgent(await getApi().agents.rename(agentId, next))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async setAgentColor(agentId, color) {
      try {
        get().upsertAgent(await getApi().agents.setColor(agentId, color))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async closeOrDismissAgent(agentId) {
      const agent = get().agents.find((a) => a.record.id === agentId)
      if (!agent) return
      const api = getApi()

      if (agent.runtime.status === 'closing') return

      if (agent.runtime.status === 'running') {
        const ok = await get().askConfirm({
          title: 'Cerrar agente',
          message: `Se cerrará "${agent.record.title}" (${baseName(agent.record.projectPath)}). Primero se intenta una salida limpia; si no responde, se termina el proceso. Si usa worktree, se conserva.`,
          confirmLabel: 'Cerrar agente',
          danger: true
        })
        if (!ok) return
        try {
          get().upsertAgent(await api.agents.close(agentId))
        } catch (err) {
          set({ notice: errorMessage(err) })
        }
        return
      }

      try {
        await dismissFromSession(agentId)
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    showProc(proc) {
      set({ centerProc: proc, centerMode: 'terminals' })
    },

    backToAgent() {
      set({ centerProc: null })
    },

    upsertServer(info) {
      set((state) => {
        const id = info.config.id
        const index = state.servers.findIndex((s) => s.config.id === id)
        const servers = index === -1 ? [...state.servers, info] : state.servers.slice()
        if (index !== -1) servers[index] = info
        const opened =
          isServerActive(info.runtime.status) && !state.openedServerIds.includes(id)
            ? [...state.openedServerIds, id]
            : state.openedServerIds
        return { servers, openedServerIds: opened }
      })
    },

    forgetServer(serverId) {
      // Sus paneles desaparecen con él (`syncPanes`).
      set((state) => ({
        servers: state.servers.filter((s) => s.config.id !== serverId),
        openedServerIds: state.openedServerIds.filter((id) => id !== serverId)
      }))
    },

    async startServer(serverId) {
      const api = getApi()
      try {
        const { cols, rows } = procSize()
        let result = await api.servers.start(serverId, false, cols, rows)
        if (!result.started) {
          const ok = await get().askConfirm({
            title: 'Puerto en uso',
            message: `El puerto ${result.port} ya está en uso. ¿Levantar igualmente?`,
            confirmLabel: 'Levantar igualmente'
          })
          if (!ok) return
          result = await api.servers.start(serverId, true, cols, rows)
        }
        if (result.started) get().upsertServer(result.info)
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async stopServer(serverId) {
      try {
        get().upsertServer(await getApi().servers.stop(serverId))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async restartServer(serverId) {
      try {
        const { cols, rows } = procSize()
        get().upsertServer(await getApi().servers.restart(serverId, cols, rows))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async openServer(serverId) {
      try {
        // El anfitrión dice qué abrir y lo abre el visor.
        const { url } = await getApi().servers.openTarget(serverId)
        await getApi().shell.openExternal(url)
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async deleteServer(serverId) {
      const server = get().servers.find((s) => s.config.id === serverId)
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
        await getApi().servers.remove(serverId)
        get().forgetServer(serverId)
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    async saveServer(input) {
      const info = await getApi().servers.save(input)
      get().upsertServer(info)
      return info
    },

    showServerLogs(serverId) {
      markServerOpened(serverId)
      const selected = get().selectedProjectPath
      if (selected) closeSettingsOf(selected)
      updateItemLayout({ kind: 'server', id: serverId }, panes.showInFocused)
    },

    openNewAgent(projectPath) {
      set({ newAgentFor: projectPath })
      if (projectPath !== get().selectedProjectPath) get().selectProject(projectPath)
    },

    closeNewAgent() {
      set({ newAgentFor: null })
    },

    setRightTab(tab) {
      set({ rightTab: tab })
    },

    setCenterMode(mode) {
      if (get().centerMode !== mode) set({ centerMode: mode })
    },

    async loadHistory() {
      try {
        set({ historyLoaded: true, history: await getApi().agents.history() })
      } catch (err) {
        set({ notice: `No se pudo cargar el historial de agentes: ${errorMessage(err)}` })
      }
    },

    async resumeAgent(agentId) {
      if (get().resuming.includes(agentId)) return
      set((state) => ({ resuming: [...state.resuming, agentId] }))
      try {
        const { cols, rows } = procSize()
        const info = await getApi().agents.resume(agentId, cols, rows)
        placeResumed(info)
        await get().loadHistory()
      } catch (err) {
        set({ notice: errorMessage(err) })
      } finally {
        set((state) => ({ resuming: state.resuming.filter((id) => id !== agentId) }))
      }
    },

    async resumeAgents(agentIds) {
      for (const id of agentIds) await get().resumeAgent(id)
    },

    requestDelete(agentId) {
      if (findRecord(get(), agentId)) set({ deleteFor: agentId })
    },

    closeDelete() {
      set({ deleteFor: null })
    },

    async archiveAgent(agentId) {
      const api = getApi()
      try {
        const inSession = get().agents.find((a) => a.record.id === agentId)
        if (inSession) {
          if (isAlive(inSession.runtime.status)) return false
          await dismissFromSession(agentId)
        }
        set({ historyLoaded: true, history: await api.agents.archive(agentId) })
        return true
      } catch (err) {
        set({ notice: errorMessage(err) })
        return false
      }
    },

    async removeWorktree(agentId, force) {
      try {
        await getApi().agents.removeWorktree(agentId, force)
        return true
      } catch (err) {
        set({ notice: `El agente se eliminó, pero no se pudo borrar su worktree: ${errorMessage(err)}` })
        return false
      }
    },

    async deleteAgent(agentId, worktree) {
      // Vivo: se cierra primero (el diálogo ya fue la confirmación) y se espera a que deje de estarlo.
      const live = get().agents.find((a) => a.record.id === agentId)
      if (live && isAlive(live.runtime.status)) {
        const { title } = live.record
        try {
          if (live.runtime.status === 'running') get().upsertAgent(await getApi().agents.close(agentId))
        } catch (err) {
          set({ notice: `No se pudo cerrar "${title}": ${errorMessage(err)}` })
          return
        }
        const stillAlive = (state: OrquestaState): boolean => {
          const agent = state.agents.find((a) => a.record.id === agentId)
          return agent !== undefined && isAlive(agent.runtime.status)
        }
        if (!(await waitForState(useStore, (state) => !stillAlive(state), DELETE_CLOSE_TIMEOUT_MS))) {
          set({ notice: `"${title}" no se cerró a tiempo y no se ha eliminado. Ciérralo y vuelve a intentarlo.` })
          return
        }
      }
      if (!(await get().archiveAgent(agentId))) return
      // El worktree antes de olvidar: main lo busca por el registro del agente.
      if (worktree.remove) await get().removeWorktree(agentId, worktree.force)
      try {
        set({ historyLoaded: true, history: await getApi().agents.forget(agentId) })
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    openAppSettings(section) {
      set((state) => ({ appSettingsOpen: true, appSettingsSection: section ?? state.appSettingsSection }))
    },

    closeAppSettings() {
      set({ appSettingsOpen: false })
    },

    async restartAgents(agentIds) {
      const api = getApi()
      for (const id of agentIds) {
        try {
          const { cols, rows } = procSize()
          const info = await api.agents.restart(id, cols, rows)
          // Terminal nueva para la salida nueva (la anterior pudo quedar congelada al cerrarse).
          set((state) => ({ terminalEpoch: { ...state.terminalEpoch, [id]: (state.terminalEpoch[id] ?? 0) + 1 } }))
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
      const project = state.selectedProjectPath
      switch (action.type) {
        case 'new-agent':
          if (project) void state.quickLaunchAgent(project)
          return
        case 'agent-n': {
          if (!project) return
          const live = agentsOfProject(state.agents, project, state.isWindows()).filter((a) =>
            isAlive(a.runtime.status)
          )
          const agent = live[action.index]
          if (agent) state.showInFocused({ kind: 'agent', id: agent.record.id })
          return
        }
        case 'project-settings':
          if (project) useSettingsStore.getState().open(project)
          return
        case 'close-agent': {
          // En la vista «Agentes», el de la tarjeta (o el minimodal) con el foco; pide confirmación con su nombre.
          const id = state.centerMode === 'agents' ? keyboardFocusedAgentId() : state.activeAgentId
          if (id) void state.closeOrDismissAgent(id)
          return
        }
        case 'open-beside': {
          const id = keyboardFocusedAgentId() ?? state.activeAgentId
          if (!id) return
          const shown = selectedLayout(state).panes.some((p) => samePane(p, { kind: 'agent', id }))
          if (!shown) state.openBeside({ kind: 'agent', id })
          return
        }
        case 'next-pending': {
          if (state.centerMode === 'agents') {
            // Sin salir de la vista: abre el minimodal del siguiente pendiente (tras el abierto, si lo hay).
            const view = useAgentsViewStore.getState()
            const id = nextPendingAgent(state.agents, state.seenDone, view.openId)
            if (id) view.open(id)
            return
          }
          const id = nextPendingAgent(state.agents, state.seenDone, state.activeAgentId)
          if (id) state.activateAgent(id)
          return
        }
        case 'toggle-center':
          state.setCenterMode(state.centerMode === 'agents' ? 'terminals' : 'agents')
          return
      }
    },

    askConfirm(options) {
      // Si había otra confirmación pendiente, se da por cancelada.
      get().confirm?.resolve(false)
      return new Promise<boolean>((resolve) => {
        set({ confirm: { ...options, resolve } })
      })
    },

    resolveConfirm(ok) {
      const pending = get().confirm
      if (!pending) return
      set({ confirm: null })
      pending.resolve(ok)
    },

    async toggleVoice(agentId) {
      const state = get()
      const agent = state.agents.find((a) => a.record.id === agentId)
      if (agent?.runtime.status !== 'running') return
      const { next, steps } = toggleVoice(voiceOf(state), agentId, Date.now())
      set(next)
      scheduleVoiceReset(next)
      try {
        for (const step of steps) {
          if (step.kind === 'wait') await new Promise((resolve) => setTimeout(resolve, step.ms))
          // Un toque de Space con el cuadro vacío empieza o para el dictado (modo `tap`).
          else getApi().agents.write(step.agentId, ' ')
        }
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    settleVoice() {
      const state = get()
      const current = voiceOf(state)
      const alive = new Set(state.agents.filter((a) => a.runtime.status === 'running').map((a) => a.record.id))
      const next = settleVoice(current, alive, Date.now())
      if (next !== current) set(next)
    },

    noteTerminalInput(agentId, data) {
      // Escribir en su terminal es mirarlo: su terminado cuenta como visto.
      const state = get()
      const seenDone = markSeen(state.seenDone, state.agents.find((a) => a.record.id === agentId))
      if (seenDone !== state.seenDone) set({ seenDone })
      if (state.recordingAgentId !== agentId || !stopsVoice(data)) return
      set(VOICE_IDLE)
      scheduleVoiceReset(VOICE_IDLE)
    },

    markAgentSeen(agentId) {
      const state = get()
      const seenDone = markSeen(state.seenDone, state.agents.find((a) => a.record.id === agentId))
      if (seenDone !== state.seenDone) set({ seenDone })
    },

    async sendText(agentId, text) {
      const running = (): boolean =>
        get().agents.find((a) => a.record.id === agentId)?.runtime.status === 'running'
      const input = replyInput(text)
      if (input === null || !running()) return false
      // El mismo camino que la terminal: cuenta como escribirle (visto, y para el dictado si graba).
      const source = terminalSource('agent', agentId)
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

/**
 * El dictado se da por terminado si el agente que graba deja de estar vivo o desaparece, si se para o
 * cancela a mano desde su terminal o si empieza un turno nuevo (el prompt ya se envió).
 */
export function connectVoice(): () => void {
  setAgentInputListener((agentId, data) => useStore.getState().noteTerminalInput(agentId, data))
  const unsubscribe = useStore.subscribe((state, prev) => {
    const id = state.recordingAgentId
    if (state.agents === prev.agents || id === null) return
    const before = prev.agents.find((a) => a.record.id === id)?.runtime.activity
    const now = state.agents.find((a) => a.record.id === id)?.runtime.activity
    if (startedNewTurn(before, now)) {
      useStore.setState(VOICE_IDLE)
      scheduleVoiceReset(VOICE_IDLE)
      return
    }
    state.settleVoice()
  })
  return () => {
    setAgentInputListener(null)
    unsubscribe()
  }
}

/** Suscribe el store a las actualizaciones de agentes de main. Devuelve la baja. */
export function connectAgentUpdates(): () => void {
  return getApi().agents.onUpdate((info) => useStore.getState().upsertAgent(info))
}

export function connectServerUpdates(): () => void {
  const api = getApi()
  const offUpdate = api.servers.onUpdate((info) => useStore.getState().upsertServer(info))
  const offRemoved = api.servers.onRemoved((id) => useStore.getState().forgetServer(id))
  return () => {
    offUpdate()
    offRemoved()
  }
}

/**
 * Tareas de bienvenida: al terminar la instalación, se vuelve a buscar `claude`. Al terminar un inicio de
 * sesión no hace falta nada: main vuelve a comprobar esa cuenta y manda las cuentas (`connectAccounts`).
 */
export function connectSetupUpdates(): () => void {
  return getApi().setup.onUpdate((info) => {
    const store = useStore.getState()
    const prev = store.setupTasks[setupTaskKey(info)]
    store.upsertSetupTask(info)
    const justExited = info.status === 'exited' && !(prev?.id === info.id && prev.status === 'exited')
    if (justExited && info.task === 'install-claude') void store.recheckClaude()
  })
}

/** Cuentas: cada cambio de main (sesión, límites, agentes, cuenta global o fijadas). */
export function connectAccounts(): () => void {
  return getApi().accounts.onChanged((accounts) => useStore.getState().setAccounts(accounts))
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
  load: () => getApi().hostSettings.get(),
  save: (patch) => getApi().hostSettings.set(patch),
  apply: (hostSettings) => useStore.setState({ hostSettings })
})

/** Ajustes: van aparte para que un fallo aquí no impida abrir los agentes. */
async function loadPreferences(): Promise<void> {
  await Promise.all([clientPrefsSync.load(), hostSettingsSync.load()])
}

/** Cuentas (con sus límites). Si ya llegó un cambio por `onChanged`, ese es más reciente. */
async function loadAccounts(): Promise<void> {
  try {
    const accounts = await getApi().accounts.list()
    if (useStore.getState().accounts === null) useStore.getState().setAccounts(accounts)
  } catch (err) {
    useStore.getState().setNotice(`No se pudieron cargar las cuentas: ${errorMessage(err)}`)
  }
}

async function loadServers(): Promise<void> {
  try {
    const list = await getApi().servers.list()
    const { servers, openedServerIds } = useStore.getState()
    const merged = mergeById(list, servers, (s) => s.config.id)
    const active = merged.filter((s) => isServerActive(s.runtime.status)).map((s) => s.config.id)
    useStore.setState({
      servers: merged,
      openedServerIds: [...new Set([...openedServerIds, ...active])]
    })
  } catch (err) {
    useStore.getState().setNotice(`No se pudieron cargar los servidores: ${errorMessage(err)}`)
  }
}

/** Avisos de main: suenan si el sonido está activado. */
export function connectAlerts(): () => void {
  return getApi().agents.onAlert((alert) => {
    const { clientPrefs } = useStore.getState()
    if (clientPrefs.soundEnabled) playSound(alert.kind, clientPrefs.volume)
  })
}

/** Clic en una notificación del sistema: muestra ese agente (cambia de proyecto y de space si hace falta). */
export function connectFocusRequests(): () => void {
  return getApi().agents.onFocusRequest((agentId) => useStore.getState().activateAgent(agentId))
}

/** Insignia: número de agentes vivos que te necesitan. Solo se envía cuando cambia. */
export function connectBadge(): () => void {
  let last: number | null = null
  const update = (state: OrquestaState): void => {
    if (!state.initialized) return
    const count = needsYouCount(state.agents)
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
  const agentIds = new Set(state.agents.map((a) => a.record.id))
  const serverIds = new Set(state.servers.map((s) => s.config.id))
  const exists = (pane: Pane): boolean => (pane.kind === 'agent' ? agentIds : serverIds).has(pane.id)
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
      selectedProjectPath: state.selectedProjectPath,
      rightTab: state.rightTab,
      centerMode: state.centerMode,
      layouts: savedLayouts(state),
      projectUsedAt: trimUsedAt(state.projectUsedAt)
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
      state.selectedProjectPath === prev.selectedProjectPath &&
      state.rightTab === prev.rightTab &&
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
