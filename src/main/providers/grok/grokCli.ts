// La CLI de Grok Build (`grok`): dónde está, su versión, la sesión de una cuenta, sus modelos, el inicio de sesión
// por código de dispositivo y el cierre de sesión. Nunca se abre ni se registra nada de credenciales (`auth.json`) ni
// la salida de `grok inspect` (imprime reglas de permisos que pueden llevar claves).

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { providerLoginUrl } from '@shared/providers'
import type { ProviderDeviceLogin, ProviderModel } from '@shared/providers'
import type { TokenUsage } from '@shared/types'
import { buildExecCommand } from '../../agents/buildArgs'
import { pickUnixClaude, pickWindowsClaude } from '../../env/claudeBin'
import type { Env } from '../../env/shellEnv'
import { plainTerminalText } from '../../host/github'

const LOOKUP_TIMEOUT_MS = 5_000
const VERSION_TIMEOUT_MS = 10_000
/** `grok models` puede ir a la red a por la lista. */
export const MODELS_TIMEOUT_MS = 20_000
export const LOGOUT_TIMEOUT_MS = 15_000
const MAX_MODELS = 100
const MAX_MODEL_ID = 100

/** Ejecuta sin shell ni ventana. Resuelve con el stdout aunque el código no sea 0; rechaza si no arranca o tarda. */
export type GrokRunFn = (
  file: string,
  args: string[],
  options: { env: Env; timeout: number; verbatim: boolean }
) => Promise<{ code: number | null; stdout: string }>

export const defaultGrokRun: GrokRunFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        env: options.env,
        timeout: options.timeout,
        encoding: 'utf8',
        windowsHide: true,
        windowsVerbatimArguments: options.verbatim,
        maxBuffer: 1024 * 1024
      },
      (error, stdout) => {
        if (error && (typeof error.code !== 'number' || error.killed)) {
          reject(new Error(`${args[0] ?? 'grok'} falló`))
          return
        }
        resolve({ code: error ? (error.code as number) : 0, stdout })
      }
    )
  })

/** Ejecuta `grok <args>` con ese entorno (en Windows, un `.cmd` pasa por cmd). */
async function runGrok(
  grokPath: string,
  args: string[],
  env: Env,
  timeout: number,
  platform: NodeJS.Platform,
  run: GrokRunFn
): Promise<{ code: number | null; stdout: string }> {
  const cmd = buildExecCommand(grokPath, args, platform, env['ComSpec'] ?? env['COMSPEC'])
  return run(cmd.file, cmd.args, { env, timeout, verbatim: cmd.verbatim })
}

// ── Dónde está ──

/** Dónde deja `grok` su instalador (aunque el PATH de esta sesión no lo incluya). */
export function grokInstallPath(home: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? win32.join(home, '.grok', 'bin', 'grok.exe') : posix.join(home, '.grok', 'bin', 'grok')
}

export interface FindGrokOptions {
  platform?: NodeJS.Platform
  home?: string
  /** `where`/`which` (devuelve su stdout o lanza). */
  lookup?: (file: string, args: string[], env: Env) => Promise<string>
  isFile?: (path: string) => Promise<boolean>
}

const defaultLookup = (file: string, args: string[], env: Env): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { env, timeout: LOOKUP_TIMEOUT_MS, encoding: 'utf8', windowsHide: true }, (error, stdout) =>
      error ? reject(error) : resolve(stdout)
    )
  })

async function isFile(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile()
  } catch {
    return false
  }
}

/** Primero el PATH (`where`/`which`); si no, `~/.grok/bin/grok(.exe)`. null si no está. */
export async function findGrok(env: Env, options: FindGrokOptions = {}): Promise<string | null> {
  const platform = options.platform ?? process.platform
  const lookup = options.lookup ?? defaultLookup
  try {
    const found =
      platform === 'win32'
        ? pickWindowsClaude(await lookup('where.exe', ['grok'], env))
        : pickUnixClaude(await lookup('which', ['grok'], env))
    if (found) return found
  } catch {
    // Sin resultado en el PATH: se prueba la ruta del instalador.
  }
  const installed = grokInstallPath(options.home ?? homedir(), platform)
  return (await (options.isFile ?? isFile)(installed)) ? installed : null
}

/** «grok 1.0.112 (87734434fd21)» → la primera línea tal cual; null si no tiene pinta de versión. */
export function parseGrokVersion(stdout: string): string | null {
  const line = plainTerminalText(stdout).trim().split('\n')[0]?.trim() ?? ''
  return /\d+\.\d+/.test(line) ? line.slice(0, 200) : null
}

export async function grokVersion(
  grokPath: string,
  env: Env,
  platform: NodeJS.Platform = process.platform,
  run: GrokRunFn = defaultGrokRun
): Promise<string | null> {
  try {
    const { stdout } = await runGrok(grokPath, ['--version'], env, VERSION_TIMEOUT_MS, platform, run)
    return parseGrokVersion(stdout)
  } catch {
    return null
  }
}

// ── Sesión y modelos (`grok models`) ──

/** Lo que da `grok models`: sesión (primera línea), modelo por defecto y lista. */
export interface GrokModelsOutput {
  loggedIn: boolean | null
  /** «You are logged in with grok.com.» → `grok.com`; null si no lo dice. */
  method: string | null
  defaultModel: string | null
  models: ProviderModel[]
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]*$/

/**
 * Interpreta `grok models` (siempre sale con 0). La primera línea dice la sesión: «You are logged in with grok.com.» o
 * «You are not authenticated.». Luego «Default model: grok-4.6» y, tras «Available models:», una línea por modelo
 * (`* grok-4.6 (default)`, `- grok-4.5`).
 */
export function parseGrokModels(stdout: string): GrokModelsOutput {
  const lines = plainTerminalText(stdout)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
  const first = lines[0] ?? ''
  let loggedIn: boolean | null = null
  let method: string | null = null
  const logged = /^You are logged in(?: with (.+?))?\.?$/i.exec(first)
  if (logged) {
    loggedIn = true
    method = logged[1]?.trim().slice(0, 100) || null
  } else if (/^You are not (?:authenticated|logged in)/i.test(first)) {
    loggedIn = false
  }

  let defaultModel: string | null = null
  const models: ProviderModel[] = []
  let inList = false
  for (const line of lines.slice(1)) {
    const def = /^Default model:\s*(\S+)/i.exec(line)
    if (def) {
      const id = def[1] as string
      if (MODEL_ID.test(id) && id.length <= MAX_MODEL_ID) defaultModel = id
      continue
    }
    if (/^Available models:?$/i.test(line)) {
      inList = true
      continue
    }
    if (!inList) continue
    const item = /^[*•\-+]?\s*(\S+)(.*)$/.exec(line)
    if (!item) continue
    const id = item[1] as string
    if (!MODEL_ID.test(id) || id.length > MAX_MODEL_ID || models.some((m) => m.id === id)) continue
    models.push({ id, isDefault: /\(default\)/i.test(item[2] ?? '') || line.startsWith('*') })
    if (models.length >= MAX_MODELS) break
  }
  if (!defaultModel) defaultModel = models.find((m) => m.isDefault)?.id ?? null
  for (const m of models) m.isDefault = m.id === defaultModel
  return { loggedIn, method, defaultModel, models }
}

/** `grok models` con el entorno de una cuenta (su `GROK_HOME`). Lanza si no arranca o tarda. */
export async function grokModels(
  grokPath: string,
  env: Env,
  platform: NodeJS.Platform = process.platform,
  run: GrokRunFn = defaultGrokRun
): Promise<GrokModelsOutput> {
  const { stdout } = await runGrok(grokPath, ['models'], env, MODELS_TIMEOUT_MS, platform, run)
  return parseGrokModels(stdout)
}

/** `grok logout` con el entorno de una cuenta: Grok borra su propia sesión. Lanza (en español) si no se pudo. */
export async function grokLogout(
  grokPath: string,
  env: Env,
  platform: NodeJS.Platform = process.platform,
  run: GrokRunFn = defaultGrokRun
): Promise<void> {
  const code = await runGrok(grokPath, ['logout'], env, LOGOUT_TIMEOUT_MS, platform, run).then(
    (result) => result.code,
    () => null
  )
  if (code !== 0) throw new Error('No se pudo cerrar la sesión de esa cuenta (grok logout falló).')
}

// ── Inicio de sesión por código de dispositivo ──

/** Inicio de sesión de una cuenta: imprime una página y un código y espera solo a que se apruebe. */
export const GROK_LOGIN_ARGS = ['login', '--device-auth']

/** URL https con un separador detrás (al final del texto puede venir partida). */
const HTTPS_URL = /https:\/\/[^\s"'<>]+(?=[\s"'<>])/g
/** Código suelto: letras y números, con un guion opcional, y un separador detrás. */
const DEVICE_CODE = /(?<![A-Za-z0-9-])([A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8})?)(?=[^A-Za-z0-9-])/g

/**
 * Página y código de lo que lleva impreso `grok login --device-auth` (con colores y secuencias de cursor o sin ellas).
 * Solo vale una página de inicio de sesión de Grok (`providerLoginUrl`). El código sale del `user_code` de la página o,
 * si no lo trae, de una línea que hable de un código. Cada campo es null hasta que aparece entero.
 */
export function parseGrokDeviceLogin(output: string): ProviderDeviceLogin {
  const lines = plainTerminalText(output).split('\n')
  let url: string | null = null
  let code: string | null = null
  lines.forEach((line, i) => {
    // La última línea aún no ha terminado: sin salto detrás.
    const text = `${line}${i < lines.length - 1 ? '\n' : ''}`
    if (!url) {
      for (const m of text.matchAll(HTTPS_URL)) {
        const safe = providerLoginUrl('grok', m[0].replace(/[.,;:)\]]+$/, ''))
        if (safe) {
          url = safe
          break
        }
      }
    }
    if (!code && /code|c[oó]digo/i.test(line)) {
      for (const m of text.replace(/https?:\/\/\S+/g, ' ').matchAll(DEVICE_CODE)) {
        const candidate = m[1] as string
        // Algo con letras y números (no una palabra en mayúsculas como «CODE»).
        if (/\d/.test(candidate)) {
          code = candidate
          break
        }
      }
    }
  })
  if (!code && url) {
    const fromUrl = new URL(url).searchParams.get('user_code')
    if (fromUrl && /^[A-Za-z0-9-]{4,32}$/.test(fromUrl)) code = fromUrl
  }
  return { code, url }
}

/** Lo que se guarda de la salida de un inicio de sesión para buscar el código y la página. */
const DEVICE_OUTPUT_MAX = 64 * 1024

/**
 * Para seguir la salida de la terminal del inicio de sesión: `push` devuelve lo encontrado cuando cambia (null si no
 * hay nada nuevo). Lo primero que aparece se queda.
 */
export function createGrokLoginWatcher(): { push(chunk: string): ProviderDeviceLogin | null } {
  let output = ''
  let found: ProviderDeviceLogin = { code: null, url: null }
  return {
    push(chunk) {
      if (found.code && found.url) return null
      if (output.length < DEVICE_OUTPUT_MAX) output += chunk.slice(0, DEVICE_OUTPUT_MAX - output.length)
      const next = parseGrokDeviceLogin(output)
      const merged = { code: found.code ?? next.code, url: found.url ?? next.url }
      if (merged.code === found.code && merged.url === found.url) return null
      found = merged
      return { ...found }
    }
  }
}

// ── Tokens de una sesión (`grok usage <id>`) ──

export const USAGE_TIMEOUT_MS = 15_000

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0
}

/**
 * Tokens de `grok usage <id>` (JSON sin flag: `session.{inputTokens, outputTokens, cachedReadTokens,
 * cacheCreationTokens…}`). Cuenta toda la sesión, también lo anterior a reanudarla. null si no es ese JSON.
 */
export function parseGrokUsage(stdout: string): TokenUsage | null {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout.slice(start, end + 1))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const session = (parsed as Record<string, unknown>)['session']
  if (typeof session !== 'object' || session === null || Array.isArray(session)) return null
  const s = session as Record<string, unknown>
  return {
    input: count(s['inputTokens']),
    output: count(s['outputTokens']),
    cacheCreation: count(s['cacheCreationTokens']),
    cacheRead: count(s['cachedReadTokens'])
  }
}

/** `grok usage <id>` con el entorno de la cuenta. null si falla (sin lanzar). */
export async function grokSessionUsage(
  grokPath: string,
  env: Env,
  sessionId: string,
  platform: NodeJS.Platform = process.platform,
  run: GrokRunFn = defaultGrokRun
): Promise<TokenUsage | null> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null
  try {
    const { code, stdout } = await runGrok(grokPath, ['usage', sessionId], env, USAGE_TIMEOUT_MS, platform, run)
    return code === 0 ? parseGrokUsage(stdout) : null
  } catch {
    return null
  }
}

// ── Worktrees (`grok worktree rm`) ──

export const WORKTREE_RM_TIMEOUT_MS = 15_000

/**
 * `grok worktree rm <ruta>` sin `-f`, con el entorno de la cuenta: quita el worktree del registro de Grok
 * (`<GROK_HOME>/worktrees.db`). Se usa después de `git worktree remove`, con la carpeta ya borrada; con una que aún
 * existe y tiene cambios, Grok la conserva (sin `-f` nunca borra trabajo). true si terminó con 0; nunca lanza.
 */
export async function grokWorktreeForget(
  grokPath: string,
  env: Env,
  worktreePath: string,
  platform: NodeJS.Platform = process.platform,
  run: GrokRunFn = defaultGrokRun
): Promise<boolean> {
  try {
    const { code } = await runGrok(grokPath, ['worktree', 'rm', worktreePath], env, WORKTREE_RM_TIMEOUT_MS, platform, run)
    return code === 0
  } catch {
    return false
  }
}
