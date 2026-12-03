import { create } from 'zustand'
import {
  DEFAULT_APP_SETTINGS,
  type AgentInfo,
  type AppInfo,
  type AppSettings,
  type LaunchRequest,
  type Project,
  type RateLimits,
  type Space,
  type SpacesState
} from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { baseName, isAlive } from '@renderer/lib/format'
import { needsInputCount } from '@renderer/lib/agentState'
import { drawBadge } from '@renderer/lib/badge'
import { playSound } from '@renderer/lib/sounds'

export interface ConfirmOptions {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
}

interface ConfirmRequest extends ConfirmOptions {
  resolve: (ok: boolean) => void
}

interface OrquestaState {
  appInfo: AppInfo | null
  initialized: boolean
  /** Aviso global (errores de IPC fuera de un diálogo). */
  notice: string | null

  spaces: Space[]
  activeSpaceId: string | null
  projects: Project[]
  projectsLoading: boolean
  projectsError: string | null
  selectedProjectPath: string | null

  /** Agentes de esta sesión (vivos y cerrados no descartados), en orden de apertura. */
  agents: AgentInfo[]
  activeAgentId: string | null

  /** Ruta del proyecto para el que está abierto el diálogo de nuevo agente. */
  newAgentFor: string | null
  confirm: ConfirmRequest | null

  /** Ajustes de la app (sonido, volumen, coste). Hasta cargarlos, los valores por defecto. */
  settings: AppSettings
  /** Límites de 5 h y 7 d; null hasta la primera lectura. */
  limits: RateLimits | null

  init(): Promise<void>
  /** Cambio inmediato en la interfaz; se guarda en main con un pequeño retardo (el volumen va a saltos). */
  updateSettings(patch: Partial<AppSettings>): void
  setLimits(limits: RateLimits): void
  setNotice(notice: string | null): void

  addSpace(): Promise<void>
  removeSpace(space: Space): Promise<void>
  setActiveSpace(spaceId: string): Promise<void>
  loadProjects(): Promise<void>
  selectProject(path: string): void

  upsertAgent(info: AgentInfo): void
  activateAgent(agentId: string): void
  launchAgent(request: LaunchRequest): Promise<AgentInfo>
  /** × de la pestaña: confirma y cierra si está vivo; si ya está cerrado, lo descarta. */
  closeOrDismissAgent(agentId: string): Promise<void>

  openNewAgent(projectPath: string): void
  closeNewAgent(): void
  askConfirm(options: ConfirmOptions): Promise<boolean>
  resolveConfirm(ok: boolean): void
}

function applySpaces(state: SpacesState): Pick<OrquestaState, 'spaces' | 'activeSpaceId'> {
  return { spaces: state.spaces, activeSpaceId: state.activeSpaceId }
}

export const useStore = create<OrquestaState>()((set, get) => ({
  appInfo: null,
  initialized: false,
  notice: null,
  spaces: [],
  activeSpaceId: null,
  projects: [],
  projectsLoading: false,
  projectsError: null,
  selectedProjectPath: null,
  agents: [],
  activeAgentId: null,
  newAgentFor: null,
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
      // Las actualizaciones llegadas antes que la lista (vía onUpdate) se conservan: gana la más reciente.
      const known = new Map(get().agents.map((a) => [a.record.id, a]))
      const merged = agents.map((a) => known.get(a.record.id) ?? a)
      for (const a of known.values()) {
        if (!merged.some((m) => m.record.id === a.record.id)) merged.push(a)
      }
      const firstLive = merged.find((a) => isAlive(a.runtime.status)) ?? merged[0] ?? null
      set({
        appInfo,
        ...applySpaces(spaces),
        agents: merged,
        activeAgentId: get().activeAgentId ?? firstLive?.record.id ?? null,
        selectedProjectPath: get().selectedProjectPath ?? firstLive?.record.projectPath ?? null,
        initialized: true
      })
      await get().loadProjects()
    } catch (err) {
      set({ notice: errorMessage(err), initialized: true })
    }
    await loadPreferences()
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
      const selected = get().selectedProjectPath
      set({
        projects,
        projectsLoading: false,
        selectedProjectPath: selected ?? projects[0]?.path ?? null
      })
    } catch (err) {
      if (get().activeSpaceId !== spaceId) return
      set({ projects: [], projectsLoading: false, projectsError: errorMessage(err) })
    }
  },

  selectProject(path) {
    set({ selectedProjectPath: path })
  },

  upsertAgent(info) {
    set((state) => {
      const index = state.agents.findIndex((a) => a.record.id === info.record.id)
      if (index === -1) return { agents: [...state.agents, info] }
      const agents = state.agents.slice()
      agents[index] = info
      return { agents }
    })
  },

  activateAgent(agentId) {
    const agent = get().agents.find((a) => a.record.id === agentId)
    if (!agent) return
    set({ activeAgentId: agentId, selectedProjectPath: agent.record.projectPath })
  },

  async launchAgent(request) {
    const info = await getApi().agents.launch(request)
    get().upsertAgent(info)
    set({ activeAgentId: info.record.id, selectedProjectPath: info.record.projectPath })
    return info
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
      set((state) => {
        const index = state.agents.findIndex((a) => a.record.id === agentId)
        const agents = state.agents.filter((a) => a.record.id !== agentId)
        let activeAgentId = state.activeAgentId
        if (activeAgentId === agentId) {
          const neighbor = agents[Math.min(index, agents.length - 1)]
          activeAgentId = neighbor?.record.id ?? null
        }
        return { agents, activeAgentId }
      })
    } catch (err) {
      set({ notice: errorMessage(err) })
    }
  },

  openNewAgent(projectPath) {
    set({ newAgentFor: projectPath, selectedProjectPath: projectPath })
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
}))

/** Suscribe el store a las actualizaciones de agentes de main. Devuelve la baja. */
export function connectAgentUpdates(): () => void {
  return getApi().agents.onUpdate((info) => useStore.getState().upsertAgent(info))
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

/** Clic en una notificación del sistema: activa esa pestaña y selecciona su proyecto. */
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
