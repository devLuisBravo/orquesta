// Utilidades comunes de los tests e2e: perfil temporal, repo git real, lanzamiento de la app y parada de su
// anfitrión (que sobrevive a la ventana).
import { _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { connect as connectSocket } from 'node:net'
import treeKill from 'tree-kill'
import { HOST_LOCAL_INVOKE } from '@shared/ipc'
import { PROTOCOL } from '@shared/protocol'
import type { HostMessage, PairedMessage } from '@shared/protocol'
import { MachineConnection } from '../src/main/client/machineConnection'
import { pidAlive, readHostLock, readLocalToken } from '../src/main/host/hostLock'
import { CLIENT_FRAME_MAX_BYTES, encodeFrame, FrameDecoder, HOST_FRAME_MAX_BYTES } from '../src/main/net/framing'

const require = createRequire(__filename)
/** Electron de `node_modules` (el mismo que lanza la app en los e2e y, con `ELECTRON_RUN_AS_NODE`, el anfitrión). */
export const electronPath: string = require('electron')
export const ROOT = resolve(__dirname, '..')
const FAKE_CLAUDE_DIR = join(__dirname, 'fixtures', 'fake-claude')
const FAKE_GROK_DIR = join(__dirname, 'fixtures', 'fake-grok')
/** GitHub CLI y winget falsos (`ORQUESTA_GH_CLI`, `ORQUESTA_WINGET_CLI`): ningún test usa la `gh` real. */
export const FAKE_GH = join(__dirname, 'fixtures', 'fake-gh', 'fake-gh.mjs')
export const FAKE_WINGET = join(__dirname, 'fixtures', 'fake-gh', 'fake-winget.mjs')

/** Todos los temporales creados (un test puede crear más de un perfil). */
const created: string[] = []
/** Carpetas de datos de esos perfiles: cada una puede tener su anfitrión vivo. */
const profiles: string[] = []

/**
 * Borra los temporales; llamar después de cerrar la app y parar su anfitrión (`stopHosts`); en Windows pueden
 * seguir bloqueados un momento.
 */
export function cleanupEnvs(): void {
  profiles.splice(0)
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

/** Espera a que el proceso salga. true si salió a tiempo. */
export async function waitForPidExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (pidAlive(pid)) {
    if (Date.now() >= deadline) return false
    await sleep(100)
  }
  return true
}

function killTree(pid: number): Promise<void> {
  return new Promise((done) => treeKill(pid, 'SIGKILL', () => done()))
}

/**
 * Para el anfitrión de un perfil como «Parar este equipo»: lee `host.lock`, se conecta con el token local y manda
 * `host:stop` (agentes «de la última vez», servidores parados). Espera a que salga su proceso y, si no sale, termina
 * su árbol (`taskkill /T /F`). Sin anfitrión vivo no hace nada.
 */
export async function stopHost(userData: string): Promise<void> {
  const lock = await readHostLock(userData)
  if (!lock || !pidAlive(lock.pid)) return
  const token = await readLocalToken(userData)
  let asked = false
  if (token) {
    const connection = new MachineConnection({
      endpoint: lock.endpoint,
      token,
      client: { kind: 'desktop', version: 'e2e' }
    })
    connection.start()
    try {
      const ready = await Promise.race([connection.ready().then(() => true), sleep(10_000).then(() => false)])
      if (ready) asked = (await connection.invoke(HOST_LOCAL_INVOKE.hostStop, [])).ok
    } catch {
      // Sin conexión: se termina abajo.
    } finally {
      await connection.close()
    }
  }
  // Su parada tiene un tope de 30 s.
  if (await waitForPidExit(lock.pid, asked ? 40_000 : 0)) return
  await killTree(lock.pid)
  await waitForPidExit(lock.pid, 5000)
}

/** Para los anfitriones de todos los perfiles creados (después de cerrar la app; antes de `cleanupEnvs`). */
export async function stopHosts(): Promise<void> {
  await Promise.all(profiles.map((dir) => stopHost(dir)))
}

export interface SeedAgent {
  id: string
  title: string
  currentSessionId?: string
  archivedAt?: string
  endedWithApp?: boolean
}

export interface Env {
  /** Carpeta del space (contiene `repo-e2e`). */
  spaceDir: string
  repoDir: string
  userData: string
  /** Carpeta temporal raíz del perfil y los repos. */
  base: string
  /**
   * El `claude` falso anota aquí los argumentos de cada arranque (una línea JSON con el array) y cada línea
   * que recibe por su entrada (una línea JSON `{ "input": … }`).
   */
  claudeLog: string
  /** El `grok` falso anota aquí cada arranque interactivo (`{ args, env }`) y cada inicio de sesión (`{ login }`). */
  grokLog: string
  /**
   * La `gh` falsa de este perfil (`ORQUESTA_GH_CLI`): una copia de `fake-gh.mjs`, o una ruta que aún no existe si
   * está «no instalada» (la winget falsa la copia ahí: `ORQUESTA_FAKE_GH_INSTALL_TO`).
   */
  ghCli: string
  /** Estado de la `gh` falsa (`ORQUESTA_FAKE_GH_STATE`, ver la cabecera de `fake-gh.mjs`). */
  ghState: string
}

/** Estado de la `gh` falsa (lo que no se pase, como en la cabecera de `fake-gh.mjs`). */
export interface FakeGhState {
  version?: string
  login?: string | null
  source?: string
  check?: 'ok' | 'invalid' | 'offline' | 'timeout' | 'refresh-expired' | 'hang'
  legacy?: boolean
  device?: { code?: string; url?: string; loginAs?: string; exitCode?: number }
  /** Lo que responde `repo view` (`dueño/repo` → visibilidad, permiso, id y dueño). */
  repos?: Record<string, { visibility?: 'PRIVATE' | 'PUBLIC' | 'INTERNAL'; viewerPermission?: string; id?: string; owner?: string }>
  fail?: boolean | string
}

export interface CreateEnvOptions {
  /**
   * GitHub CLI falsa del perfil. Por defecto, instalada y sin sesión. `installed: false`, «no instalada» (hasta que
   * la «instale» la winget falsa); `state`, su estado inicial.
   */
  github?: { installed?: boolean; state?: FakeGhState }
}

/** El estado de la `gh` falsa de ese perfil (lo reescribe `auth login`). */
export function readGhState(env: Env): Record<string, unknown> {
  return JSON.parse(readFileSync(env.ghState, 'utf8')) as Record<string, unknown>
}

/** Perfil y repo nuevos: space con `repo-e2e` (git real con un commit). */
export function createEnv(agents: SeedAgent[] = [], options: CreateEnvOptions = {}): Env {
  // Nativo: con nombres largos, como las rutas que da la app (en la CI la carpeta temporal llega como `RUNNER~1`).
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'orquesta-e2e-')))
  created.push(base)
  const spaceDir = join(base, 'space-e2e')
  const repoDir = join(spaceDir, 'repo-e2e')
  const userData = join(base, 'userdata')
  profiles.push(userData)
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(userData, { recursive: true })
  const git = (...args: string[]): void => {
    execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], {
      cwd: repoDir,
      stdio: 'ignore'
    })
  }
  git('init', '-q')
  writeFileSync(join(repoDir, 'README.md'), '# repo-e2e\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')

  const spaceId = randomUUID()
  const now = new Date().toISOString()
  writeFileSync(
    join(userData, 'orquesta.json'),
    JSON.stringify({
      version: 1,
      spaces: [{ id: spaceId, path: spaceDir, name: 'space-e2e', addedAt: now }],
      activeSpaceId: spaceId,
      agents: agents.map((a) => ({
        id: a.id,
        title: a.title,
        projectPath: repoDir,
        kind: 'claude',
        agentName: null,
        worktree: null,
        branch: null,
        model: null,
        effort: null,
        permissionMode: null,
        createdAt: now,
        lastStatus: 'closed',
        ...(a.currentSessionId ? { currentSessionId: a.currentSessionId } : {}),
        ...(a.archivedAt ? { archivedAt: a.archivedAt } : {}),
        ...(a.endedWithApp ? { endedWithApp: true } : {})
      })),
      settings: { soundEnabled: false, volume: 0, theme: 'dark' }
    })
  )
  // GitHub CLI falsa: instalada y sin sesión, salvo que el test pida otra cosa.
  const ghCli = join(base, 'fake-gh', 'gh.mjs')
  const ghState = join(base, 'fake-gh-state.json')
  if (options.github?.installed !== false) {
    mkdirSync(join(base, 'fake-gh'), { recursive: true })
    copyFileSync(FAKE_GH, ghCli)
  }
  writeFileSync(ghState, JSON.stringify({ version: '2.106.1', login: null, check: 'ok', ...options.github?.state }))
  return { base, spaceDir, repoDir, userData, claudeLog: join(base, 'fake-claude.log'), grokLog: join(base, 'fake-grok.log'), ghCli, ghState }
}

export interface Launched {
  app: ElectronApplication
  page: Page
}

/**
 * Entorno de la app (y del anfitrión) en los e2e: sin variables `CLAUDE*` ni `ELECTRON_RUN_AS_NODE`, con el `claude`
 * falso delante en el PATH y su registro, siempre con la `gh` y la winget falsas del perfil (nunca la `gh` real ni la
 * cuenta de GitHub del usuario) y sin tocar nunca el arranque con Windows (`ORQUESTA_AUTOSTART=off`: la clave Run
 * registraría un Electron de desarrollo con un perfil temporal). `extraEnv` va después de quitar las `CLAUDE*` (p. ej.
 * un `CLAUDE_CONFIG_DIR` temporal).
 */
export function appEnv(env: Env, extraEnv: Record<string, string> = {}): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    // Tampoco las `GROK_*` heredadas (`GROK_HOME`…): ningún test toca el `~/.grok` real.
    if (v !== undefined && !k.toUpperCase().startsWith('CLAUDE') && !k.toUpperCase().startsWith('GROK_')) clean[k] = v
  }
  const pathKey = Object.keys(clean).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  // Se quitan del PATH las carpetas con un `claude` o un `grok` reales: en Windows Orquesta prefiere `.exe` a `.cmd`.
  const others = (clean[pathKey] ?? '')
    .split(delimiter)
    .filter(
      (dir) =>
        dir &&
        !['claude', 'claude.exe', 'claude.cmd', 'grok', 'grok.exe', 'grok.cmd'].some((f) => existsSync(join(dir, f)))
    )
  clean[pathKey] = [FAKE_CLAUDE_DIR, FAKE_GROK_DIR, ...others].join(delimiter)
  clean.FAKE_CLAUDE_LOG = env.claudeLog
  clean.FAKE_GROK_LOG = env.grokLog
  // Ni un token de GitHub del usuario llega a la app (la `gh` falsa no lo mira, pero así tampoco lo heredan).
  for (const k of Object.keys(clean)) if (/^(GH|GITHUB)_(ENTERPRISE_)?TOKEN$/i.test(k)) delete clean[k]
  clean.ORQUESTA_GH_CLI = env.ghCli
  clean.ORQUESTA_WINGET_CLI = FAKE_WINGET
  clean.ORQUESTA_FAKE_GH_STATE = env.ghState
  clean.ORQUESTA_FAKE_GH_INSTALL_TO = env.ghCli
  Object.assign(clean, extraEnv)
  clean.ORQUESTA_AUTOSTART = 'off'
  delete clean.ELECTRON_RUN_AS_NODE
  return clean
}

/**
 * Lanza Orquesta con `appEnv` y sin notificaciones ni diálogos reales. La app arranca en Foco; salvo con `focus`, pasa a
 * Terminales (la vista con la columna izquierda que esperan los tests de antes). Con la bienvenida no hay vistas.
 */
export async function launch(env: Env, extraEnv: Record<string, string> = {}, options: { focus?: boolean } = {}): Promise<Launched> {
  const app = await electron.launch({
    executablePath: electronPath,
    args: ['.', `--user-data-dir=${env.userData}`],
    cwd: ROOT,
    env: appEnv(env, extraEnv)
  })
  await app.evaluate(({ Notification, shell, dialog }) => {
    Notification.prototype.show = () => {}
    shell.openExternal = async () => {}
    // El primer botón en los diálogos: «Entendido» en el aviso de cerrar con agentes vivos y «Parar este equipo» en
    // su confirmación.
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (!options.focus) {
    const terminals = page.getByRole('radio', { name: /Terminales/ })
    const welcome = page.getByRole('list', { name: 'Pasos' })
    await terminals.or(welcome).first().waitFor({ timeout: 20_000 }).catch(() => {})
    if ((await terminals.count()) > 0) await terminals.click()
  }
  return { app, page }
}

/** Cierra la app: solo la ventana (el anfitrión y sus agentes siguen; para pararlos, `stopHost`). */
export async function close(app: ElectronApplication): Promise<void> {
  await app.close().catch(() => {})
}

/**
 * Selecciona el proyecto `repo-e2e` en la columna izquierda. La app arranca en Foco (sin esa columna): antes pasa a
 * Terminales.
 */
export async function selectProject(page: Page): Promise<void> {
  const terminals = page.getByRole('radio', { name: /Terminales/ })
  if ((await terminals.count()) > 0 && (await terminals.getAttribute('aria-checked')) !== 'true') await terminals.click()
  await page.getByRole('button', { name: /repo-e2e/ }).click()
}

function claudeLog(env: Env): unknown[] {
  try {
    return readFileSync(env.claudeLog, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown)
  } catch {
    return []
  }
}

/** Argumentos de cada arranque del `claude` falso (xterm 6 pinta en canvas: el texto no está en el DOM). */
export function claudeLaunches(env: Env): string[][] {
  return claudeLog(env).filter((entry): entry is string[] => Array.isArray(entry))
}

/** Líneas que ha recibido el `claude` falso por su entrada (lo que se le teclea y se envía con Enter). */
export function claudeInputs(env: Env): string[] {
  return claudeLog(env).flatMap((entry) =>
    entry !== null && typeof entry === 'object' && 'input' in entry && typeof entry.input === 'string'
      ? [entry.input]
      : []
  )
}

/** Códigos que ha recibido `claude auth login` (con `FAKE_CLAUDE_LOGIN_URL`) en ese perfil, en orden. */
export function claudeLoginCodes(env: Env): string[] {
  return claudeLog(env).flatMap((entry) =>
    entry !== null && typeof entry === 'object' && 'loginCode' in entry && typeof entry.loginCode === 'string'
      ? [entry.loginCode]
      : []
  )
}

function grokLog(env: Env): unknown[] {
  try {
    return readFileSync(env.grokLog, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown)
  } catch {
    return []
  }
}

/** Un arranque interactivo del `grok` falso: sus argumentos y las variables que le llegaron. */
export interface GrokLaunch {
  args: string[]
  env: { GROK_HOME: string | null; DISABLE_TELEMETRY: string | null; ORQUESTA_AGENT_ID: string | null }
}

/** Cada arranque interactivo del `grok` falso, en orden. */
export function grokLaunches(env: Env): GrokLaunch[] {
  return grokLog(env).filter(
    (entry): entry is GrokLaunch => entry !== null && typeof entry === 'object' && Array.isArray((entry as GrokLaunch).args)
  )
}

/** Líneas que ha recibido el `grok` falso por su entrada (lo que se teclea y se envía con Enter). */
export function grokInputs(env: Env): string[] {
  return grokLog(env).flatMap((entry) =>
    entry !== null && typeof entry === 'object' && 'input' in entry && typeof entry.input === 'string'
      ? [entry.input]
      : []
  )
}

/** Hooks que ha mandado el `grok` falso (nombre del evento), en orden. */
export function grokHooksSent(env: Env): string[] {
  return grokLog(env).flatMap((entry) =>
    entry !== null && typeof entry === 'object' && 'hook' in entry && typeof entry.hook === 'string' ? [entry.hook] : []
  )
}

/** Tailscale falso de los e2e (`ORQUESTA_TAILSCALE_CLI`): da 127.0.0.1 como IP de Tailscale. */
export const FAKE_TAILSCALE = join(__dirname, 'fixtures', 'fake-tailscale', 'fake-tailscale.mjs')

/** Lo que hará otro equipo con un código: `pair` por TCP y, si vale, `paired` con su token (y el anfitrión cierra). */
export function pairOverTcp(
  port: number,
  fields: { code: string; deviceId: string; deviceName: string; kind: 'desktop' | 'web' }
): Promise<PairedMessage> {
  return new Promise((resolve, reject) => {
    const socket = connectSocket({ host: '127.0.0.1', port })
    const decoder = new FrameDecoder({ maxBytes: HOST_FRAME_MAX_BYTES })
    socket.once('connect', () =>
      socket.write(
        encodeFrame({ t: 'pair', protocol: PROTOCOL, minProtocol: PROTOCOL, ...fields }, { maxBytes: CLIENT_FRAME_MAX_BYTES })
      )
    )
    socket.on('data', (chunk: Buffer) =>
      decoder.push(chunk, (raw) => {
        const message = raw as HostMessage
        if (message.t === 'paired') resolve(message)
        else if (message.t === 'fail') reject(new Error(`${message.code}: ${message.message}`))
      })
    )
    socket.on('error', reject)
    socket.on('close', () => reject(new Error('El anfitrión cerró sin responder al emparejamiento.')))
  })
}
