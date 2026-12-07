// Utilidades comunes de los tests e2e: perfil temporal, repo git real, lanzamiento de la app y parada de su
// anfitrión (que sobrevive a la ventana).
import { _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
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
}

/** Perfil y repo nuevos: space con `repo-e2e` (git real con un commit). */
export function createEnv(agents: SeedAgent[] = []): Env {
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
  return { base, spaceDir, repoDir, userData, claudeLog: join(base, 'fake-claude.log') }
}

export interface Launched {
  app: ElectronApplication
  page: Page
}

/**
 * Entorno de la app (y del anfitrión) en los e2e: sin variables `CLAUDE*` ni `ELECTRON_RUN_AS_NODE`, con el `claude`
 * falso delante en el PATH y su registro, y sin tocar nunca el arranque con Windows (`ORQUESTA_AUTOSTART=off`: la
 * clave Run registraría un Electron de desarrollo con un perfil temporal). `extraEnv` va después de quitar las
 * `CLAUDE*` (p. ej. un `CLAUDE_CONFIG_DIR` temporal).
 */
export function appEnv(env: Env, extraEnv: Record<string, string> = {}): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.toUpperCase().startsWith('CLAUDE')) clean[k] = v
  }
  const pathKey = Object.keys(clean).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  // Se quitan del PATH las carpetas con un `claude` real: en Windows Orquesta prefiere `.exe` a `.cmd`.
  const others = (clean[pathKey] ?? '')
    .split(delimiter)
    .filter((dir) => dir && !['claude', 'claude.exe', 'claude.cmd'].some((f) => existsSync(join(dir, f))))
  clean[pathKey] = [FAKE_CLAUDE_DIR, ...others].join(delimiter)
  clean.FAKE_CLAUDE_LOG = env.claudeLog
  Object.assign(clean, extraEnv)
  clean.ORQUESTA_AUTOSTART = 'off'
  delete clean.ELECTRON_RUN_AS_NODE
  return clean
}

/** Lanza Orquesta con `appEnv` y sin notificaciones ni diálogos reales. */
export async function launch(env: Env, extraEnv: Record<string, string> = {}): Promise<Launched> {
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
  return { app, page }
}

/** Cierra la app: solo la ventana (el anfitrión y sus agentes siguen; para pararlos, `stopHost`). */
export async function close(app: ElectronApplication): Promise<void> {
  await app.close().catch(() => {})
}

/** Selecciona el proyecto `repo-e2e` en la columna izquierda. */
export async function selectProject(page: Page): Promise<void> {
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
