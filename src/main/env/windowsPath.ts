// Path actual de Windows leído del registro. El anfitrión puede vivir días: si después se instala algo
// (p. ej. Claude Code) y el instalador toca el Path de usuario, el entorno heredado no lo ve.

import { defaultExec, mergePaths, pathKey } from './shellEnv'
import type { Env, ExecFn } from './shellEnv'

const REG_TIMEOUT_MS = 5000
const USER_KEY = 'HKCU\\Environment'
const SYSTEM_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'

export interface RegValue {
  type: 'REG_SZ' | 'REG_EXPAND_SZ'
  data: string
}

/**
 * Parsea la salida de `reg query <clave> /v <nombre>`. Formato real (separadores de 4 espacios):
 * línea en blanco, la clave, `    Path    REG_EXPAND_SZ    valor` y otra línea en blanco.
 * Devuelve null si no hay una línea de ese valor con un tipo de cadena.
 */
export function parseRegQuery(stdout: string, name: string): RegValue | null {
  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const m = /^\s+(.+?) {4}(REG_SZ|REG_EXPAND_SZ)(?: {4}(.*))?$/.exec(line)
    if (!m || m[1]!.toLowerCase() !== name.toLowerCase()) continue
    return { type: m[2] as RegValue['type'], data: m[3] ?? '' }
  }
  return null
}

/** Expande `%VAR%` con `env` sin distinguir mayúsculas. Las variables desconocidas se dejan tal cual. */
export function expandEnvVars(value: string, env: Env): string {
  const lower = new Map<string, string>()
  for (const [k, v] of Object.entries(env)) lower.set(k.toLowerCase(), v)
  return value.replace(/%([^%]+)%/g, (whole, name: string) => lower.get(name.toLowerCase()) ?? whole)
}

function regExe(env: Env): string {
  const root = expandEnvVars('%SystemRoot%', env)
  return `${root === '%SystemRoot%' ? 'C:\\Windows' : root}\\System32\\reg.exe`
}

/** Lee el `Path` de una clave del registro con `reg.exe`. Lanza si `reg` falla o la salida no se entiende. */
export async function readRegPath(
  key: string,
  env: Env,
  exec: ExecFn = defaultExec
): Promise<string> {
  const stdout = await exec(regExe(env), ['query', key, '/v', 'Path'], { timeout: REG_TIMEOUT_MS, env })
  const value = parseRegQuery(stdout, 'Path')
  if (!value) throw new Error(`salida de reg no reconocida para ${key}`)
  return value.type === 'REG_EXPAND_SZ' ? expandEnvVars(value.data, env) : value.data
}

/** Como `readRegPath`, pero «valor ausente» (reg sale con código 1) da null en vez de fallo. */
async function readOptional(key: string, env: Env, exec: ExecFn): Promise<string | null> {
  try {
    return await readRegPath(key, env, exec)
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 1) return null
    throw error
  }
}

/**
 * Entorno con el Path al día: primero el del sistema y luego el del usuario (como al abrir sesión), mezclado
 * con el actual del proceso (lo del registro primero, sin repetidos). Nunca lanza: si `reg` falla o no se
 * entiende, devuelve `env` sin tocar. Fuera de Windows devuelve `env` tal cual.
 */
export async function refreshWindowsPath(
  env: Env,
  exec: ExecFn = defaultExec,
  platform: NodeJS.Platform = process.platform
): Promise<Env> {
  if (platform !== 'win32') return env
  try {
    const system = await readOptional(SYSTEM_KEY, env, exec)
    const user = await readOptional(USER_KEY, env, exec)
    const registry = [system, user].filter((p): p is string => !!p).join(';')
    if (registry === '') return env
    const key = pathKey(env)
    return { ...env, [key]: mergePaths(registry, env[key], ';') }
  } catch (error) {
    console.warn('[windowsPath] No se pudo releer el Path del registro:', error)
    return env
  }
}
