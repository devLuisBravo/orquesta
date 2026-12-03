import { create } from 'zustand'
import {
  DEFAULT_APP_SETTINGS,
  type AgentColor,
  type AgentInfo,
  type AppInfo,
  type AppSettings,
  type ClaudeAuthStatus,
  type DevServerConfigInput,
  type DevServerInfo,
  type LaunchRequest,
  type Project,
  type RateLimits,
  type SetupTask,
  type SetupTaskInfo,
  type Space,
  type SpacesState
} from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { baseName, isAlive } from '@renderer/lib/format'
import { needsInputCount } from '@renderer/lib/agentState'
import { drawBadge } from '@renderer/lib/badge'
import { playSound } from '@renderer/lib/sounds'
import { containerOf, detectWindows, isPathInside, normalizePath, samePath } from '@renderer/lib/paths'
import { isServerActive } from '@renderer/lib/servers'
import { getLastTerminalSize } from '@renderer/lib/terminalBus'
import * as panes from '@renderer/lib/panes'
import { agentDefaults, renamedTitle } from '@renderer/lib/newAgent'
import { useSettingsStore } from './settingsStore'
import { EMPTY_LAYOUT, focusedPane, type Pane, type PaneLayout } from '@renderer/lib/panes'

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
  /** Sesión de Claude (`claude auth status`); null hasta la primera comprobación. */
  authStatus: ClaudeAuthStatus | null
  /** Última tarea de bienvenida de cada tipo (instalar, iniciar sesión). */
  setupTasks: Partial<Record<SetupTask, SetupTaskInfo>>

  spaces: Space[]
  activeSpaceId: string | null
  projects: Project[]
  projectsLoading: boolean
  projectsError: string | null
  selectedProjectPath: string | null

  /** Agentes de esta sesión (vivos y cerrados no descartados), en orden de apertura. */
  agents: AgentInfo[]
  /**
   * Agente del panel con foco del proyecto seleccionado (o ninguno). Derivado de `paneLayouts`:
   * no se escribe a mano, lo recalcula `syncPanes` en cada cambio.
   */
  activeAgentId: string | null
  /** Último agente visto en cada proyecto (clave: ruta del proyecto). */
  lastAgentByProject: Record<string, string>
  /** Paneles del centro de cada proyecto (clave: `normalizePath` de la ruta). */
  paneLayouts: Record<string, PaneLayout>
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

  /** Ajustes de la app (sonido y volumen). Hasta cargarlos, los valores por defecto. */
  settings: AppSettings
  /** Límites de 5 h y 7 d; null hasta la primera lectura. */
  limits: RateLimits | null

  init(): Promise<void>
  isWindows(): boolean
  /** Cambio inmediato en la interfaz; se guarda en main con un pequeño retardo (el volumen va a saltos). */
  updateSettings(patch: Partial<AppSettings>): void
  setLimits(limits: RateLimits): void
  setNotice(notice: string | null): void

  recheckClaude(): Promise<void>
  refreshAuth(): Promise<void>
  /** Lanza una tarea de bienvenida; con `showInCenter`, su terminal pasa al centro. */
  runSetup(task: SetupTask, showInCenter: boolean): Promise<void>
  upsertSetupTask(info: SetupTaskInfo): void

  addSpace(): Promise<void>
  removeSpace(space: Space): Promise<void>
  setActiveSpace(spaceId: string): Promise<void>
  loadProjects(): Promise<void>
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
  askConfirm(options: ConfirmOptions): Promise<boolean>
  resolveConfirm(ok: boolean): void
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

export const useStore = create<OrquestaState>()((rawSet, get) => {
  /** `set` con los paneles sincronizados (ver `syncPanes`). */
  const set = (update: Patch | ((state: OrquestaState) => Patch)): void => {
    rawSet((state) => {
      const patch = typeof update === 'function' ? update(state) : update
      return { ...patch, ...syncPanes({ ...state, ...patch }) }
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
    authStatus: null,
    setupTasks: {},
    spaces: [],
    activeSpaceId: null,
    projects: [],
    projectsLoading: false,
    projectsError: null,
    selectedProjectPath: null,
    agents: [],
    activeAgentId: null,
    lastAgentByProject: {},
    paneLayouts: {},
    centerProc: null,
    servers: [],
    openedServerIds: [],
    newAgentFor: null,
    quickLaunchingFor: null,
    confirm: null,
    settings: DEFAULT_APP_SETTINGS,
    limits: null,

    async init() {
      try {
        const api = getApi()
        const [appInfo, spaces, agents] = await Promise.all([
          api.app.info(),
          api.spaces.list(),
          api.agents.list()
        ])
        const merged = mergeById(agents, get().agents, (a) => a.record.id)
        const windows = detectWindows(appInfo.platform)
        const activeSpace = spaces.spaces.find((s) => s.id === spaces.activeSpaceId)
        // Se empieza en un agente vivo del space activo, si lo hay.
        const candidate = activeSpace
          ? merged.find(
              (a) => isAlive(a.runtime.status) && isPathInside(a.record.projectPath, activeSpace.path, windows)
            )
          : undefined
        set({
          appInfo,
          ...applySpaces(spaces),
          agents: merged,
          selectedProjectPath: get().selectedProjectPath ?? candidate?.record.projectPath ?? null,
          initialized: true
        })
        await get().loadProjects()
      } catch (err) {
        set({ notice: errorMessage(err), initialized: true })
      }
      // Aparte: un fallo aquí no impide abrir los agentes.
      await Promise.all([loadPreferences(), loadServers(), get().refreshAuth()])
    },

    isWindows() {
      return detectWindows(get().appInfo?.platform)
    },

    updateSettings(patch) {
      set((state) => ({ settings: { ...state.settings, ...patch } }))
      pendingSettings = { ...pendingSettings, ...patch }
      if (settingsTimer !== null) clearTimeout(settingsTimer)
      settingsTimer = setTimeout(() => void flushSettings(), 300)
    },

    setLimits(limits) {
      set({ limits })
    },

    setNotice(notice) {
      set({ notice })
    },

    async recheckClaude() {
      try {
        set({ appInfo: await getApi().claude.recheck() })
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
      await get().refreshAuth()
    },

    async refreshAuth() {
      try {
        set({ authStatus: await getApi().claude.authStatus() })
      } catch {
        set({ authStatus: { loggedIn: null, method: null, email: null, plan: null, orgName: null } })
      }
    },

    async runSetup(task, showInCenter) {
      try {
        const { cols, rows } = procSize()
        const info = await getApi().setup.run(task, cols, rows)
        get().upsertSetupTask(info)
        if (showInCenter) set({ centerProc: { kind: 'setup', id: info.id } })
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    upsertSetupTask(info) {
      set((state) => {
        const prev = state.setupTasks[info.task]
        // La respuesta de `run` puede llegar después del aviso de que ya terminó: no se retrocede.
        if (prev && prev.id === info.id && prev.status === 'exited' && info.status === 'running') return {}
        return { setupTasks: { ...state.setupTasks, [info.task]: info } }
      })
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
        const keep = selected !== null && space !== undefined && isPathInside(selected, space.path, windows)
        set({ projects, projectsLoading: false })
        // Si se conserva, sus paneles siguen como estaban (`syncPanes` muestra un agente si no hay ninguno).
        if (keep) return
        if (projects[0]) {
          get().selectProject(projects[0].path)
        } else {
          set({ selectedProjectPath: null })
        }
      } catch (err) {
        if (get().activeSpaceId !== spaceId) return
        set({ projects: [], projectsLoading: false, projectsError: errorMessage(err) })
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
          agents[index] = info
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
      const space = containerOf(state.spaces, projectPath, state.isWindows())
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
        const defaults = agentDefaults(inspection, records)
        const size = getLastTerminalSize()
        await get().launchAgent({ projectPath, ...defaults, ...(size ? { cols: size.cols, rows: size.rows } : {}) })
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
        await api.agents.dismiss(agentId)
        // Sus paneles desaparecen con él (`syncPanes`).
        set((state) => ({
          agents: state.agents.filter((a) => a.record.id !== agentId),
          lastAgentByProject: Object.fromEntries(
            Object.entries(state.lastAgentByProject).filter(([, id]) => id !== agentId)
          )
        }))
      } catch (err) {
        set({ notice: errorMessage(err) })
      }
    },

    showProc(proc) {
      set({ centerProc: proc })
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
        await getApi().servers.open(serverId)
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
    }
  }
})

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

/** Tareas de bienvenida: al terminar, se vuelve a buscar `claude` o a comprobar la sesión. */
export function connectSetupUpdates(): () => void {
  return getApi().setup.onUpdate((info) => {
    const store = useStore.getState()
    const prev = store.setupTasks[info.task]
    store.upsertSetupTask(info)
    const justExited = info.status === 'exited' && !(prev?.id === info.id && prev.status === 'exited')
    if (!justExited) return
    if (info.task === 'install-claude') void store.recheckClaude()
    else void store.refreshAuth()
  })
}

let pendingSettings: Partial<AppSettings> = {}
let settingsTimer: ReturnType<typeof setTimeout> | null = null

async function flushSettings(): Promise<void> {
  settingsTimer = null
  const patch = pendingSettings
  pendingSettings = {}
  try {
    const saved = await getApi().settings.set(patch)
    // Si mientras tanto hubo otro cambio, ese manda sobre lo guardado.
    useStore.setState({ settings: { ...saved, ...pendingSettings } })
  } catch (err) {
    useStore.getState().setNotice(`No se pudieron guardar los ajustes: ${errorMessage(err)}`)
  }
}

/** Ajustes y límites: van aparte para que un fallo aquí no impida abrir los agentes. */
async function loadPreferences(): Promise<void> {
  const api = getApi()
  const [settings, limits] = await Promise.allSettled([api.settings.get(), api.limits.get()])
  if (settings.status === 'fulfilled') {
    useStore.setState({ settings: { ...settings.value, ...pendingSettings } })
  }
  // Si ya llegó una actualización por onUpdate, esa es más reciente.
  if (limits.status === 'fulfilled' && useStore.getState().limits === null) {
    useStore.setState({ limits: limits.value })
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
    const { settings } = useStore.getState()
    if (settings.soundEnabled) playSound(alert.kind, settings.volume)
  })
}

export function connectLimits(): () => void {
  return getApi().limits.onUpdate((limits) => useStore.getState().setLimits(limits))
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
    const count = needsInputCount(state.agents.map((a) => a.runtime))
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
