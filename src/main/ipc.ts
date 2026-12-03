// Handlers IPC. Todo lo que llega se valida con zod y solo se atiende a nuestra ventana.

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { clipboard, dialog, ipcMain, nativeTheme, shell } from 'electron'
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { ZodError } from 'zod'
import { INVOKE, SEND } from '@shared/ipc'
import type { InvokeContract, IpcResult, SendContract } from '@shared/ipc'
import { invokeArgSchemas, sendArgSchemas } from '@shared/schemas'
import { slugify, uniqueSlug } from '@shared/slug'
import type { AppInfo, AppSettings, ClaudeAuthStatus, Project, RateLimits, Space } from '@shared/types'
import { WORKTREE_NO_COMMITS_MESSAGE } from '@shared/types'
import type { AgentHistory } from './agents/agentHistory'
import type { AgentManager, AgentSessionHooks } from './agents/agentManager'
import { inspectProject, worktreePath } from './agents/worktree'
import type { ConfigService } from './config/configService'
import type { ConfigWatcher } from './config/configWatcher'
import type { Env } from './env/shellEnv'
import type { ProcRunner } from './procs/procRunner'
import type { SetupManager } from './procs/setupTasks'
import type { ServerManager } from './servers/serverManager'
import { createProjectFolder, findParentRepo, gitInit, PendingInitStore } from './spaces/projects'
import { findRegisteredRepo, isGitRepo, isScanLocation, samePath, scanRepos } from './spaces/scanRepos'
import type { AppStore } from './store/appStore'
import { nativeThemeSource } from './store/appStore'
import type { UpdateChecker } from './updates/updateChecker'
import type { UpdateInstaller } from './updates/updateInstaller'

export interface IpcDeps {
  getWindow(): BrowserWindow | null
  store: AppStore
  manager: AgentManager
  /** Fase 5: dormidos y archivados, reanudar y worktrees. */
  history: AgentHistory
  getEnv(): Promise<Env>
  getAppInfo(): Promise<AppInfo>
  homeDir: string
  /** `--settings` y entorno de los hooks; null si el servidor de hooks no está disponible. */
  getSessionHooks(): Promise<AgentSessionHooks | null>
  getRateLimits(): RateLimits
  setBadge(count: number, pngDataUrl: string | null): void
  /** Vacía la caché de `getAppInfo()` y vuelve a buscar `claude`. */
  recheckClaude(): Promise<AppInfo>
  claudeAuthStatus(): Promise<ClaudeAuthStatus>
  setup: SetupManager
  servers: ServerManager
  /** Terminales de los procesos auxiliares (servidores y tareas de la bienvenida). */
  procs: ProcRunner
  /** Fase 4: archivos de configuración de Claude Code de los repos. */
  config: ConfigService
  configWatcher: ConfigWatcher
  /** Aviso de versión nueva vía GitHub Releases. */
  updates: Pick<UpdateChecker, 'check' | 'open'>
  /** «Actualizar ahora» (ZIP portátil de Windows). */
  installer: Pick<UpdateInstaller, 'install'>
  /** Tras guardar ajustes (p. ej. para regenerar el settings de sesión si cambia el idioma del dictado). */
  onSettingsChanged?(patch: Partial<AppSettings>, settings: AppSettings): void
}

type InvokeHandler<C extends keyof InvokeContract> = (
  ...args: InvokeContract[C]['args']
) => Promise<InvokeContract[C]['result']> | InvokeContract[C]['result']

function errorMessage(error: unknown): string {
  if (error instanceof ZodError) {
    const issue = error.issues[0]
    return `Datos no válidos${issue?.message ? `: ${issue.message}` : ''}`
  }
  if (error instanceof Error && error.message) return error.message
  return 'Error inesperado'
}

function isFromOurWindow(event: IpcMainInvokeEvent | IpcMainEvent, getWindow: () => BrowserWindow | null): boolean {
  const win = getWindow()
  if (!win || win.isDestroyed()) return false
  return event.sender.id === win.webContents.id && event.senderFrame === win.webContents.mainFrame
}

function handle<C extends keyof InvokeContract>(
  channel: C,
  getWindow: () => BrowserWindow | null,
  fn: InvokeHandler<C>
): void {
  ipcMain.handle(channel, async (event, ...raw: unknown[]): Promise<IpcResult<InvokeContract[C]['result']>> => {
    if (!isFromOurWindow(event, getWindow)) return { ok: false, error: 'Origen no permitido' }
    try {
      const args = invokeArgSchemas[channel].parse(raw)
      const value = await fn(...args)
      return { ok: true, value }
    } catch (error) {
      if (!(error instanceof ZodError)) console.error(`[ipc] ${channel}:`, error)
      return { ok: false, error: errorMessage(error) }
    }
  })
}

function on<C extends keyof SendContract>(
  channel: C,
  getWindow: () => BrowserWindow | null,
  fn: (...args: SendContract[C]) => void
): void {
  ipcMain.on(channel, (event, ...raw: unknown[]) => {
    if (!isFromOurWindow(event, getWindow)) return
    const parsed = sendArgSchemas[channel].safeParse(raw)
    if (!parsed.success) return
    try {
      fn(...parsed.data)
    } catch (error) {
      console.error(`[ipc] ${channel}:`, error)
    }
  })
}

async function requireRepo(store: AppStore, projectPath: string): Promise<string> {
  const repo = await findRegisteredRepo(projectPath, store.getSpaces())
  if (!repo) throw new Error('Esa carpeta no es un repo de ninguno de tus spaces.')
  return repo
}

export function registerIpc(deps: IpcDeps): void {
  const { getWindow, store, manager } = deps
  const liveIn = (repo: string) => manager.liveAgents((r) => samePath(r.projectPath, repo))

  handle(INVOKE.appInfo, getWindow, () => deps.getAppInfo())

  handle(INVOKE.spacesList, getWindow, () => store.getSpacesState())

  handle(INVOKE.spacesAdd, getWindow, async () => {
    const win = getWindow()
    const options: Electron.OpenDialogOptions = {
      title: 'Añadir space',
      buttonLabel: 'Añadir',
      properties: ['openDirectory']
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    const picked = result.filePaths[0]
    if (result.canceled || !picked) return null
    const path = resolve(picked)
    const existing = store.getSpaces().find((s) => samePath(s.path, path))
    if (existing) {
      store.setActiveSpace(existing.id)
      return { ...existing }
    }
    const space: Space = { id: randomUUID(), path, name: basename(path) || path, addedAt: new Date().toISOString() }
    store.addSpace(space)
    store.setActiveSpace(space.id)
    return { ...space }
  })

  handle(INVOKE.spacesRemove, getWindow, (spaceId) => {
    store.removeSpace(spaceId)
    return store.getSpacesState()
  })

  handle(INVOKE.spacesSetActive, getWindow, (spaceId) => {
    if (!store.getSpace(spaceId)) throw new Error('Ese space no existe.')
    store.setActiveSpace(spaceId)
    return store.getSpacesState()
  })

  handle(INVOKE.spacesScan, getWindow, async (spaceId) => {
    const space = store.getSpace(spaceId)
    if (!space) throw new Error('Ese space no existe.')
    return scanRepos(space)
  })

  handle(INVOKE.projectInspect, getWindow, async (projectPath) => {
    const repo = await requireRepo(store, projectPath)
    return inspectProject(repo, {
      homeDir: deps.homeDir,
      env: await deps.getEnv(),
      liveAgents: liveIn(repo).map((r) => ({ worktreeSlug: r.worktree?.slug ?? null }))
    })
  })

  const requireSpace = (spaceId: string): Space => {
    const space = store.getSpace(spaceId)
    if (!space) throw new Error('Ese space no existe.')
    return space
  }

  /** Engancha `path` (ya comprobado como repo) si `scanRepos` no lo encontraría y devuelve su proyecto. */
  const registerProject = async (spaceId: string, path: string): Promise<Project> => {
    const space = requireSpace(spaceId)
    if (!isScanLocation(space.path, path)) store.addExtraProject(space.id, path)
    const project = (await scanRepos(requireSpace(spaceId))).find((p) => samePath(p.path, path))
    if (!project) throw new Error('No se pudo añadir el repositorio al space.')
    return project
  }

  handle(INVOKE.projectCreate, getWindow, async (spaceId, name) => {
    const space = requireSpace(spaceId)
    const env = await deps.getEnv()
    const path = await createProjectFolder(space.path, name, (dir) => gitInit(dir, env))
    return registerProject(space.id, path)
  })

  // La ruta solo sale del diálogo nativo; si no es repo, se guarda aquí hasta que el renderer confirme.
  const pendingInit = new PendingInitStore()

  handle(INVOKE.projectAddExisting, getWindow, async (spaceId) => {
    const space = requireSpace(spaceId)
    const win = getWindow()
    const options: Electron.OpenDialogOptions = {
      title: 'Añadir carpeta existente',
      buttonLabel: 'Añadir',
      defaultPath: space.path,
      properties: ['openDirectory']
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    const picked = result.filePaths[0]
    if (result.canceled || !picked) return { kind: 'canceled' }
    const path = resolve(picked)
    if (dirname(path) === path) throw new Error('No se puede añadir la raíz de una unidad como repositorio.')
    const stat = await fs.stat(path).catch(() => null)
    if (!stat?.isDirectory()) throw new Error('Esa carpeta no existe.')

    if (await isGitRepo(path)) {
      const before = await scanRepos(space).catch(() => [])
      const alreadyAdded = before.some((p) => samePath(p.path, path))
      return { kind: 'added', project: await registerProject(space.id, path), alreadyAdded }
    }
    const token = pendingInit.put({ spaceId: space.id, path })
    return { kind: 'needs-init', token, name: basename(path), path, parentRepo: await findParentRepo(path) }
  })

  handle(INVOKE.projectInitPending, getWindow, async (token) => {
    const pending = pendingInit.take(token)
    if (!pending) throw new Error('La petición ha caducado. Vuelve a elegir la carpeta.')
    const stat = await fs.stat(pending.path).catch(() => null)
    if (!stat?.isDirectory()) throw new Error('Esa carpeta ya no existe.')
    if (!(await isGitRepo(pending.path))) await gitInit(pending.path, await deps.getEnv())
    return registerProject(pending.spaceId, pending.path)
  })

  handle(INVOKE.projectRemoveExternal, getWindow, (spaceId, projectPath) => {
    requireSpace(spaceId)
    if (!store.removeExtraProject(spaceId, projectPath)) {
      throw new Error('Ese repositorio no se añadió desde fuera de este space.')
    }
  })

  handle(INVOKE.agentsList, getWindow, () => manager.list())

  handle(INVOKE.agentLaunch, getWindow, async (request) => {
    const repo = await requireRepo(store, request.projectPath)
    const env = await deps.getEnv()
    const appInfo = await deps.getAppInfo()
    if (!appInfo.claudePath) {
      throw new Error('No se encontró el ejecutable de claude. Instala Claude Code y reinicia Orquesta.')
    }
    const inspection = await inspectProject(repo, {
      homeDir: deps.homeDir,
      env,
      liveAgents: liveIn(repo).map((r) => ({ worktreeSlug: r.worktree?.slug ?? null }))
    })

    let agentName: string | null = null
    if (request.kind === 'orchestrator') {
      if (!inspection.orchestrator) throw new Error('Este repo no tiene .claude/agents/orquestador.md.')
      agentName = inspection.orchestrator.agentName
    }

    let worktree = null
    if (request.worktree) {
      if (!inspection.hasCommits) throw new Error(WORKTREE_NO_COMMITS_MESSAGE)
      const slug = uniqueSlug(slugify(request.title), inspection.takenWorktreeSlugs)
      worktree = { slug, path: worktreePath(repo, slug), baseRef: inspection.worktreeBase.ref }
    }

    return manager.launch({
      claudePath: appInfo.claudePath,
      env,
      projectPath: repo,
      title: request.title,
      kind: request.kind,
      agentName,
      worktree,
      branch: inspection.currentBranch,
      model: request.model ?? null,
      effort: request.effort ?? null,
      permissionMode: request.permissionMode ?? null,
      color: request.color ?? null,
      orchestrate: request.orchestrate,
      cols: request.cols,
      rows: request.rows,
      session: await deps.getSessionHooks()
    })
  })

  handle(INVOKE.agentClose, getWindow, (agentId) => manager.close(agentId))
  handle(INVOKE.agentDismiss, getWindow, (agentId) => manager.dismiss(agentId))
  handle(INVOKE.agentBuffer, getWindow, (agentId) => manager.getBuffer(agentId))

  handle(INVOKE.clipboardRead, getWindow, () => clipboard.readText())
  handle(INVOKE.clipboardWrite, getWindow, (text) => clipboard.writeText(text))

  handle(INVOKE.openExternal, getWindow, async (url) => {
    const protocol = new URL(url).protocol
    if (protocol !== 'http:' && protocol !== 'https:') throw new Error('Solo se abren enlaces http y https.')
    await shell.openExternal(url)
  })

  handle(INVOKE.settingsGet, getWindow, () => store.getSettings())
  handle(INVOKE.settingsSet, getWindow, (patch) => {
    const settings = store.setSettings(patch)
    // Para que `prefers-color-scheme` y los diálogos nativos sigan el tema elegido.
    if (patch.theme !== undefined) nativeTheme.themeSource = nativeThemeSource(settings.theme)
    deps.onSettingsChanged?.(patch, settings)
    return settings
  })
  handle(INVOKE.rateLimitsGet, getWindow, () => deps.getRateLimits())
  handle(INVOKE.setBadge, getWindow, (count, pngDataUrl) => deps.setBadge(count, pngDataUrl))

  handle(INVOKE.claudeRecheck, getWindow, () => deps.recheckClaude())
  handle(INVOKE.claudeAuthStatus, getWindow, () => deps.claudeAuthStatus())
  handle(INVOKE.setupRun, getWindow, (task, cols, rows) => deps.setup.run(task, cols, rows))
  handle(INVOKE.agentSubagentPeek, getWindow, (agentId, subagentId) => manager.peekSubagent(agentId, subagentId))
  handle(INVOKE.agentSetColor, getWindow, (agentId, color) => manager.setColor(agentId, color))
  handle(INVOKE.agentRename, getWindow, (agentId, title) => manager.rename(agentId, title))

  const { history } = deps
  handle(INVOKE.agentsHistory, getWindow, () => history.list())
  handle(INVOKE.agentResume, getWindow, (agentId, cols, rows) => history.resume(agentId, cols, rows))
  handle(INVOKE.agentRestart, getWindow, (agentId, cols, rows) => history.restart(agentId, cols, rows))
  handle(INVOKE.agentArchive, getWindow, (agentId) => history.archive(agentId))
  handle(INVOKE.agentRestore, getWindow, (agentId) => history.restore(agentId))
  handle(INVOKE.agentForget, getWindow, (agentId) => history.forget(agentId))
  handle(INVOKE.worktreeStatus, getWindow, (agentId) => history.worktreeStatus(agentId))
  handle(INVOKE.worktreeRemove, getWindow, (agentId, force) => history.removeWorktree(agentId, force))

  const { config, configWatcher } = deps
  handle(INVOKE.configOverview, getWindow, async (projectPath) => config.overview(await requireRepo(store, projectPath)))
  handle(INVOKE.configRead, getWindow, async (projectPath, ref) => config.read(await requireRepo(store, projectPath), ref))
  handle(INVOKE.configPreview, getWindow, async (projectPath, edit) =>
    config.preview(await requireRepo(store, projectPath), edit)
  )
  handle(INVOKE.configApply, getWindow, async (projectPath, edit, baseHashes) =>
    config.apply(await requireRepo(store, projectPath), edit, baseHashes)
  )
  handle(INVOKE.configWatch, getWindow, async (projectPath) =>
    configWatcher.watch(projectPath === null ? null : await requireRepo(store, projectPath))
  )

  const { servers, procs } = deps
  handle(INVOKE.serversList, getWindow, () => servers.list())
  handle(INVOKE.serverSave, getWindow, (input) => servers.save(input))
  handle(INVOKE.serverDelete, getWindow, (serverId) => servers.delete(serverId))
  handle(INVOKE.serverDetect, getWindow, (projectPath) => servers.detect(projectPath))
  handle(INVOKE.serverStart, getWindow, (serverId, force, cols, rows) => servers.start(serverId, force, cols, rows))
  handle(INVOKE.serverStop, getWindow, (serverId) => servers.stop(serverId))
  handle(INVOKE.serverRestart, getWindow, (serverId, cols, rows) => servers.restart(serverId, cols, rows))
  handle(INVOKE.serverOpen, getWindow, (serverId) => servers.open(serverId))
  handle(INVOKE.procBuffer, getWindow, (procId) => procs.getBuffer(procId))

  // La comprobación manual funciona aunque `checkUpdates` esté desactivado. Abrir solo usa URLs de main.
  handle(INVOKE.updatesCheck, getWindow, () => deps.updates.check())
  handle(INVOKE.updatesOpen, getWindow, (kind) => deps.updates.open(kind))
  // Solo se descarga el ZIP de la última comprobación (github.com/.../releases/download/) y se descomprime.
  handle(INVOKE.updatesInstall, getWindow, () => deps.installer.install())

  on(SEND.agentWrite, getWindow, (agentId, data) => manager.write(agentId, data))
  on(SEND.agentResize, getWindow, (agentId, cols, rows) => manager.resize(agentId, cols, rows))
  on(SEND.procWrite, getWindow, (procId, data) => procs.write(procId, data))
  on(SEND.procResize, getWindow, (procId, cols, rows) => procs.resize(procId, cols, rows))
}
