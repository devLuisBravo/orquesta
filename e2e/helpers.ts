// Utilidades comunes de los tests e2e: perfil temporal, repo git real y lanzamiento de la app.
import { _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(__filename)
/** Electron de `node_modules` (el mismo que lanza la app en los e2e y, con `ELECTRON_RUN_AS_NODE`, el anfitrión). */
export const electronPath: string = require('electron')
export const ROOT = resolve(__dirname, '..')
const FAKE_CLAUDE_DIR = join(__dirname, 'fixtures', 'fake-claude')

/** Todos los temporales creados (un test puede crear más de un perfil). */
const created: string[] = []

/** Borra los temporales; llamar después de cerrar la app (en Windows pueden seguir bloqueados un momento). */
export function cleanupEnvs(): void {
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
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
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-e2e-')))
  created.push(base)
  const spaceDir = join(base, 'space-e2e')
  const repoDir = join(spaceDir, 'repo-e2e')
  const userData = join(base, 'userdata')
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
 * falso delante en el PATH y su registro. `extraEnv` va después de quitar las `CLAUDE*` (p. ej. un
 * `CLAUDE_CONFIG_DIR` temporal).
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
    // «Sí» a la confirmación de cierre.
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

/** Cierra la app (la confirmación de salir está sustituida). */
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
